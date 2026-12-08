// services/coinswitchOptions/index.js
// Entry point for the CoinSwitch Options integration.

const config = require("./config");
const masterService = require("./masterService");
const subAccountService = require("./subAccountService");
const walletService = require("./walletService");
const orderService = require("./orderService");
const positionService = require("./positionService");
const natsService = require("./natsService");
const orderReconciler = require("./orderReconciler");
const userSocketService = require("./userSocketService");

/**
 * Start realtime pieces. Call once the HTTP server is listening and Mongo is connected.
 */
const startRealtime = async () => {
  console.log(`[options] CoinSwitch options DRY RUN = ${config.dryRun}`);
  if (config.userSocketEnabled) userSocketService.start();
  orderReconciler.start(); // before NATS: must run even if NATS is off or failing
  await natsService.start();
};

const stopRealtime = async () => {
  orderReconciler.stop();
  await natsService.stop();
  await userSocketService.stop();
};

module.exports = {
  config,
  masterService,
  subAccountService,
  walletService,
  orderService,
  positionService,
  natsService,
  orderReconciler,
  userSocketService,
  startRealtime,
  stopRealtime,
};
