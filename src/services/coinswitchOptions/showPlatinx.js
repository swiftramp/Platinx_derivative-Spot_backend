// services/coinswitchOptions/showPlatinx.js
// CoinSwitch trades options in USDT, so orders, trades, positions and the portfolio are stored in USDT.
// Each of these records also keeps `showPlatinx`: the same money fields in INR (USDT x fixed rate
// from CS_OPTIONS_CONVERSION_RATE), plus the rate that was used.

const mongoose = require("mongoose");
const { OptionsPortfolio } = require("../../models/coinswitchOptionsModels");
const currency = require("./currency");

const currentRate = () => currency.getRate().toFixed();

const toInr = (usdtValue) => currency.usdtToInr(usdtValue ?? "0");

/**
 * INR copy of the given USDT money fields.
 * @param {object} usdtRecord  order / trade / position values in USDT
 * @param {string[]} moneyFields
 */
const buildShowPlatinx = (usdtRecord, moneyFields) => {
  const showPlatinx = { usdtInrRate: currentRate() };
  moneyFields.forEach((field) => {
    showPlatinx[field] = toInr(usdtRecord[field]);
  });
  return showPlatinx;
};

const forOrder = (order) => buildShowPlatinx(order, currency.MONEY_FIELDS.order);
const forTrade = (trade) => buildShowPlatinx(trade, currency.MONEY_FIELDS.trade);
const forPosition = (position) => buildShowPlatinx(position, currency.MONEY_FIELDS.position);

/**
 * Rebuild the portfolio's `showPlatinx` from its stored USDT values, in one atomic update.
 * The portfolio is written piece by piece (balance sync, position sync, fund in/out),
 * so this runs after each of those writes.
 */
const refreshPortfolio = (subAccountId) => {
  const rate = mongoose.Types.Decimal128.fromString(currentRate());
  const inrValues = { usdtInrRate: rate };
  currency.MONEY_FIELDS.portfolio.forEach((field) => {
    inrValues[field] = { $multiply: [{ $ifNull: [`$${field}`, 0] }, rate] };
  });
  return OptionsPortfolio.updateOne({ subAccount: subAccountId }, [{ $set: { showPlatinx: inrValues } }]);
};

module.exports = { forOrder, forTrade, forPosition, refreshPortfolio };
