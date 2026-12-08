// services/pi42Socket/eventHandlers.js
// What to do with each event of the authenticated stream.

const {
  cancelPi42OrderFromSocket,
  updatePartiallyFilledPi42OrderFromSocket,
  updateFilledPi42OrderFromSocket,
  handleOrderFailed,
} = require("../pi42OrderService");
const { getPi42UserByAccountId } = require("../pi42UserService");
const { createPi42TradeFromSocket } = require("../pi42TradeService");
const { createPi42WalletTransactionsFromTrade } = require("../pi42WalletTransactionService");
const { updateWalletFromBalanceUpdate } = require("../pi42WalletService");
const {
  closePi42PositionFromSocket,
  updatePi42PositionFromSocket,
  createPi42PositionFromSocket,
} = require("../pi42PositionService");

// Resolves the account an event belongs to, then calls handler(accountObjectId, data).
const withAccount = (handler) => async (data) => {
  const account = await getPi42UserByAccountId(data.accountId);
  if (!account) {
    console.warn("⚠️ No user found for accountId:", data.accountId);
    return;
  }
  await handler(account._id, data);
};

const logOnly = () => {};

const handlers = {
  // Orders
  newOrder: logOnly, // TODO: save to DB
  updateOrder: logOnly, // TODO: save to DB (a stop limit order was executed)
  orderFilled: (data) => updateFilledPi42OrderFromSocket(data),
  orderPartiallyFilled: (data) => updatePartiallyFilledPi42OrderFromSocket(data),
  orderCancelled: (data) => cancelPi42OrderFromSocket(data),
  orderFailed: (data) => handleOrderFailed(data),
  cancelOrderRequestFailed: logOnly,
  editOrderUpdate: logOnly,

  // Positions
  newPosition: withAccount((id, data) => createPi42PositionFromSocket(id, data)),
  updatePosition: withAccount((id, data) => updatePi42PositionFromSocket(id, data)),
  closePosition: withAccount((id, data) => closePi42PositionFromSocket(id, data)),
  liquidationAlert: logOnly,

  // Wallet and trades
  balanceUpdate: withAccount((id, data) => updateWalletFromBalanceUpdate(id, data)),
  marginCallAlert: logOnly,
  newTrade: withAccount((id, data) =>
    Promise.all([
      createPi42TradeFromSocket(id, data),
      createPi42WalletTransactionsFromTrade(id, data),
    ])
  ),
};

const registerEventHandlers = (socket) => {
  for (const [event, handler] of Object.entries(handlers)) {
    socket.on(event, async (data) => {
      console.log(`🔥 PI42 ${event}:`, data);
      try {
        await handler(data);
      } catch (error) {
        console.error(`❌ Error handling PI42 ${event}:`, error);
      }
    });
  }

  socket.onAny((event) => {
    if (!handlers[event] && event !== "sessionExpired") {
      console.log("🔥 PI42 unhandled event:", event);
    }
  });
};

module.exports = { registerEventHandlers };
