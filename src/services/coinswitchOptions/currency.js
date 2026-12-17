// services/coinswitchOptions/currency.js
// Platinx users see CoinSwitch options in INR, but CoinSwitch quotes and settles options in USDT.
// The conversion happens only at our edges, at a fixed rate from env (CS_OPTIONS_CONVERSION_RATE):
//   request  (user -> us):  INR / rate = USDT sent to CoinSwitch
//   response (us -> user):  USDT * rate = INR shown to the user (REST and options websocket)
// Orders, trades and positions are stored in USDT. The options wallet and fund transfers store
// both USDT and INR (USDT x rate), so the database itself shows the INR side at the fixed rate.

const Decimal = require("decimal.js");
const AppError = require("../../utils/AppError");

// USDT amounts sent to CoinSwitch (transfers, prices) are cut to this many decimals
const USDT_DECIMALS = 6;

const getRate = () => {
  const raw = process.env.CS_OPTIONS_CONVERSION_RATE;
  let rate;
  try {
    rate = new Decimal(raw);
  } catch (e) {
    rate = null;
  }
  if (!rate || !rate.isFinite() || rate.lte(0)) {
    throw new AppError("CS_OPTIONS_CONVERSION_RATE is not configured", 500);
  }
  return rate;
};

const fmt = (d) => d.toFixed().replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

/**
 * INR amount from the user -> USDT Decimal for CoinSwitch.
 * rounding: Decimal.ROUND_DOWN (default) or ROUND_UP, applied at USDT_DECIMALS.
 */
const inrToUsdt = (inr, rounding = Decimal.ROUND_DOWN) =>
  new Decimal(inr).div(getRate()).toDecimalPlaces(USDT_DECIMALS, rounding);

// Fund transfers (main wallet <-> options) move INR and USDT with 2 decimals each
const TRANSFER_DECIMALS = 2;
const INR_DECIMALS = 2;

/**
 * Exact amounts for a fund transfer. USDT is cut down to 2 decimals and the INR that moves is
 * that USDT x rate, so neither side is rounded away: with rate 104, 0.01 USDT = ₹1.04 exactly.
 * The rest of the requested INR (under one 0.01 USDT step) stays in the user's wallet.
 * @param {Decimal|string|number} requestedInr
 * @param {"DEBIT"|"CREDIT"} side  INR rounding if the rate ever has decimals: debit up, credit down
 * @returns {{ amountUsdt: Decimal, amountInr: Decimal, remainderInr: Decimal }}
 */
const transferAmounts = (requestedInr, side = "DEBIT") => {
  const inr = new Decimal(requestedInr);
  const amountUsdt = inr.div(getRate()).toDecimalPlaces(TRANSFER_DECIMALS, Decimal.ROUND_DOWN);
  const rounding = side === "DEBIT" ? Decimal.ROUND_UP : Decimal.ROUND_DOWN;
  const amountInr = amountUsdt.mul(getRate()).toDecimalPlaces(INR_DECIMALS, rounding);
  return { amountUsdt, amountInr, remainderInr: inr.minus(amountInr) };
};

/** Smallest INR amount that moves at least 0.01 USDT (₹1.04 at rate 104). */
const minTransferInr = () =>
  new Decimal(1).div(new Decimal(10).pow(TRANSFER_DECIMALS)).mul(getRate()).toDecimalPlaces(INR_DECIMALS, Decimal.ROUND_UP);

/** USDT value (string/number/Decimal) -> INR string. Empty values pass through untouched. */
const usdtToInr = (usdt) => {
  if (usdt === undefined || usdt === null || usdt === "") return usdt;
  let d;
  try {
    d = new Decimal(String(usdt));
  } catch (e) {
    return usdt; // not numeric, leave as is
  }
  if (!d.isFinite()) return usdt;
  return fmt(d.mul(getRate()));
};

const plain = (doc) => {
  if (!doc) return doc;
  if (typeof doc.toJSON === "function") return doc.toJSON();
  return { ...doc };
};

const convertKeys = (obj, keys) => {
  keys.forEach((k) => {
    if (k in obj) obj[k] = usdtToInr(obj[k]);
  });
  return obj;
};

// USDT-denominated fields per entity (qty / size / greeks delta+gamma / IV are not money)
const ORDER_KEYS = ["price", "avgPrice", "cumExecValue", "cumExecFee"];
const TRADE_KEYS = ["execPrice", "execValue", "execFee", "markPrice", "indexPrice"];
const POSITION_KEYS = ["avgPrice", "markPrice", "positionValue", "unrealisedPnl", "cumRealisedPnl", "vega", "theta"];
const PORTFOLIO_KEYS = [
  "totalEquity",
  "walletBalance",
  "unrealisedPnl",
  "realisedPnl",
  "positionsValue",
  "totalDeposited",
  "totalWithdrawn",
  "netInvested",
];

// Keys found in raw CoinSwitch (Bybit v5 style) order/trade/wallet payloads that carry USDT values
const RAW_KEYS = new Set([
  ...ORDER_KEYS,
  ...TRADE_KEYS,
  ...POSITION_KEYS,
  "orderPrice",
  "lastPriceOnCreated",
  "triggerPrice",
  "takeProfit",
  "stopLoss",
  "totalEquity",
  "totalWalletBalance",
  "totalMarginBalance",
  "totalAvailableBalance",
  "totalPerpUPL",
  "totalInitialMargin",
  "totalMaintenanceMargin",
  "walletBalance",
  "equity",
  "usdValue",
  "availableToWithdraw",
  "availableBalance",
  "totalOrderIM",
  "totalPositionIM",
  "totalPositionMM",
  "accruedInterest",
  "bonus",
  "locked",
  "closedPnl",
  "execPnl",
  "leavesValue",
]);

/** Deep-convert known USDT keys of an untyped exchange payload (used for raw socket pushes). */
const convertRaw = (value) => {
  if (Array.isArray(value)) return value.map(convertRaw);
  if (!value || typeof value !== "object") return value;
  const out = {};
  Object.entries(value).forEach(([k, v]) => {
    if (v && typeof v === "object") out[k] = convertRaw(v);
    else out[k] = RAW_KEYS.has(k) ? usdtToInr(v) : v;
  });
  return out;
};

// `raw` (when selected) is the exchange payload as received: convert its USDT values too
const withRaw = (o) => {
  if (o.raw && typeof o.raw === "object") o.raw = convertRaw(o.raw);
  return o;
};

const order = (doc) => doc && withRaw(convertKeys(plain(doc), ORDER_KEYS));
const trade = (doc) => doc && withRaw(convertKeys(plain(doc), TRADE_KEYS));
const position = (doc) => doc && withRaw(convertKeys(plain(doc), POSITION_KEYS));

// The wallet goes out as stored (CoinSwitch values untouched); the Platinx INR view
// (USDT x conversion rate) is added under `showPlatinx`
const wallet = (doc) => {
  if (!doc) return doc;
  const o = plain(doc);
  return {
    ...o,
    showPlatinx: {
      asset: "INR",
      walletBalance: o.walletBalanceInr,
      availableBalance: o.availableBalanceInr,
      equity: o.equityInr,
      unrealisedPnl: o.unrealisedPnlInr,
      conversionRate: o.conversionRate,
      raw: o.raw && typeof o.raw === "object" ? convertRaw(o.raw) : o.raw,
    },
  };
};

const portfolio = (doc) => {
  if (!doc) return doc;
  const o = plain(doc);
  const usdtEquity = o.totalEquity;
  convertKeys(o, PORTFOLIO_KEYS);
  o.totalEquityINR = usdtToInr(usdtEquity);
  o.usdtInrRate = fmt(getRate());
  return o;
};

// User-facing view of a fund transfer: raw CoinSwitch / main wallet responses stay internal
const transaction = (doc) => {
  if (!doc) return doc;
  const { coinswitchResponses, mainWalletResponses, steps, ...o } = plain(doc);
  return { ...o, asset: "INR", amount: o.amountInr };
};

const list = (fn, items) => (Array.isArray(items) ? items.map(fn) : items);

// USDT money fields of each options record, copied in INR under `showPlatinx` (see showPlatinx.js)
const MONEY_FIELDS = {
  order: ORDER_KEYS,
  trade: TRADE_KEYS,
  position: POSITION_KEYS,
  portfolio: PORTFOLIO_KEYS,
};

module.exports = {
  MONEY_FIELDS,
  USDT_DECIMALS,
  TRANSFER_DECIMALS,
  getRate,
  inrToUsdt,
  transferAmounts,
  minTransferInr,
  usdtToInr,
  convertRaw,
  present: { order, trade, position, wallet, portfolio, transaction, list },
};
