// services/coinswitchOptions/mainWalletClient.js
// Debit / credit the user's Platinx main wallet (INR). Mirrors the spot wallet integration
// (POST {MAIN_WALLET_BASE_URL}/<path> with "client-secret" header and { user_id, amount }).
// The options-specific paths are configurable: CS_OPTIONS_MAIN_WALLET_DEBIT_PATH / _CREDIT_PATH.

const axios = require("axios");
const AppError = require("../../utils/AppError");
const config = require("./config");
const UpstreamError = require("./upstreamError");

const call = async (path, user, amountINR, reference) => {
  console.log('\n\n\n-------print all function params', path, user, amountINR, reference,'\n\n\n');
  if (!config.mainWalletBaseUrl) throw new AppError("MAIN_WALLET_BASE_URL is not configured", 500);
  const url = `${config.mainWalletBaseUrl}${path}`;
  const step = path === config.mainWalletDebitPath ? "Main wallet debit" : "Main wallet credit";

  const body = { user_id: user, amount: Number(amountINR), reference, product: "OPTIONS" };

  // Keep the raw response text so the console shows exactly what the wallet API sent
  const parse = (raw) => {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return raw;
    }
  };
  const logExact = (status, raw) =>
    console.log(
      `[options] ${step} -> POST ${url}\n  request : ${JSON.stringify(body)}\n  status  : ${status}\n  response: ${raw}`
    );

  let res;
  try {
    res = await axios.post(url, body, {
      headers: {
        "Content-Type": "application/json",
        "client-secret": config.platinxClientSecret,
      },
      timeout: config.requestTimeoutMs,
      transformResponse: [(raw) => raw],
    });
  } catch (err) {
    if (err.response) {
      logExact(err.response.status, err.response.data);
      err.response.data = parse(err.response.data);
    } else {
      logExact(err.code || "NO_RESPONSE", err.message);
    }
    throw UpstreamError.fromAxios("main-wallet", err);
  }

  logExact(res.status, res.data);
  res.data = parse(res.data);

  if (!res.data?.success) {
    // HTTP 2xx but rejected by the wallet: return its body as-is with 400
    throw new UpstreamError("main-wallet", 400, res.data);
  }
  return res.data;
};

const debit = (user, amountINR, reference) => call(config.mainWalletDebitPath, user, amountINR, reference);
const credit = (user, amountINR, reference) => call(config.mainWalletCreditPath, user, amountINR, reference);

module.exports = { debit, credit };
