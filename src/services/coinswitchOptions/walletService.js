// services/coinswitchOptions/walletService.js
// Moves funds between the Platinx main wallet (INR) and the user's options subaccount (USDT),
// and keeps the local wallet/portfolio in sync with CoinSwitch balances.
//
// Deposit:  Platinx main wallet (debit INR) -> CoinSwitch main book --IN--> master --TRANSFER_IN--> subaccount
// Withdraw: subaccount --TRANSFER_OUT--> master --OUT--> CoinSwitch main book -> Platinx main wallet (credit INR)
//
// The Platinx CoinSwitch main book must hold enough USDT to fund deposits.
//
// Users send and see INR: `amount` in deposit/withdraw is INR and is converted to USDT at the fixed
// CS_OPTIONS_CONVERSION_RATE (see ./currency). Values stored in the DB stay in USDT.

const Decimal = require("decimal.js");
const { v4: uuidv4 } = require("uuid");
const AppError = require("../../utils/AppError");
const {
  OptionsTransaction,
  OptionsWallet,
  OptionsPortfolio,
  OptionsSubAccount,
} = require("../../models/coinswitchOptionsModels");
const masterService = require("./masterService");
const mainWallet = require("./mainWalletClient");
const { isDryRun } = require("./httpClient");
const config = require("./config");
const currency = require("./currency");

const assertTradable = (sub, { allowDisabled = false } = {}) => {
  if (!sub?.subaccountId) throw new AppError("Options subaccount not created yet", 404);
  if (sub.status === "DISABLED" && !allowDisabled) {
    throw new AppError("subaccount is disabled, inbound transfers not allowed", 400);
  }
  if (!["ACTIVE", "DISABLED"].includes(sub.status)) {
    throw new AppError(`Options subaccount is ${sub.status}`, 400);
  }
};

const parseAmount = (amount) => {
  let d;
  try {
    d = new Decimal(amount);
  } catch (e) {
    throw new AppError("amount must be a number", 400);
  }
  if (!d.isFinite() || d.lte(0)) throw new AppError("amount must be greater than zero", 400);
  if (d.decimalPlaces() > 6) throw new AppError("amount supports at most 6 decimals", 400);
  return d;
};

/**
 * USDT/INR rate used for every options conversion (fixed, from CS_OPTIONS_CONVERSION_RATE).
 */
const getUsdtInrRate = async () => currency.getRate().toString();

// User INR amount -> USDT moved on CoinSwitch (rounded down so we never move more than asked)
const inrAmountToUsdt = (amount) => {
  const inr = parseAmount(amount);
  const usdt = currency.inrToUsdt(inr, Decimal.ROUND_DOWN);
  if (usdt.lte(0)) throw new AppError("amount is too small", 400);
  return usdt;
};

const pushStep = (txn, step, ok, detail) => {
  txn.steps.push({ step, ok, detail });
};

// Runs one step; records it on the transaction. Returns the result or rethrows the exact error.
const runStep = async (txn, step, fn) => {
  try {
    const res = await fn();
    pushStep(txn, step, true, res?.data ?? null);
    return res;
  } catch (err) {
    pushStep(txn, step, false, err.upstreamBody ?? err.message);
    throw err;
  }
};

// Best-effort compensation; returns true when it succeeded
const compensate = async (txn, step, fn) => {
  try {
    await runStep(txn, step, fn);
    return true;
  } catch (e) {
    console.error(`[options] compensation ${step} failed for txn ${txn._id}:`, e.message);
    return false;
  }
};

/**
 * Deposit `amount` INR (converted to USDT) into the user's options subaccount, paid from their Platinx INR wallet:
 *   1. debit INR from the Platinx main wallet
 *   2. Platinx CoinSwitch main book --IN--> master          (POST /funds/transfer/master-account)
 *   3. master --TRANSFER_IN--> user's subaccount             (POST /master/transfer)
 * A failure at step 2 or 3 rolls back the earlier steps; if a rollback fails the transaction is
 * marked NEEDS_RECONCILIATION.
 */
const deposit = async (sub, amount) => {
  assertTradable(sub);
  const amt = inrAmountToUsdt(amount);

  if (config.dryRun) {
    // Never debit the user's real wallet when CoinSwitch calls are not being sent
    const fundMaster = await masterService.transferMainBookToMaster({
      direction: "IN",
      amount: amt.toNumber(),
      clientTxnId: uuidv4(),
    });
    const toSub = await masterService.transfer({
      subaccountId: sub.subaccountId,
      transferType: "TRANSFER_IN",
      amount: amt.toNumber(),
    });
    return {
      dryRun: true,
      note: "Main wallet debit skipped in dry-run mode",
      requests: { mainBookToMaster: fundMaster.request, masterToSubaccount: toSub.request },
    };
  }

  const rate = currency.getRate();
  const amountINR = amt.mul(rate).toDecimalPlaces(2, Decimal.ROUND_UP);

  const txn = await OptionsTransaction.create({
    subAccount: sub._id,
    user: sub.user,
    subaccountId: sub.subaccountId,
    type: "DEPOSIT",
    status: "INITIATED",
    amount: amt.toString(),
    amountINR: amountINR.toString(),
    usdtInrRate: rate.toString(),
    clientTxnId: uuidv4(),
  });

  const refundMainWallet = () =>
    compensate(txn, "ROLLBACK_MAIN_WALLET_CREDIT", () =>
      mainWallet.credit(sub.user, amountINR.toString(), `${txn.clientTxnId}-refund`)
    );

  // 1. Platinx main wallet: debit INR
  try {
    txn.mainWalletRef = await runStep(txn, "MAIN_WALLET_DEBIT", () =>
      mainWallet.debit(sub.user, amountINR.toString(), txn.clientTxnId)
    );
    txn.status = "MAIN_WALLET_DEBITED";
    await txn.save();
  } catch (err) {
    txn.status = "FAILED";
    txn.failureReason = err.message;
    await txn.save();
    throw err;
  }

  // 2. CoinSwitch main book -> master (USDT)
  try {
    const res = await runStep(txn, "MAINBOOK_TO_MASTER", () =>
      masterService.transferMainBookToMaster({
        direction: "IN",
        amount: amt.toNumber(),
        clientTxnId: txn.clientTxnId,
      })
    );
    txn.mainBookTxnId = res?.data?.txn_id;
    txn.status = "MASTER_FUNDED";
    await txn.save();
  } catch (err) {
    txn.failureReason = err.message;
    txn.status = (await refundMainWallet()) ? "REFUNDED" : "NEEDS_RECONCILIATION";
    await txn.save();
    throw err;
  }

  // 3. master -> user's subaccount (USDT)
  try {
    const res = await runStep(txn, "MASTER_TO_SUBACCOUNT", () =>
      masterService.transfer({
        subaccountId: sub.subaccountId,
        transferType: "TRANSFER_IN",
        amount: amt.toNumber(),
      })
    );
    txn.exchangeTxnId = res?.data?.txn_id;
    txn.status = "SUCCESS";
    await txn.save();
  } catch (err) {
    txn.failureReason = err.message;
    const backToMainBook = await compensate(txn, "ROLLBACK_MASTER_TO_MAINBOOK", () =>
      masterService.transferMainBookToMaster({
        direction: "OUT",
        amount: amt.toNumber(),
        clientTxnId: uuidv4(),
      })
    );
    const refunded = backToMainBook && (await refundMainWallet());
    txn.status = refunded ? "REFUNDED" : "NEEDS_RECONCILIATION";
    await txn.save();
    throw err;
  }

  await bumpFlows(sub, { deposited: amt });
  const balance = await syncBalance(sub).catch(() => null);
  return { dryRun: false, transaction: txn, balance };
};

/**
 * Withdraw `amount` INR (converted to USDT) from the options subaccount back to the user's Platinx INR wallet:
 *   1. user's subaccount --TRANSFER_OUT--> master           (POST /master/transfer)
 *   2. master --OUT--> Platinx CoinSwitch main book          (POST /funds/transfer/master-account)
 *   3. credit INR to the Platinx main wallet
 * Allowed for disabled subaccounts too.
 */
const withdraw = async (sub, amount) => {
  assertTradable(sub, { allowDisabled: true });
  const amt = inrAmountToUsdt(amount);

  if (config.dryRun) {
    const fromSub = await masterService.transfer({
      subaccountId: sub.subaccountId,
      transferType: "TRANSFER_OUT",
      amount: amt.toNumber(),
    });
    const toMainBook = await masterService.transferMainBookToMaster({
      direction: "OUT",
      amount: amt.toNumber(),
      clientTxnId: uuidv4(),
    });
    return {
      dryRun: true,
      note: "Main wallet credit skipped in dry-run mode",
      requests: { subaccountToMaster: fromSub.request, masterToMainBook: toMainBook.request },
    };
  }

  const rate = currency.getRate();
  const amountINR = amt.mul(rate).toDecimalPlaces(2, Decimal.ROUND_DOWN);

  const txn = await OptionsTransaction.create({
    subAccount: sub._id,
    user: sub.user,
    subaccountId: sub.subaccountId,
    type: "WITHDRAWAL",
    status: "INITIATED",
    amount: amt.toString(),
    amountINR: amountINR.toString(),
    usdtInrRate: rate.toString(),
    clientTxnId: uuidv4(),
  });

  // 1. user's subaccount -> master (CoinSwitch rejects if balance is insufficient)
  try {
    const res = await runStep(txn, "SUBACCOUNT_TO_MASTER", () =>
      masterService.transfer({
        subaccountId: sub.subaccountId,
        transferType: "TRANSFER_OUT",
        amount: amt.toNumber(),
      })
    );
    txn.exchangeTxnId = res?.data?.txn_id;
    txn.status = "MASTER_RECEIVED";
    await txn.save();
  } catch (err) {
    txn.status = "FAILED";
    txn.failureReason = err.message;
    await txn.save();
    throw err;
  }

  // 2. master -> CoinSwitch main book
  try {
    const res = await runStep(txn, "MASTER_TO_MAINBOOK", () =>
      masterService.transferMainBookToMaster({
        direction: "OUT",
        amount: amt.toNumber(),
        clientTxnId: txn.clientTxnId,
      })
    );
    txn.mainBookTxnId = res?.data?.txn_id;
    txn.status = "EXCHANGE_TRANSFERRED";
    await txn.save();
  } catch (err) {
    txn.failureReason = err.message;
    // Put the USDT back in the user's subaccount (not possible if it is disabled)
    const returned =
      sub.status !== "DISABLED" &&
      (await compensate(txn, "ROLLBACK_MASTER_TO_SUBACCOUNT", () =>
        masterService.transfer({
          subaccountId: sub.subaccountId,
          transferType: "TRANSFER_IN",
          amount: amt.toNumber(),
        })
      ));
    txn.status = returned ? "FAILED" : "NEEDS_RECONCILIATION";
    await txn.save();
    throw err;
  }

  // 3. Platinx main wallet: credit INR
  try {
    txn.mainWalletRef = await runStep(txn, "MAIN_WALLET_CREDIT", () =>
      mainWallet.credit(sub.user, amountINR.toString(), txn.clientTxnId)
    );
    txn.status = "SUCCESS";
    await txn.save();
  } catch (err) {
    // USDT is already back in the main book; ops must credit the user manually
    txn.status = "NEEDS_RECONCILIATION";
    txn.failureReason = err.message;
    await txn.save();
    console.error("[options] withdraw credit failed, needs reconciliation", txn._id, err.message);
    throw err;
  }

  await bumpFlows(sub, { withdrawn: amt });
  const balance = await syncBalance(sub).catch(() => null);
  return { dryRun: false, transaction: txn, balance };
};

const bumpFlows = async (sub, { deposited, withdrawn }) => {
  const p = await OptionsPortfolio.findOneAndUpdate(
    { subAccount: sub._id },
    { $setOnInsert: { user: sub.user } },
    { upsert: true, new: true }
  );
  const dep = new Decimal(p.totalDeposited || 0).plus(deposited || 0);
  const wd = new Decimal(p.totalWithdrawn || 0).plus(withdrawn || 0);
  p.totalDeposited = dep.toString();
  p.totalWithdrawn = wd.toString();
  p.netInvested = dep.minus(wd).toString();
  await p.save();
};

/**
 * Store a CoinSwitch balance payload (subaccount balance API) into OptionsWallet + portfolio.
 */
const applyBalancePayload = async (sub, data) => {
  const detail = data?.balance_detail || {};
  const usdt = (detail.coin || []).find((c) => String(c.coin).toUpperCase() === config.coin) || {};

  const wallet = await OptionsWallet.findOneAndUpdate(
    { subAccount: sub._id, asset: config.coin },
    {
      $set: {
        user: sub.user,
        walletBalance: usdt.walletBalance ?? "0",
        equity: usdt.equity ?? "0",
        availableBalance:
          usdt.availableToWithdraw ?? usdt.availableBalance ?? detail.totalAvailableBalance ?? usdt.walletBalance ?? "0",
        unrealisedPnl: usdt.unrealisedPnl ?? "0",
        walletBalanceINR: usdt.walletBalanceINR ?? "0",
        equityINR: usdt.equityINR ?? "0",
        usdtInrRate: data?.usdt_inr_rate ?? "0",
        accountType: data?.account_type,
        lastSyncedAt: new Date(),
        raw: detail,
      },
    },
    { upsert: true, new: true }
  );

  await OptionsPortfolio.findOneAndUpdate(
    { subAccount: sub._id },
    {
      $set: {
        user: sub.user,
        totalEquity: detail.totalEquity ?? usdt.equity ?? "0",
        totalEquityINR: detail.totalEquityINR ?? "0",
        walletBalance: usdt.walletBalance ?? "0",
        unrealisedPnl: usdt.unrealisedPnl ?? "0",
        usdtInrRate: data?.usdt_inr_rate ?? "0",
        lastSyncedAt: new Date(),
      },
    },
    { upsert: true }
  );

  return wallet;
};

/**
 * Fetch the live subaccount balance from CoinSwitch and persist it.
 */
const syncBalance = async (sub) => {
  if (!sub?.subaccountId) throw new AppError("Options subaccount not created yet", 404);
  const res = await masterService.getSubaccountBalance(sub.subaccountId);
  if (isDryRun(res)) return { dryRun: true, request: res.request };

  const data = res?.data || {};
  if (typeof data.is_active === "boolean" && sub.isActive !== data.is_active) {
    await OptionsSubAccount.updateOne(
      { _id: sub._id },
      { isActive: data.is_active, status: data.is_active ? "ACTIVE" : "DISABLED" }
    );
  }
  return applyBalancePayload(sub, data);
};

const getStoredBalance = (sub) => OptionsWallet.findOne({ subAccount: sub._id, asset: config.coin });

const getTransactions = async (sub, { type, status, page = 1, limit = 30 }) => {
  const q = { subAccount: sub._id };
  if (type) q.type = String(type).toUpperCase();
  if (status) q.status = String(status).toUpperCase();
  const lim = Math.min(Number(limit) || 30, 100);
  const pg = Math.max(Number(page) || 1, 1);
  const [items, total] = await Promise.all([
    OptionsTransaction.find(q).sort({ createdAt: -1 }).skip((pg - 1) * lim).limit(lim),
    OptionsTransaction.countDocuments(q),
  ]);
  return { items, total, page: pg, totalPages: Math.ceil(total / lim) };
};

/**
 * Admin: move USDT between the Platinx CoinSwitch main book and the master account.
 */
const fundMaster = async ({ direction, amount, masterSubaccountId }) => {
  const amt = parseAmount(amount);
  const res = await masterService.transferMainBookToMaster({
    masterSubaccountId,
    direction,
    amount: amt.toNumber(),
    clientTxnId: uuidv4(),
  });
  if (isDryRun(res)) return { dryRun: true, request: res.request };
  return { dryRun: false, result: res?.data };
};

module.exports = {
  getUsdtInrRate,
  deposit,
  withdraw,
  syncBalance,
  applyBalancePayload,
  getStoredBalance,
  getTransactions,
  fundMaster,
};
