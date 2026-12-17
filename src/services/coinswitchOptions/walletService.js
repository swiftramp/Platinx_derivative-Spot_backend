// services/coinswitchOptions/walletService.js
// Keeps the local options wallet/portfolio in sync with CoinSwitch balances.
// Fund in / fund out live in ./OptionsFundService.
//
// CoinSwitch reports USDT; every INR value stored here is USDT x CS_OPTIONS_CONVERSION_RATE (see ./currency).
// CoinSwitch's own INR figures and market rate are ignored apart from coinswitchRate, kept for reference.

const Decimal = require("decimal.js");
const { v4: uuidv4 } = require("uuid");
const AppError = require("../../utils/AppError");
const { OptionsWallet, OptionsPortfolio, OptionsSubAccount } = require("../../models/coinswitchOptionsModels");
const masterService = require("./masterService");
const { isDryRun } = require("./httpClient");
const config = require("./config");
const currency = require("./currency");
const showPlatinx = require("./showPlatinx");
const OptionsWalletLedgerService = require("./OptionsWalletLedgerService");

const ledgerService = new OptionsWalletLedgerService();

const parseAmount = (amount) => {
  let d;
  try {
    d = new Decimal(amount);
  } catch (e) {
    throw new AppError("amount must be a number", 400);
  }
  if (!d.isFinite() || d.lte(0)) throw new AppError("amount must be greater than zero", 400);
  if (d.decimalPlaces() > currency.TRANSFER_DECIMALS) {
    throw new AppError(`amount supports at most ${currency.TRANSFER_DECIMALS} decimals`, 400);
  }
  return d;
};

/**
 * USDT/INR rate used for every options conversion (fixed, from CS_OPTIONS_CONVERSION_RATE).
 */
const getUsdtInrRate = async () => currency.getRate().toString();

/**
 * Store a CoinSwitch balance payload (subaccount balance API) into OptionsWallet + portfolio.
 */
const applyBalancePayload = async (sub, data) => {
  const detail = data?.balance_detail || {};
  // CoinSwitch nests the account under balance_detail.list[0] (Bybit v5 shape); older payloads had it flat
  const account = Array.isArray(detail.list) ? detail.list[0] || {} : detail;
  const usdt = (account.coin || []).find((c) => String(c.coin).toUpperCase() === config.coin) || {};

  // CoinSwitch sends "" for fields it does not fill (e.g. availableToWithdraw): treat those as missing
  const pick = (...values) => values.find((v) => v !== undefined && v !== null && v !== "");

  const walletBalanceUsdt = pick(usdt.walletBalance, "0");
  const availableBalanceUsdt = pick(
    usdt.availableToWithdraw,
    usdt.availableBalance,
    account.totalAvailableBalance,
    walletBalanceUsdt
  );
  const equityUsdt = pick(usdt.equity, "0");
  const unrealisedPnlUsdt = pick(usdt.unrealisedPnl, "0");
  const totalEquityUsdt = pick(account.totalEquity, equityUsdt);
  const conversionRate = currency.getRate().toFixed();

  const wallet = await OptionsWallet.findOneAndUpdate(
    { subAccount: sub._id, asset: config.coin },
    {
      $set: {
        user: sub.user,
        walletBalanceUsdt,
        availableBalanceUsdt,
        equityUsdt,
        unrealisedPnlUsdt,
        walletBalanceInr: currency.usdtToInr(walletBalanceUsdt),
        availableBalanceInr: currency.usdtToInr(availableBalanceUsdt),
        equityInr: currency.usdtToInr(equityUsdt),
        unrealisedPnlInr: currency.usdtToInr(unrealisedPnlUsdt),
        conversionRate,
        coinswitchRate: data?.usdt_inr_rate ?? "0",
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
        totalEquity: totalEquityUsdt,
        totalEquityINR: currency.usdtToInr(totalEquityUsdt),
        walletBalance: walletBalanceUsdt,
        unrealisedPnl: unrealisedPnlUsdt,
        usdtInrRate: conversionRate,
        lastSyncedAt: new Date(),
      },
    },
    { upsert: true }
  );
  await showPlatinx.refreshPortfolio(sub._id);

  // Log any balance movement not caused by a fund transfer (trading P&L, fees, settlement)
  await ledgerService
    .RecordSync(sub, walletBalanceUsdt)
    .catch((e) => console.error(`[options] ledger sync failed for user ${sub.user}:`, e.message));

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
  syncBalance,
  applyBalancePayload,
  getStoredBalance,
  fundMaster,
};
