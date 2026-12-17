// services/coinswitchOptions/OptionsFundService.js
// Moves funds between the Platinx main wallet (INR) and the user's options subaccount (USDT).
//
// Fund in:  main wallet debit (INR) -> CoinSwitch main book --IN--> master --TRANSFER_IN--> subaccount
// Fund out: subaccount --TRANSFER_OUT--> master --OUT--> CoinSwitch main book -> main wallet credit (INR)
//
// The user enters INR (2 decimals). CoinSwitch only deals in
// USDT: amountUsdt = amountInr / CS_OPTIONS_CONVERSION_RATE, rounded down to 2 decimals, and the
// INR actually moved is amountUsdt x rate (exact: 0.01 USDT = ₹1.04 at 104). The rest stays put.

const Decimal = require("decimal.js");
const { v4: uuidv4 } = require("uuid");
const AppError = require("../../utils/AppError");
const { OptionsTransaction, OptionsPortfolio } = require("../../models/coinswitchOptionsModels");
const masterService = require("./masterService");
const mainWallet = require("./mainWalletClient");
const walletService = require("./walletService");
const OptionsWalletLedgerService = require("./OptionsWalletLedgerService");
const config = require("./config");
const currency = require("./currency");
const showPlatinx = require("./showPlatinx");

const INR_DECIMALS = 2;

// Console colours for the fund-flow test logs (CS_OPTIONS_FUND_LOG=false turns them off)
const COLOR = {
  reset: "\x1b[0m",
  cyan: "\x1b[36m",
  yellow: "\x1b[33m",
  green: "\x1b[32m",
  magenta: "\x1b[35m",
  red: "\x1b[31m",
  blue: "\x1b[34m",
};
const fundLogEnabled = () => String(process.env.CS_OPTIONS_FUND_LOG ?? "true").toLowerCase() !== "false";

class OptionsFundService {
  constructor() {
    this.ledgerService = new OptionsWalletLedgerService();
  }

  /**
   * Fund in: move `amount` INR from the user's main wallet into their options wallet.
   * @param {object} sub     OptionsSubAccount (from resolveOptionsSubAccount)
   * @param {string|number} amount  INR, at least CS_OPTIONS_MIN_FUND_IN_INR
   */
  async FundIn(sub, amount) {
    if (sub.status !== "ACTIVE") {
      throw new AppError(`Options account is ${sub.status}, funds cannot be added`, 400);
    }
    const requestedInr = this.ParseInr(amount);
    if (requestedInr.lt(config.minFundInInr)) {
      throw new AppError(`Minimum amount to add is ₹${config.minFundInInr}`, 400);
    }
    const { amountUsdt, amountInr, remainderInr } = this.ToTransferAmounts(requestedInr, "DEBIT");

    if (config.dryRun) return this.PreviewFundIn(sub, amountUsdt);

    const txn = await this.CreateTransaction(sub, "DEPOSIT", requestedInr, amountInr, amountUsdt);
    this.LogFund("cyan", "FUND IN STARTED", txn, {
      "User": sub.user,
      "Subaccount": sub.subaccountId,
      "INR requested": `₹${requestedInr.toFixed(2)}`,
      "INR to debit": `₹${amountInr.toFixed(2)}`,
      "INR kept in main wallet": `₹${remainderInr.toFixed(2)}`,
      "Conversion rate": txn.conversionRate,
      "USDT to move": amountUsdt.toFixed(2),
    });
    await this.LogBalancesAfter(txn, sub, "(before fund in)");

    // 1. Platinx main wallet: debit INR
    try {
      const response = await this.RunStep(txn, "MAIN_WALLET_DEBIT", () =>
        mainWallet.debit(sub.user, txn.amountInr, txn.clientTxnId)
      );
      this.SaveMainWalletResponse(txn, "debit", response);
      await this.SetStatus(txn, "MAIN_WALLET_DEBITED");
      this.LogFund("yellow", "MAIN WALLET DEBITED (INR)", txn, {
        "INR debited": `- ₹${txn.amountInr}`,
        "Main wallet response": JSON.stringify(response),
      });
    } catch (err) {
      await this.SetStatus(txn, "FAILED", err);
      throw err;
    }

    // 2. CoinSwitch main book -> master
    try {
      const response = await this.RunStep(txn, "MAINBOOK_TO_MASTER", () =>
        masterService.transferMainBookToMaster({
          direction: "IN",
          amount: Number(txn.amountUsdt),
          clientTxnId: txn.clientTxnId,
        })
      );
      this.SaveCoinswitchResponse(txn, "mainBookTransfer", response);
      txn.coinswitchReference.mainBookTxnId = response?.data?.txn_id;
      await this.SetStatus(txn, "MASTER_FUNDED");
      this.LogFund("green", "MASTER CREDITED (main book -> master)", txn, {
        "USDT credited to master": `+ ${txn.amountUsdt}`,
        "CoinSwitch amount": response?.data?.amount ?? "-",
        "CoinSwitch txn_id": response?.data?.txn_id ?? "-",
        "CoinSwitch status": response?.data?.status ?? "-",
      });
      await this.LogBalancesAfter(txn, sub, "MAINBOOK_TO_MASTER");
    } catch (err) {
      this.LogFund("red", "MAIN BOOK -> MASTER FAILED, refunding INR", txn, { "Error": err.message });
      const refunded = await this.RefundMainWallet(sub, txn);
      await this.SetStatus(txn, refunded ? "REFUNDED" : "NEEDS_RECONCILIATION", err);
      throw err;
    }

    // 3. master -> user's subaccount
    try {
      const response = await this.RunStep(txn, "MASTER_TO_SUBACCOUNT", () =>
        masterService.transfer({
          subaccountId: sub.subaccountId,
          transferType: "TRANSFER_IN",
          amount: Number(txn.amountUsdt),
        })
      );
      this.SaveCoinswitchResponse(txn, "subaccountTransfer", response);
      txn.coinswitchReference.subaccountTxnId = response?.data?.txn_id;
      await this.SetStatus(txn, "SUCCESS");
      this.LogFund("magenta", "MASTER DEBITED (master -> subaccount)", txn, {
        "USDT debited from master": `- ${txn.amountUsdt}`,
        "USDT credited to subaccount": `+ ${txn.amountUsdt}`,
        "CoinSwitch amount": response?.data?.amount ?? "-",
        "CoinSwitch txn_id": response?.data?.txn_id ?? "-",
        "CoinSwitch status": response?.data?.status ?? "-",
      });
      await this.LogBalancesAfter(txn, sub, "MASTER_TO_SUBACCOUNT");
    } catch (err) {
      this.LogFund("red", "MASTER -> SUBACCOUNT FAILED, rolling back", txn, { "Error": err.message });
      const rollback = await this.Compensate(txn, "ROLLBACK_MASTER_TO_MAINBOOK", () =>
        masterService.transferMainBookToMaster({
          direction: "OUT",
          amount: Number(txn.amountUsdt),
          clientTxnId: uuidv4(),
        })
      );
      if (rollback) this.SaveCoinswitchResponse(txn, "mainBookRollback", rollback);
      const refunded = Boolean(rollback) && (await this.RefundMainWallet(sub, txn));
      await this.SetStatus(txn, refunded ? "REFUNDED" : "NEEDS_RECONCILIATION", err);
      throw err;
    }

    await this.AfterTransfer(txn, () => this.ledgerService.RecordFundIn(sub, txn));
    await this.AfterTransfer(txn, () => this.AddToPortfolioFlows(sub, { deposited: txn.amountUsdt }));
    return this.Result(sub, txn);
  }

  /**
   * Fund out: move `amount` INR from the options wallet back to the user's main wallet.
   * No minimum or maximum, only the available options balance.
   */
  async FundOut(sub, amount) {
    const requestedInr = this.ParseInr(amount);
    const { amountUsdt, amountInr, remainderInr } = this.ToTransferAmounts(requestedInr, "CREDIT");

    if (config.dryRun) return this.PreviewFundOut(sub, amountUsdt);

    await this.AssertAvailable(sub, amountUsdt);
    const txn = await this.CreateTransaction(sub, "WITHDRAWAL", requestedInr, amountInr, amountUsdt);
    this.LogFund("cyan", "FUND OUT STARTED", txn, {
      "User": sub.user,
      "Subaccount": sub.subaccountId,
      "INR requested": `₹${requestedInr.toFixed(2)}`,
      "INR to credit": `₹${amountInr.toFixed(2)}`,
      "INR kept in options wallet": `₹${remainderInr.toFixed(2)}`,
      "Conversion rate": txn.conversionRate,
      "USDT to move": amountUsdt.toFixed(2),
    });
    await this.LogBalancesAfter(txn, sub, "(before fund out)");

    // 1. user's subaccount -> master
    try {
      const response = await this.RunStep(txn, "SUBACCOUNT_TO_MASTER", () =>
        masterService.transfer({
          subaccountId: sub.subaccountId,
          transferType: "TRANSFER_OUT",
          amount: Number(txn.amountUsdt),
        })
      );
      this.SaveCoinswitchResponse(txn, "subaccountTransfer", response);
      txn.coinswitchReference.subaccountTxnId = response?.data?.txn_id;
      await this.SetStatus(txn, "MASTER_RECEIVED");
      this.LogFund("magenta", "MASTER CREDITED (subaccount -> master)", txn, {
        "USDT debited from subaccount": `- ${txn.amountUsdt}`,
        "USDT credited to master": `+ ${txn.amountUsdt}`,
        "CoinSwitch amount": response?.data?.amount ?? "-",
        "CoinSwitch txn_id": response?.data?.txn_id ?? "-",
        "CoinSwitch status": response?.data?.status ?? "-",
      });
      await this.LogBalancesAfter(txn, sub, "SUBACCOUNT_TO_MASTER");
    } catch (err) {
      this.LogFund("red", "SUBACCOUNT -> MASTER FAILED", txn, { "Error": err.message });
      await this.SetStatus(txn, "FAILED", err);
      throw err;
    }
    // The USDT has left the options wallet from here on
    await this.AfterTransfer(txn, () => this.ledgerService.RecordFundOut(sub, txn));

    // 2. master -> CoinSwitch main book
    try {
      const response = await this.RunStep(txn, "MASTER_TO_MAINBOOK", () =>
        masterService.transferMainBookToMaster({
          direction: "OUT",
          amount: Number(txn.amountUsdt),
          clientTxnId: txn.clientTxnId,
        })
      );
      this.SaveCoinswitchResponse(txn, "mainBookTransfer", response);
      txn.coinswitchReference.mainBookTxnId = response?.data?.txn_id;
      await this.SetStatus(txn, "EXCHANGE_TRANSFERRED");
      this.LogFund("green", "MASTER DEBITED (master -> main book)", txn, {
        "USDT debited from master": `- ${txn.amountUsdt}`,
        "CoinSwitch amount": response?.data?.amount ?? "-",
        "CoinSwitch txn_id": response?.data?.txn_id ?? "-",
        "CoinSwitch status": response?.data?.status ?? "-",
      });
      await this.LogBalancesAfter(txn, sub, "MASTER_TO_MAINBOOK");
    } catch (err) {
      this.LogFund("red", "MASTER -> MAIN BOOK FAILED, rolling back to subaccount", txn, { "Error": err.message });
      // Put the USDT back in the user's subaccount (CoinSwitch refuses it when the account is disabled)
      const rollback =
        sub.status === "ACTIVE" &&
        (await this.Compensate(txn, "ROLLBACK_MASTER_TO_SUBACCOUNT", () =>
          masterService.transfer({
            subaccountId: sub.subaccountId,
            transferType: "TRANSFER_IN",
            amount: Number(txn.amountUsdt),
          })
        ));
      if (rollback) {
        this.SaveCoinswitchResponse(txn, "subaccountRollback", rollback);
        await this.AfterTransfer(txn, () => this.ledgerService.RecordRollback(sub, txn));
      }
      await this.SetStatus(txn, rollback ? "FAILED" : "NEEDS_RECONCILIATION", err);
      throw err;
    }

    // 3. Platinx main wallet: credit INR
    try {
      const response = await this.RunStep(txn, "MAIN_WALLET_CREDIT", () =>
        mainWallet.credit(sub.user, txn.amountInr, txn.clientTxnId)
      );
      this.SaveMainWalletResponse(txn, "credit", response);
      await this.SetStatus(txn, "SUCCESS");
      this.LogFund("yellow", "MAIN WALLET CREDITED (INR)", txn, {
        "INR credited": `+ ₹${txn.amountInr}`,
        "Main wallet response": JSON.stringify(response),
      });
    } catch (err) {
      this.LogFund("red", "MAIN WALLET CREDIT FAILED, needs reconciliation", txn, { "Error": err.message });
      // USDT is already back in the main book; ops must credit the user manually
      await this.SetStatus(txn, "NEEDS_RECONCILIATION", err);
      console.error(`[options] fund out ${txn._id}: main wallet credit failed, needs reconciliation`, err.message);
      throw err;
    }

    await this.AfterTransfer(txn, () => this.AddToPortfolioFlows(sub, { withdrawn: txn.amountUsdt }));
    return this.Result(sub, txn);
  }

  async GetFundHistory(sub, { type, status, page = 1, limit = 30 }) {
    const query = { subAccount: sub._id };
    if (type) query.type = String(type).toUpperCase();
    if (status) query.status = String(status).toUpperCase();
    const pageSize = Math.min(Number(limit) || 30, 100);
    const pageNo = Math.max(Number(page) || 1, 1);

    const [items, total] = await Promise.all([
      OptionsTransaction.find(query)
        .select("-coinswitchResponses -mainWalletResponses -steps")
        .sort({ createdAt: -1 })
        .skip((pageNo - 1) * pageSize)
        .limit(pageSize),
      OptionsTransaction.countDocuments(query),
    ]);
    return { items, total, page: pageNo, totalPages: Math.ceil(total / pageSize) };
  }

  // ---- fund-flow console logs (testing) ----

  // Prints one coloured block with blank lines around it
  LogFund(color, title, txn, rows = {}) {
    if (!fundLogEnabled()) return;
    const lines = Object.entries(rows).map(([k, v]) => `   ${k.padEnd(28)}: ${v}`);
    console.log(
      `\n\n${COLOR[color]}==== [OPTIONS ${txn.type}] ${title} ====\n` +
        `   ${"txn / clientTxnId".padEnd(28)}: ${txn._id} / ${txn.clientTxnId}\n` +
        `${lines.join("\n")}\n` +
        `====================================================${COLOR.reset}\n\n`
    );
  }

  // USDT walletBalance from a CoinSwitch balance payload ({ balance_detail: { list: [{ coin: [...] }] } })
  ReadUsdtBalance(data) {
    const detail = data?.balance_detail || data || {};
    const account = Array.isArray(detail.list) ? detail.list[0] || {} : detail;
    const usdt = (account.coin || []).find((c) => String(c.coin).toUpperCase() === config.coin);
    if (usdt) {
      // CoinSwitch sends "" for unfilled fields: skip those
      const available = [usdt.availableToWithdraw, usdt.availableBalance, account.totalAvailableBalance].find(
        (v) => v !== undefined && v !== null && v !== ""
      );
      return `${usdt.walletBalance ?? "?"} (available ${available ?? "?"})`;
    }
    return JSON.stringify(data);
  }

  // Live master + subaccount USDT balances after a step; never breaks the transfer
  async LogBalancesAfter(txn, sub, step) {
    if (!fundLogEnabled()) return;
    const [master, subaccount] = await Promise.all([
      masterService.getMasterBalance().then((r) => this.ReadUsdtBalance(r?.data)).catch((e) => `error: ${e.message}`),
      masterService
        .getSubaccountBalance(sub.subaccountId)
        .then((r) => this.ReadUsdtBalance(r?.data))
        .catch((e) => `error: ${e.message}`),
    ]);
    this.LogFund("blue", `BALANCES AFTER ${step}`, txn, {
      "Master USDT balance": master,
      "Subaccount USDT balance": subaccount,
    });
  }

  // ---- helpers ----

  ParseInr(amount) {
    let inr;
    try {
      inr = new Decimal(amount);
    } catch (e) {
      throw new AppError("amount must be a number", 400);
    }
    if (!inr.isFinite() || inr.lte(0)) throw new AppError("amount must be greater than zero", 400);
    if (inr.decimalPlaces() > INR_DECIMALS) {
      throw new AppError(`amount supports at most ${INR_DECIMALS} decimals`, 400);
    }
    return inr;
  }

  /**
   * USDT with 2 decimals (rounded down) and the exact INR it is worth at the fixed rate.
   * Only that INR is debited/credited; the remainder stays in the wallet it came from.
   */
  ToTransferAmounts(requestedInr, side) {
    const amounts = currency.transferAmounts(requestedInr, side);
    if (amounts.amountUsdt.lte(0)) {
      throw new AppError(`Amount is too small. Minimum is ₹${currency.minTransferInr().toFixed(2)} (0.01 USDT)`, 400);
    }
    return amounts;
  }

  async AssertAvailable(sub, amountUsdt) {
    const wallet = await walletService.syncBalance(sub);
    // Available USDT as CoinSwitch reports it for the whole account: raw.list[0].totalAvailableBalance
    const available = new Decimal(wallet?.raw?.list?.[0]?.totalAvailableBalance || 0);
    console.log('\n\n\ntempLogs:: [options] FundOut: checking avaibale balance in subaccount live: ', available.toFixed(2), 'USDT', wallet);
    console.log(`\n\n\ntempLogs:: [options] FundOut: checking available balance for subaccount ${sub.subaccountId}`, `amountUsdt=${amountUsdt.toFixed(2)}`, `sub.status=${sub.status}`);
    if (available.lt(amountUsdt)) {
      // What can actually be withdrawn: available USDT cut to 2 decimals, x rate
      const withdrawableInr = currency.transferAmounts(currency.usdtToInr(available.toFixed()), "CREDIT").amountInr;
      throw new AppError(`Insufficient options balance. Available: ₹${withdrawableInr.toFixed(2)}`, 400);
    }
  }

  CreateTransaction(sub, type, requestedInr, amountInr, amountUsdt) {
    return OptionsTransaction.create({
      subAccount: sub._id,
      user: sub.user,
      subaccountId: sub.subaccountId,
      type,
      status: "INITIATED",
      requestedInr: requestedInr.toFixed(2),
      amountInr: amountInr.toFixed(2),
      amountUsdt: amountUsdt.toFixed(2),
      conversionRate: currency.getRate().toFixed(),
      clientTxnId: uuidv4(),
      coinswitchReference: {},
    });
  }

  async SetStatus(txn, status, err) {
    txn.status = status;
    if (err) txn.failureReason = err.message;
    await txn.save();
  }

  // Runs one step and records it on the transaction; rethrows the original error
  async RunStep(txn, step, fn) {
    try {
      const response = await fn();
      txn.steps.push({ step, ok: true });
      return response;
    } catch (err) {
      txn.steps.push({ step, ok: false, detail: err.upstreamBody ?? err.message });
      throw err;
    }
  }

  // Best-effort compensating step: returns its response, or null when it failed too
  async Compensate(txn, step, fn) {
    try {
      return (await this.RunStep(txn, step, fn)) ?? {};
    } catch (err) {
      console.error(`[options] ${step} failed for txn ${txn._id}:`, err.message);
      return null;
    }
  }

  async RefundMainWallet(sub, txn) {
    const response = await this.Compensate(txn, "ROLLBACK_MAIN_WALLET_CREDIT", () =>
      mainWallet.credit(sub.user, txn.amountInr, `${txn.clientTxnId}-refund`)
    );
    if (response) this.SaveMainWalletResponse(txn, "refund", response);
    this.LogFund(response ? "yellow" : "red", response ? "MAIN WALLET REFUNDED (INR)" : "MAIN WALLET REFUND FAILED", txn, {
      "INR refunded": response ? `+ ₹${txn.amountInr}` : "0",
      "Main wallet response": JSON.stringify(response),
    });
    return Boolean(response);
  }

  // Bookkeeping after money has moved must not turn a completed transfer into an error
  async AfterTransfer(txn, fn) {
    try {
      await fn();
    } catch (err) {
      console.error(`[options] bookkeeping failed for txn ${txn._id}:`, err.message);
    }
  }

  SaveMainWalletResponse(txn, key, response) {
    txn.mainWalletResponses = { ...txn.mainWalletResponses, [key]: response };
    txn.markModified("mainWalletResponses");
  }

  /**
   * Stores the CoinSwitch response untouched and adds "platinx_response": the same transfer
   * as Platinx sees it, in INR at the fixed conversion rate.
   */
  SaveCoinswitchResponse(txn, key, response) {
    txn.coinswitchResponses = {
      ...txn.coinswitchResponses,
      [key]: {
        ...response,
        platinx_response: {
          type: txn.type,
          amount_inr: txn.amountInr,
          amount_usdt: txn.amountUsdt,
          conversion_rate: txn.conversionRate,
          coinswitch_amount_inr: currency.usdtToInr(response?.data?.amount ?? txn.amountUsdt),
          coinswitch_txn_id: response?.data?.txn_id ?? null,
          coinswitch_status: response?.data?.status ?? null,
        },
      },
    };
    txn.markModified("coinswitchResponses");
  }

  async AddToPortfolioFlows(sub, { deposited = 0, withdrawn = 0 }) {
    const portfolio = await OptionsPortfolio.findOneAndUpdate(
      { subAccount: sub._id },
      { $setOnInsert: { user: sub.user } },
      { upsert: true, new: true }
    );
    const totalDeposited = new Decimal(portfolio.totalDeposited || 0).plus(deposited);
    const totalWithdrawn = new Decimal(portfolio.totalWithdrawn || 0).plus(withdrawn);
    portfolio.totalDeposited = totalDeposited.toFixed();
    portfolio.totalWithdrawn = totalWithdrawn.toFixed();
    portfolio.netInvested = totalDeposited.minus(totalWithdrawn).toFixed();
    await portfolio.save();
    await showPlatinx.refreshPortfolio(sub._id);
  }

  async Result(sub, txn) {
    const balance = await walletService.syncBalance(sub).catch(() => null);
    this.LogFund("green", `${txn.type} COMPLETE (status ${txn.status})`, txn, {
      "INR moved": `₹${txn.amountInr}`,
      "USDT moved": txn.amountUsdt,
      "Subaccount USDT balance now": balance?.walletBalanceUsdt ?? "sync failed",
      "Subaccount USDT available": balance?.availableBalanceUsdt ?? "-",
      "Ledger USDT balance": balance?.ledgerBalanceUsdt ?? "-",
      "Subaccount INR balance (x rate)": balance?.walletBalanceInr ?? "-",
    });
    return {
      dryRun: false,
      transaction: currency.present.transaction(txn),
      balance: currency.present.wallet(balance),
    };
  }

  async PreviewFundIn(sub, amountUsdt) {
    const toMaster = await masterService.transferMainBookToMaster({
      direction: "IN",
      amount: amountUsdt.toNumber(),
      clientTxnId: uuidv4(),
    });
    const toSubaccount = await masterService.transfer({
      subaccountId: sub.subaccountId,
      transferType: "TRANSFER_IN",
      amount: amountUsdt.toNumber(),
    });
    return {
      dryRun: true,
      note: "Main wallet debit skipped in dry-run mode",
      requests: { mainBookToMaster: toMaster.request, masterToSubaccount: toSubaccount.request },
    };
  }

  async PreviewFundOut(sub, amountUsdt) {
    const toMaster = await masterService.transfer({
      subaccountId: sub.subaccountId,
      transferType: "TRANSFER_OUT",
      amount: amountUsdt.toNumber(),
    });
    const toMainBook = await masterService.transferMainBookToMaster({
      direction: "OUT",
      amount: amountUsdt.toNumber(),
      clientTxnId: uuidv4(),
    });
    return {
      dryRun: true,
      note: "Main wallet credit skipped in dry-run mode",
      requests: { subaccountToMaster: toMaster.request, masterToMainBook: toMainBook.request },
    };
  }
}

module.exports = OptionsFundService;
