// services/coinswitchOptions/auth.js
// Ed25519 signing for every CoinSwitch surface used by the options integration:
//   1. B2B master APIs (/dma/api/v1/master/*)  -> METHOD + PATH + EPOCH(seconds), no query, no body
//   2. Trading APIs (/v5/*) with a subaccount key -> METHOD + PATH[?query] + EPOCH(ms) [+ canonical body]
//      (same convention as the existing futures integration in utils/signatureHelper.js)
//   3. NATS private stream token -> sign "GET/ws" + EPOCH(seconds), base64 JSON token

const ed25519 = require("@noble/ed25519");
const { sha512 } = require("@noble/hashes/sha2.js");

ed25519.hashes.sha512 = sha512;

// CoinSwitch secrets are hex. Accept a 32-byte seed or a 64-byte (seed + public key) secret.
const toSeed = (secretHex) => {
  if (!secretHex) throw new Error("API secret is missing");
  const clean = String(secretHex).trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]+$/.test(clean)) throw new Error("API secret must be hex encoded");
  const bytes = Buffer.from(clean, "hex");
  if (bytes.length === 32) return Uint8Array.from(bytes);
  if (bytes.length === 64) return Uint8Array.from(bytes.subarray(0, 32));
  throw new Error(`API secret has unexpected length (${bytes.length} bytes)`);
};

const sign = (message, secretHex) => {
  const sig = ed25519.sign(new TextEncoder().encode(message), toSeed(secretHex));
  return Buffer.from(sig).toString("hex");
};

const epochSeconds = () => Math.floor(Date.now() / 1000).toString();
const epochMillis = () => Date.now().toString();

// Sorted-key compact JSON, matching utils/signatureHelper.js canonicalJson
const canonicalJson = (obj) => {
  const sorted = {};
  Object.keys(obj)
    .sort()
    .forEach((k) => {
      sorted[k] = obj[k];
    });
  return JSON.stringify(sorted);
};

/**
 * Headers for B2B master endpoints (and other HFT/DMA endpoints signed the same way).
 * @param {string} method  HTTP method
 * @param {string} fullPath path after host, including /dma prefix (plus "?query" when signing it)
 */
const buildMasterHeaders = (method, fullPath, apiKey, apiSecret) => {
  if (!apiKey || !apiSecret) {
    throw new Error("CS_OPTIONS_MASTER_API_KEY / CS_OPTIONS_MASTER_API_SECRET are not configured");
  }
  // Official docs (api-trading.coinswitch.co/get-started/authentication): epoch in MILLISECONDS,
  // message = METHOD + decoded path_with_query + epoch. The B2B PDF example used seconds.
  const epoch = process.env.CS_OPTIONS_MASTER_EPOCH_UNIT === "s" ? epochSeconds() : epochMillis();
  const message = method.toUpperCase() + fullPath + epoch;
  return {
    "Content-Type": "application/json",
    "X-Auth-Apikey": apiKey,
    "X-AUTH-SIGNATURE": sign(message, apiSecret),
    "X-AUTH-EPOCH": epoch,
  };
};

/**
 * Headers for /v5 trading endpoints, signed with the user's subaccount credentials.
 */
const buildTradingHeaders = (method, path, query = {}, body = null, apiKey, apiSecret) => {
  if (!apiKey || !apiSecret) throw new Error("Subaccount API credentials are missing");
  const m = method.toUpperCase();
  // const epoch = epochMillis();
  const epoch = epochSeconds(); // CoinSwitch docs say ms, but the example uses seconds
  
  const qs = new URLSearchParams(query).toString();
  const signingPath = qs ? decodeURIComponent(`${path}?${qs}`) : path;

  let message = m + signingPath + epoch;
  // if (body && ["POST", "PUT", "DELETE"].includes(m)) {
  //   message += canonicalJson(body);
  // }

  return {
    "Content-Type": "application/json",
    "X-AUTH-APIKEY": apiKey,
    "X-AUTH-SIGNATURE": sign(message, apiSecret),
    "X-AUTH-EPOCH": epoch,
  };
};

/**
 * Connection token for the CoinSwitch private NATS stream. Must be rebuilt on every (re)connect;
 * the server only accepts epochs within 30s.
 */
const buildNatsToken = (apiKey, apiSecret) => {
  const epoch = epochSeconds();
  // const epoch = epochMillis(); // CoinSwitch docs say ms, but the example uses seconds
  const payload = {
    api_key: apiKey,
    signature: sign(`GET/ws${epoch}`, apiSecret),
    epoch,
  };
  console.log('payload of nats token : ', payload);
  return Buffer.from(JSON.stringify(payload)).toString("base64");
};

module.exports = {
  sign,
  canonicalJson,
  buildMasterHeaders,
  buildTradingHeaders,
  buildNatsToken,
};
