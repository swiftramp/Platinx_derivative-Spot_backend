// services/coinswitchOptions/OptionsFundService.js
// Moves funds between the Platinx main wallet (INR) and the user's options subaccount (USDT).
//
// Fund in:  main wallet debit (INR) -> CoinSwitch main book --IN--> master --TRANSFER_IN--> subaccount
// Fund out: subaccount --TRANSFER_OUT--> master --OUT--> CoinSwitch main book -> main wallet credit (INR)
//
// The INR the user enters is what is debited/credited on the main wallet. CoinSwitch only deals in
// USDT: amountUsdt = amountInr / CS_OPTIONS_CONVERSION_RATE, rounded down to 6 decimals.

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

const INR_DECIMALS = 2;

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
    const amountInr = this.ParseInr(amount);
    if (amountInr.lt(config.minFundInInr)) {
      throw new AppError(`Minimum amount to add is ₹${config.minFundInInr}`, 400);
    }
    const amountUsdt = this.ToUsdt(amountInr);

    if (config.dryRun) return this.PreviewFundIn(sub, amountUsdt);

    const txn = await this.CreateTransaction(sub, "DEPOSIT", amountInr, amountUsdt);

    // 1. Platinx main wallet: debit INR
    try {
      const response = await this.RunStep(txn, "MAIN_WALLET_DEBIT", () =>
        mainWallet.debit(sub.user, txn.amountInr, txn.clientTxnId)
      );
      this.SaveMainWalletResponse(txn, "debit", response);
      await this.SetStatus(txn, "MAIN_WALLET_DEBITED");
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
    } catch (err) {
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
    } catch (err) {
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
    const amountInr = this.ParseInr(amount);
    const amountUsdt = this.ToUsdt(amountInr);

    if (config.dryRun) return this.PreviewFundOut(sub, amountUsdt);

    await this.AssertAvailable(sub, amountUsdt);
    const txn = await this.CreateTransaction(sub, "WITHDRAWAL", amountInr, amountUsdt);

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
    } catch (err) {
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
    } catch (err) {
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
    } catch (err) {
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

  // Rounded down so we never move more USDT than the INR paid for
  ToUsdt(amountInr) {
    const usdt = currency.inrToUsdt(amountInr, Decimal.ROUND_DOWN);
    if (usdt.lte(0)) throw new AppError("amount is too small", 400);
    return usdt;
  }

  async AssertAvailable(sub, amountUsdt) {
    const wallet = await walletService.syncBalance(sub);
    const available = new Decimal(wallet?.availableBalanceUsdt || 0);
    if (available.lt(amountUsdt)) {
      throw new AppError(`Insufficient options balance. Available: ₹${currency.usdtToInr(available.toFixed())}`, 400);
    }
  }

  CreateTransaction(sub, type, amountInr, amountUsdt) {
    return OptionsTransaction.create({
      subAccount: sub._id,
      user: sub.user,
      subaccountId: sub.subaccountId,
      type,
      status: "INITIATED",
      amountInr: amountInr.toFixed(),
      amountUsdt: amountUsdt.toFixed(),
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
  }

  async Result(sub, txn) {
    const balance = await walletService.syncBalance(sub).catch(() => null);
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
