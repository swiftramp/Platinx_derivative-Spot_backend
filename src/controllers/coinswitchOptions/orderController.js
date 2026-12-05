// controllers/coinswitchOptions/orderController.js
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const { orderService } = require("../../services/coinswitchOptions");
const { present } = require("../../services/coinswitchOptions/currency");

// Prices/values go out in INR (stored in USDT). A dry-run `request` is left as signed (USDT).
const withOrder = (result) => (result && result.order ? { ...result, order: present.order(result.order) } : result);
const page = (fn, result) => ({ ...result, items: present.list(fn, result.items) });

// POST /api/options/orders  { symbol, side, orderType, qty, price?(INR), timeInForce?, reduceOnly?, orderIv? }
exports.placeOrder = catchAsync(async (req, res) => {
  const result = await orderService.placeOrder(req.optionsSubAccount, req.body);
  respond(res, "Options order placed", withOrder(result), result.dryRun ? 200 : 201);
});

// PATCH /api/options/orders  { orderId | orderLinkId, price?(INR), qty?, orderIv? }
exports.amendOrder = catchAsync(async (req, res) => {
  respond(res, "Options order modified", withOrder(await orderService.amendOrder(req.optionsSubAccount, req.body)));
});

// POST /api/options/orders/cancel  { orderId | orderLinkId }
exports.cancelOrder = catchAsync(async (req, res) => {
  respond(
    res,
    "Options order cancel requested",
    withOrder(await orderService.cancelOrder(req.optionsSubAccount, req.body))
  );
});

// POST /api/options/orders/cancel-all  { symbol?, baseCoin? }
exports.cancelAllOrders = catchAsync(async (req, res) => {
  respond(res, "Cancel all requested", await orderService.cancelAllOrders(req.optionsSubAccount, req.body));
});

// GET /api/options/orders?status=open|closed|<orderStatus>&symbol=&page=&limit=
exports.listOrders = catchAsync(async (req, res) => {
  respond(res, "Options orders", page(present.order, await orderService.listOrders(req.optionsSubAccount, req.query)));
});

// GET /api/options/orders/detail?orderId=|orderLinkId=&refresh=true
exports.getOrder = catchAsync(async (req, res) => {
  const { orderId, orderLinkId, refresh } = req.query;
  respond(
    res,
    "Options order",
    withOrder(await orderService.getOrder(req.optionsSubAccount, { orderId, orderLinkId, refresh: refresh === "true" }))
  );
});

// POST /api/options/orders/sync  { includeHistory? }
exports.syncOrders = catchAsync(async (req, res) => {
  respond(
    res,
    "Options orders synced",
    await orderService.syncOrders(req.optionsSubAccount, { includeHistory: Boolean(req.body?.includeHistory) })
  );
});

// GET /api/options/trades?symbol=&orderId=&page=&limit=
exports.listTrades = catchAsync(async (req, res) => {
  respond(res, "Options trades", page(present.trade, await orderService.listTrades(req.optionsSubAccount, req.query)));
});

// POST /api/options/trades/sync  { symbol? }
exports.syncTrades = catchAsync(async (req, res) => {
  respond(res, "Options trades synced", await orderService.syncTrades(req.optionsSubAccount, req.body || {}));
});
