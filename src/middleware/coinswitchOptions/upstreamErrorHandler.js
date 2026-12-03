// middleware/coinswitchOptions/upstreamErrorHandler.js
// Returns upstream errors exactly as received: same HTTP status, same body.
// The header X-Upstream-Source tells which system produced it (coinswitch | main-wallet).
const UpstreamError = require("../../services/coinswitchOptions/upstreamError");

// eslint-disable-next-line no-unused-vars
module.exports = (err, req, res, next) => {
  if (!(err instanceof UpstreamError)) return next(err);
  res.set("X-Upstream-Source", err.source);
  const body = err.upstreamBody;
  if (body && typeof body === "object") return res.status(err.upstreamStatus).json(body);
  return res.status(err.upstreamStatus).send(body ?? "");
};
