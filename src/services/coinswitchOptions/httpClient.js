// services/coinswitchOptions/httpClient.js
// Single place where requests to CoinSwitch leave the server.
// When CS_OPTIONS_DRY_RUN is not "false", nothing is sent: the signed request is returned instead.

const axios = require("axios");
const AppError = require("../../utils/AppError");
const config = require("./config");
const UpstreamError = require("./upstreamError");
const { buildMasterHeaders, buildTradingHeaders } = require("./auth");

class DryRunResult {
  constructor(request) {
    this.dryRun = true;
    this.request = request;
  }
}

const redactHeaders = (headers) => {
  const out = { ...headers };
  ["X-Auth-Apikey", "X-AUTH-APIKEY"].forEach((h) => {
    if (out[h]) out[h] = `${String(out[h]).slice(0, 6)}…`;
  });
  return out;
};

// The exact request axios sends, as a ready-to-run curl command (full headers, same body)
const toCurl = ({ method, url, headers, data }) => {
  const q = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
  const lines = [`curl --location --request ${method}`, `  ${q(url)}`];
  Object.entries(headers || {}).forEach(([k, v]) => lines.push(`  --header ${q(`${k}: ${v}`)}`));
  if (data !== undefined && data !== null) {
    lines.push(`  --data-raw ${q(typeof data === "string" ? data : JSON.stringify(data))}`);
  }
  return lines.join(" \\\n");
};

const send = async ({ method, url, headers, data, context }) => {
  if (config.dryRun) {
    return new DryRunResult({ method, url, headers: redactHeaders(headers), data });
  }
  let res;
  try {
    const request = { method, url, headers, data, timeout: config.requestTimeoutMs };
    // console.log(toCurl(request));
    res = await axios(request);
  } catch (err) {
    console.log('errrrrrrrrrr\n\n\n errrrr \n\n\n, err')
    console.error(`[options] ${context} ${err?.response?.status || err.code} ${method} ${url} got=`, err?.response?.data);
    throw UpstreamError.fromAxios("coinswitch", err);
  }
  // Bybit-style APIs return HTTP 200 with retCode != 0 on business errors: return body as-is with 400
  if (res.data && typeof res.data.retCode === "number" && res.data.retCode !== 0) {
    console.error(`[options] ${context} rejected ${method} ${url} got=`, res.data);
    throw new UpstreamError("coinswitch", 400, res.data);
  }
  // console.log('\n\n\n ------ res.data ', JSON.stringify(res.data));
  return res.data;
};

/**
 * Call a B2B master endpoint, e.g. masterRequest("POST", "/master/subaccount/create").
 */
const masterRequest = (method, path, { query, body, context, apiKey, apiSecret } = {}) => {
  const fullPath = `${config.b2bPrefix}${path}`;
  const qs = query ? new URLSearchParams(query).toString() : "";
  const url = `${config.baseUrl}${fullPath}${qs ? `?${qs}` : ""}`;
  // The B2B PDF says to sign the path WITHOUT the query string, but CoinSwitch rejects
  // GET /master/subaccount/balance?subaccount_id=… signed that way ("Invalid signature").
  // Default: include the (decoded) query, like the spot/futures signing in utils/signatureHelper.js.
  const signingPath = qs && config.signQueryInMasterPath ? decodeURIComponent(`${fullPath}?${qs}`) : fullPath;
  const headers = buildMasterHeaders(
    method,
    signingPath,
    apiKey || config.masterApiKey,
    apiSecret || config.masterApiSecret
  );
  return send({ method, url, headers, data: body, context: context || `${method} ${path}` });
};

/**
 * /funds/transfer/master-account: signed like master calls, but with the Platinx CoinSwitch
 * MAIN BOOK key (master/subaccount keys are rejected with 403).
 */
const mainBookRequest = (method, path, { body, context } = {}) => {
  if (!config.mainBookApiKey || !config.mainBookApiSecret) {
    throw new AppError("CoinSwitch main book key not configured (CS_OPTIONS_MAIN_BOOK_API_KEY/SECRET or API_KEY/API_SECRET)", 500);
  }
  return masterRequest(method, path, {
    body,
    context,
    apiKey: config.mainBookApiKey,
    apiSecret: config.mainBookApiSecret,
  });
};

/**
 * Call a /v5 trading endpoint with a user's subaccount credentials.
 */
const tradingRequest = (method, path, { query = {}, body = null, credentials, context } = {}) => {
  if (!credentials?.apiKey || !credentials?.apiSecret) {
    throw new AppError("Options subaccount credentials not available", 500);
  }
  const qs = new URLSearchParams(query).toString();
  const url = `${config.baseUrl}${path}${qs ? `?${qs}` : ""}`;
  const headers = buildTradingHeaders(method, path, query, body, credentials.apiKey, credentials.apiSecret);
  return send({ method, url, headers, data: body || undefined, context: context || `${method} ${path}` });
};

const isDryRun = (r) => r instanceof DryRunResult;

module.exports = { masterRequest, mainBookRequest, tradingRequest, isDryRun, DryRunResult };
