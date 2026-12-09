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

// INR values are stored on the wallet (USDT x conversion rate); the plain keys the frontend
// already reads (walletBalance, equity, ...) carry the INR value
const wallet = (doc) => {
  if (!doc) return doc;
  const o = withRaw(plain(doc));
  return {
    ...o,
    asset: "INR",
    walletBalance: o.walletBalanceInr,
    availableBalance: o.availableBalanceInr,
    equity: o.equityInr,
    unrealisedPnl: o.unrealisedPnlInr,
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

module.exports = {
  USDT_DECIMALS,
  getRate,
  inrToUsdt,
  usdtToInr,
  convertRaw,
  present: { order, trade, position, wallet, portfolio, transaction, list },
};
