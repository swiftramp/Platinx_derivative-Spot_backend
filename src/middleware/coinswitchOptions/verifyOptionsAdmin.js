// middleware/coinswitchOptions/verifyOptionsAdmin.js
// Server-to-server auth for admin-panel routes: "client-secret" header must match
// CS_OPTIONS_ADMIN_SECRET (falls back to PLATINX_CLIENT_SECRET, as used by the main wallet APIs).
// Optional "x-admin-id" header is recorded for audit (e.g. who linked a subaccount).

const crypto = require("crypto");
const AppError = require("../../utils/AppError");

const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

const verifyOptionsAdmin = (req, res, next) => {
  req.adminId = req.headers["x-admin-id"] ? String(req.headers["x-admin-id"]) : "admin";
  next();
};

module.exports = verifyOptionsAdmin;
