// services/pi42Socket/config.js
// Read lazily so that dotenv has loaded before first use.

const trimSlash = (url) => url.replace(/\/+$/, "");

const config = {
  // Must be the same Pi42 environment (pilot / production) as the credentials in use.
  get streamUrl() {
    return trimSlash(process.env.PI42_SOCKET_URL || "https://fawss-uds.pi42.com/auth-stream");
  },

  // "cookie"    - partner login with SOCKET_COOKIE (default)
  // "listenKey" - https://docs.pi42.com/#authenticated-web-sockets, needs PI42_API_KEY / PI42_API_SECRET
  get authMode() {
    return process.env.PI42_SOCKET_AUTH || "cookie";
  },
  get cookie() {
    return process.env.SOCKET_COOKIE;
  },

  // Pi42 API key pair. Not API_KEY / API_SECRET, which belong to CoinSwitch.
  get apiKey() {
    return process.env.PI42_API_KEY;
  },
  get apiSecret() {
    return process.env.PI42_API_SECRET;
  },
  get authBaseUrl() {
    return trimSlash(process.env.PI42_AUTH_BASE_URL || "https://fapi.pi42.com");
  },

  // Pi42 requires a renewal at least once per hour.
  listenKeyRenewMs: 30 * 60 * 1000,
  reconnectDelayMs: 5 * 1000,
};

module.exports = config;
