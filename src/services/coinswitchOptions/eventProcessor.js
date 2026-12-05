// services/coinswitchOptions/eventProcessor.js
// Handles events from the CoinSwitch NATS private stream:
//   persist to MongoDB -> push to the owning Platinx user over the options websocket.
//
// Event envelope (from CoinSwitch): { type, subject, timestamp, data: <raw payload> }
// The raw payload format is exchange-defined; we accept a single object, an array,
// or { data: [...] } (Bybit-style).

const orderService = require("./orderService");
const walletService = require("./walletService");
const positionService = require("./positionService");
const userSocket = require("./userSocketService");
const { present, convertRaw } = require("./currency");

// Everything pushed to users is in INR (CoinSwitch sends USDT); channels and shapes are unchanged.

const toItems = (payload) => {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  if (payload.data && typeof payload.data === "object") return [payload.data];
  return [payload];
};

const assetClassOf = (subject = "") => (subject.includes(".options.") ? "options" : "futures");

const handleOrder = async (sub, items) => {
  for (const item of items) {
    const order = await orderService.upsertOrderFromExchange(sub, item, "NATS");
    userSocket.pushToUser(sub.user, "options.order", order ? present.order(order) : convertRaw(item));
  }
  positionService.recomputePortfolio(sub).catch(() => {});
};

const handleTrade = async (sub, items) => {
  for (const item of items) {
    const trade = await orderService.upsertTradeFromExchange(sub, item, "NATS");
    userSocket.pushToUser(sub.user, "options.trade", trade ? present.trade(trade) : convertRaw(item));
  }
  // A fill changes positions: refresh them in the background (only when live)
  positionService
    .syncPositions(sub)
    .then((r) => {
      if (!r?.dryRun) {
        return positionService
          .listPositions(sub)
          .then((positions) =>
            userSocket.pushToUser(sub.user, "options.position", present.list(present.position, positions))
          );
      }
      return null;
    })
    .catch((e) => console.error("[options] position refresh failed:", e.message));
};

const handleWallet = async (sub, items) => {
  userSocket.pushToUser(sub.user, "options.wallet", convertRaw(items));
  // Wallet payload shape varies; re-read the authoritative balance from the B2B API
  walletService
    .syncBalance(sub)
    .catch((e) => console.error("[options] balance refresh failed:", e.message));
};

/**
 * @param {object} sub   lean OptionsSubAccount document
 * @param {object} event parsed NATS message
 */
const handle = async (sub, event) => {
  const type = event?.type;
  const items = toItems(event?.data);
  const assetClass = assetClassOf(event?.subject);

  try {
    if (type === "order_updates" && assetClass === "options") return await handleOrder(sub, items);
    if (type === "trade_updates" && assetClass === "options") return await handleTrade(sub, items);
    if (type === "wallet_updates") return await handleWallet(sub, items);
    // Anything else is forwarded untouched so the frontend can still react
    userSocket.pushToUser(sub.user, `options.raw.${type || "unknown"}`, event);
  } catch (e) {
    console.error(`[options] failed to process ${type} for user ${sub.user}:`, e.message);
  }
};

module.exports = { handle };
