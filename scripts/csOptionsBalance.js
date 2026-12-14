// scripts/csOptionsBalance.js
// Standalone: GET /master/subaccount/balance on CoinSwitch, signed exactly like
// src/services/coinswitchOptions (auth.js buildMasterHeaders + httpClient.js masterRequest).
// Run: node scripts/csOptionsBalance.js

const axios = require("axios");
const ed25519 = require("@noble/ed25519");
const { sha512 } = require("@noble/hashes/sha2.js");

// ---------------- config: fill these in ----------------
const BASE_URL = "https://dma.coinswitch.co";
const B2B_PREFIX = "/dma/api/v1";
const PATH = "/master/subaccount/balance";
const METHOD = "GET";
const SUBACCOUNT_ID = "1717986053";
const MASTER_API_KEY = ""; // CS_OPTIONS_MASTER_API_KEY
const MASTER_API_SECRET = ""; // CS_OPTIONS_MASTER_API_SECRET (hex)
const SIGN_QUERY = true; // CS_OPTIONS_SIGN_QUERY: include "?subaccount_id=..." in the signed path
const EPOCH_UNIT = "ms"; // CS_OPTIONS_MASTER_EPOCH_UNIT: "ms" or "s"
const TIMEOUT_MS = 15000;
// --------------------------------------------------------

ed25519.hashes.sha512 = sha512;

// CoinSwitch secrets are hex: a 32-byte seed or a 64-byte (seed + public key) secret
const toSeed = (secretHex) => {
  const bytes = Buffer.from(String(secretHex).trim().replace(/^0x/, ""), "hex");
  if (bytes.length === 32) return Uint8Array.from(bytes);
  if (bytes.length === 64) return Uint8Array.from(bytes.subarray(0, 32));
  throw new Error(`API secret has unexpected length (${bytes.length} bytes)`);
};

const sign = (message, secretHex) =>
  Buffer.from(ed25519.sign(new TextEncoder().encode(message), toSeed(secretHex))).toString("hex");

const toCurl = ({ method, url, headers, data }) => {
  const q = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
  const lines = [`curl --location --request ${method}`, `  ${q(url)}`];
  Object.entries(headers).forEach(([k, v]) => lines.push(`  --header ${q(`${k}: ${v}`)}`));
  if (data !== undefined && data !== null) lines.push(`  --data-raw ${q(JSON.stringify(data))}`);
  return lines.join(" \\\n");
};

const main = async () => {
  if (!MASTER_API_KEY || !MASTER_API_SECRET) throw new Error("Set MASTER_API_KEY and MASTER_API_SECRET at the top");

  const fullPath = `${B2B_PREFIX}${PATH}`;
  const qs = new URLSearchParams({ subaccount_id: SUBACCOUNT_ID }).toString();
  const url = `${BASE_URL}${fullPath}?${qs}`;

  // message = METHOD + path[?query] + epoch
  const signingPath = SIGN_QUERY ? decodeURIComponent(`${fullPath}?${qs}`) : fullPath;
  const epoch = EPOCH_UNIT === "s" ? Math.floor(Date.now() / 1000).toString() : Date.now().toString();
  const message = METHOD + signingPath + epoch;

  const headers = {
    "Content-Type": "application/json",
    "X-Auth-Apikey": MASTER_API_KEY,
    "X-AUTH-SIGNATURE": sign(message, MASTER_API_SECRET),
    "X-AUTH-EPOCH": epoch,
  };

  const request = { method: METHOD, url, headers, timeout: TIMEOUT_MS };
  console.log("signed message:", message);
  console.log(toCurl(request));

  try {
    const res = await axios(request);
    console.log("status:", res.status);
    console.log(JSON.stringify(res.data, null, 2));
  } catch (err) {
    console.error("error:", err?.response?.status || err.code, JSON.stringify(err?.response?.data ?? err.message, null, 2));
    process.exitCode = 1;
  }
};

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
