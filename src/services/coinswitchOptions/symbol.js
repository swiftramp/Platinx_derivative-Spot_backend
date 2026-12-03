// services/coinswitchOptions/symbol.js
// Parse option contract symbols such as "BTC-27DEC26-100000-C" or "ETH-27DEC26-4000-P-USDT".

const parseOptionSymbol = (symbol) => {
  if (!symbol) return {};
  const parts = String(symbol).toUpperCase().split("-");
  if (parts.length < 4) return { underlying: parts[0] };
  const [underlying, expiry, strike, cp] = parts;
  let optionType = null;
  if (cp === "C") optionType = "CALL";
  if (cp === "P") optionType = "PUT";
  return {
    underlying,
    expiry,
    strike: /^\d+(\.\d+)?$/.test(strike) ? strike : undefined,
    optionType,
  };
};

module.exports = { parseOptionSymbol };
