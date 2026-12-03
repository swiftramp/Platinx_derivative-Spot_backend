// services/coinswitchOptions/upstreamError.js
// Carries an upstream (CoinSwitch / Platinx main wallet) error unchanged so the API can return
// the exact HTTP status and body the upstream sent (401 -> 401, 404 -> 404, ...).

const AppError = require("../../utils/AppError");

class UpstreamError extends AppError {
  /**
   * @param {string} source  "coinswitch" | "main-wallet"
   * @param {number} status  upstream HTTP status (non-2xx; 2xx business rejections are mapped to 400)
   * @param {*}      body    upstream response body, returned as-is
   */
  constructor(source, status, body) {
    const msg =
      (body && typeof body === "object" && (body.message || body.msg || body.retMsg || body.error)) ||
      (typeof body === "string" && body) ||
      `Upstream ${source} error`;
    super(String(msg), status);
    this.source = source;
    this.upstreamStatus = status;
    this.upstreamBody = body;
  }
}

// Build from an axios error (or a network failure without a response)
UpstreamError.fromAxios = (source, err) => {
  if (err.response) {
    const s = err.response.status;
    return new UpstreamError(source, s >= 400 && s < 600 ? s : 502, err.response.data);
  }
  const status = err.code === "ECONNABORTED" ? 504 : 502;
  return new UpstreamError(source, status, { message: err.message, code: err.code });
};

module.exports = UpstreamError;
