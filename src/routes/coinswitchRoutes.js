const express = require("express");
const {
  ping,
  getSinglePairTicker,
  getAllPairsTicker,
  getSpecificPairs,
} = require("../controllers/user/coinswitchSpot/coinswitchSpotController");
const {
  getCandles,
} = require("../controllers/user/coinswitchSpot/coinswitchSpotCandles");
const {
  getSupportedCoins,
  getCoinSwitchPairs,
} = require("../controllers/user/coinswitchSpot/coinswitchSpotActiveCoins");
const {
  getExchangePrecision,
} = require("../controllers/user/coinswitchSpot/coinswitchExchnagePrecision");
const {
  getTradeInfo,
  syncTradeInfo
} = require("../controllers/user/coinswitchSpot/coinswitchTradeInfo");
const {
  updateFuturesLeverage,
  setFuturesLeverage,
} = require("../controllers/user/coinswitchFuture/coinswitchUpdateLeverage");
const {
  getFuturesLeverage,
} = require("../controllers/user/coinswitchFuture/coinswithGetLeverage");
const {
  getFuturesWalletBalance,
} = require("../controllers/user/coinswitchFuture/coinswitchWalletBalance");
const {
  getUserPortfolioWithBalance,
  getUserPortfolio,
} = require("../controllers/user/coinswitchSpot/coinswitchSpotPortfolio");

const {
  getServerTime,
  getInstrumentsInfo,
  getTickers,
  getOrderbook,
  placeOrder,
  cancelOrder,
  getOpenOrders,
  getOrderHistory,
  getOrderDetails,
  getTradeHistory,
  switchPositionMode,
  getOpenPositions,
  setLeverage,
  setTpSl,
  transferFunds,
  closePosition,
} = require("../controllers/user/coinswitchHFT/coinswitchHFT");
const { createSpotOrder, createMasterSpotOrder, cancelSpotOrder, getAllSpotOrders, getSpotOpenOrders, getSpotClosedOrders } = require("../controllers/user/coinswitchSpot/coinswitchPlaceOrder");
const { getUserTrades, getSpotTrades } = require("../controllers/user/coinswitchSpot/coinswitchSpotTrades");
const { getSpotTradingFee } = require("../controllers/user/coinswitchSpot/coinswitchTradingFee");
const {
  depositINRForSpot,
  withdrawINRFromSpot,
  getTransactionHistory,
  getWalletBalance,
} = require("../controllers/user/coinswitchSpot/coinswitchWallet");

const resolveCoinswitchAccount = require("../middleware/resolveCoinswitchAccount");
const verifyAccessToken = require("../middleware/verifyAccessToken");
const resolveCoinswitchAccountFromToken = require("../middleware/resolveCoinswitchAccountFromToken");

const resolvePi42Account = require("../middleware/resolvePi42Account");
const { getCombinedWalletAndPortfolio } = require("../controllers/user/userProfile/userProfile");

const router = express.Router();

// 🔌 Connection test
router.get("/ping", ping);

// 📊spot Ticker endpoints
router.get("/ticker/single", getSinglePairTicker);
router.get("/ticker/all", getAllPairsTicker);
router.get("/ticker/specific", getSpecificPairs);

//candles
router.get("/candles", getCandles);

//active coins
router.get("/activeCoins", getSupportedCoins); // getSupportedCoins, syncTradeInfo
router.get("/pairs", getCoinSwitchPairs); // db

//exchange precision
router.post("/exchangePrecision", getExchangePrecision); // resolveCoinswitchAccount

//trade
router.get("/tradeInfo", getTradeInfo);
// router.get("/spot/syncTradeInfo", syncTradeInfo); // getSupportedCoins, syncTradeInfo

//portfolio
router.get("/balance/portfolio", getUserPortfolioWithBalance);
router.get("/portfolio", verifyAccessToken, resolveCoinswitchAccountFromToken, getUserPortfolio);

//orders
router.post('/master/order', createMasterSpotOrder); // done
router.post('/order', verifyAccessToken, resolveCoinswitchAccountFromToken, createSpotOrder); // done
router.delete('/orders/:orderId', verifyAccessToken, resolveCoinswitchAccountFromToken, cancelSpotOrder); // done
router.get('/orders', verifyAccessToken, resolveCoinswitchAccountFromToken, getAllSpotOrders); // done
// router.get('/spot/orders/open', getSpotOpenOrders);  // done
// router.get('/spot/orders/closed', getSpotClosedOrders);

//trades
router.get("/trades", verifyAccessToken, resolveCoinswitchAccountFromToken, getUserTrades);
// router.post('/spot/trades', getSpotTrades);

//trading fee (spot)
router.get('/trading-fee', getSpotTradingFee);

// wallet
router.post('/deposit-inr', verifyAccessToken, resolveCoinswitchAccountFromToken, depositINRForSpot);
router.post('/withdraw-inr', verifyAccessToken, resolveCoinswitchAccountFromToken, withdrawINRFromSpot);
router.get('/deposit-withdraw-history', verifyAccessToken, resolveCoinswitchAccountFromToken, getTransactionHistory);

// wallet balance
router.get('/wallet-balance', verifyAccessToken, resolveCoinswitchAccountFromToken, getWalletBalance);

router.get(
  "/combined-wallet-portfolio", 
  resolveCoinswitchAccount, resolvePi42Account, getCombinedWalletAndPortfolio
);

// Future endpoints (placeholders)
router.post("/futures/leverage", setFuturesLeverage);
router.get("/futures/leverage", getFuturesLeverage);
router.get("/futures/walletBalance", getFuturesWalletBalance);

// Futures Routes (Complete start to end: Fund in, config, trade, monitor, fund out)
router.post("/futures/transfer", transferFunds); // Step 1: Transfer funds IN/OUT
router.get("/futures/time", getServerTime); // Sync time
router.get("/futures/instruments", getInstrumentsInfo); // Get specs
router.get("/futures/tickers", getTickers); // Prices
router.get("/futures/orderbook", getOrderbook); // Depth
router.post("/futures/switch-mode", switchPositionMode); // Step 2: Set hedge/one-way
router.post("/futures/leverage", setLeverage); // Step 3: Set leverage
router.post("/futures/order", placeOrder); // Step 4: Place order
router.post("/futures/tpsl", setTpSl); // Step 5: Set TP/SL
router.post("/futures/close", closePosition); // Close position
router.post("/futures/cancel", cancelOrder); // Cancel open order
router.get("/futures/positions", getOpenPositions); // Tab: OPEN POSITIONS
router.get("/futures/open-orders", getOpenOrders); // Tab: OPEN ORDERS
router.get("/futures/trade-history", getTradeHistory); // Tab: TRADE HISTORY (executions)
router.get("/futures/order-history", getOrderHistory); // Tab: ORDER HISTORY (all orders)
router.get("/futures/order", getOrderDetails); // Specific order details

module.exports = router;
