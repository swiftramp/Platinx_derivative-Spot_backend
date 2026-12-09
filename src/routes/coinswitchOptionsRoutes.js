// routes/coinswitchOptionsRoutes.js  — mounted at /api/options
const express = require("express");
const upstreamErrorHandler = require("../middleware/coinswitchOptions/upstreamErrorHandler");
const verifyAccessToken = require("../middleware/verifyAccessToken");
const resolveOptionsSubAccount = require("../middleware/coinswitchOptions/resolveOptionsSubAccount");
const account = require("../controllers/coinswitchOptions/subAccountController");
const wallet = require("../controllers/coinswitchOptions/walletController");
const OptionsFundController = require("../controllers/coinswitchOptions/OptionsFundController");
const orders = require("../controllers/coinswitchOptions/orderController");
const positions = require("../controllers/coinswitchOptions/positionController");

const router = express.Router();
const optionsFundController = new OptionsFundController();

router.use(verifyAccessToken);

// account (subaccount) — available before the subaccount exists
router.get("/account", account.getMyAccount);
router.post("/account", account.createMyAccount);
// router.post("/account/regenerate-keys", account.regenerateAllKeys); // all users' keys, restricted to one user id

// everything below needs an existing subaccount
router.use(resolveOptionsSubAccount);

// wallet
router.post("/wallet/deposit", optionsFundController.FundIn);
router.post("/wallet/withdraw", optionsFundController.FundOut);
router.get("/wallet/transactions", optionsFundController.GetFundHistory);
router.get("/wallet/ledger", optionsFundController.GetWalletLedger);
router.get("/wallet/balance", wallet.getBalance);
router.get("/wallet/rate", wallet.getRate);
router.get("/portfolio", wallet.getPortfolio);

// orders
router.post("/orders", orders.placeOrder);
router.patch("/orders", orders.amendOrder);
router.get("/orders", orders.listOrders);
router.get("/orders/detail", orders.getOrder);
router.post("/orders/cancel", orders.cancelOrder);
router.post("/orders/cancel-all", orders.cancelAllOrders);
router.post("/orders/sync", orders.syncOrders);

// trades
router.get("/trades", orders.listTrades);
router.post("/trades/sync", orders.syncTrades);

// positions
router.get("/positions", positions.listPositions);

// upstream (CoinSwitch / main wallet) errors are returned exactly as received
router.use(upstreamErrorHandler);

module.exports = router;
