// services/coinswitchOptions/orderService.js
// Options orders through the CoinSwitch /v5 trading API, signed with the USER'S subaccount key.
// Every order is stored locally first (PendingSubmit) so nothing is lost if the call fails.
// `price` from the user is INR; it is converted to USDT (CoinSwitch's quote currency) before sending.

const Decimal = require("decimal.js");
const { v4: uuidv4 } = require("uuid");
const AppError = require("../../utils/AppError");
const { OptionsOrder, OptionsTrade } = require("../../models/coinswitchOptionsModels");
const { tradingRequest, isDryRun } = require("./httpClient");
const { getCredentials } = require("./subAccountService");
const { parseOptionSymbol } = require("./symbol");
const config = require("./config");
const currency = require("./currency");
const showPlatinx = require("./showPlatinx");

const PATHS = {
  create: "/v5/order/create",
  amend: "/v5/order/amend",
  cancel: "/v5/order/cancel",
  cancelAll: "/v5/order/cancel-all",
  realtime: "/v5/order/realtime",
  history: "/v5/order/history",
  executions: "/v5/execution/list",
};

// CoinSwitch retCode: order is unknown or no longer open (filled, cancelled, ...)
const ORDER_NOT_FOUND = 110001;

const DAY_MS = 24 * 60 * 60 * 1000;

const SIDES = { BUY: "Buy", SELL: "Sell" };
const TYPES = { LIMIT: "Limit", MARKET: "Market" };
const TIFS = ["GTC", "IOC", "FOK", "PostOnly"];

const toDate = (ms) => {
  if (ms === undefined || ms === null || ms === "") return undefined;
  const n = Number(ms);
  return Number.isFinite(n) ? new Date(n) : new Date(ms);
};

const positiveDecimal = (v, field) => {
  let d;
  try {
    d = new Decimal(v);
  } catch (e) {
    throw new AppError(`${field} must be a number`, 400);
  }
  if (!d.isFinite() || d.lte(0)) throw new AppError(`${field} must be greater than zero`, 400);
  return d;
};

/**
 * User INR limit price -> USDT price for CoinSwitch. Rounding always respects the user's limit:
 * a Buy is rounded down (never pays more than asked), a Sell up (never sells for less).
 */
const inrPriceToUsdt = (inrPrice, side) => {
  const usdt = currency.inrToUsdt(inrPrice, side === "Sell" ? Decimal.ROUND_UP : Decimal.ROUND_DOWN);
  if (usdt.lte(0)) throw new AppError("price is too small", 400);
  return usdt;
};

const assertCanTrade = (sub) => {
  if (!sub?.subaccountId) throw new AppError("Options subaccount not created yet", 404);
  if (sub.status !== "ACTIVE") throw new AppError(`Options subaccount is ${sub.status}`, 400);
};

/**
 * Map an order object from CoinSwitch (REST list item or NATS order_update) to our schema.
 */
const normalizeOrder = (o) => {
  const parsed = parseOptionSymbol(o.symbol);
  const out = {
    orderId: o.orderId ? String(o.orderId) : undefined,
    orderLinkId: o.orderLinkId || undefined,
    symbol: o.symbol,
    ...parsed,
    side: o.side,
    orderType: o.orderType,
    timeInForce: o.timeInForce,
    reduceOnly: o.reduceOnly,
    price: o.price,
    qty: o.qty,
    cumExecQty: o.cumExecQty,
    cumExecValue: o.cumExecValue,
    cumExecFee: o.cumExecFee,
    avgPrice: o.avgPrice || undefined,
    orderStatus: o.orderStatus,
    rejectReason: o.rejectReason && o.rejectReason !== "EC_NoError" ? o.rejectReason : undefined,
    cancelType: o.cancelType && o.cancelType !== "UNKNOWN" ? o.cancelType : undefined,
    exchangeCreatedTime: toDate(o.createdTime),
    exchangeUpdatedTime: toDate(o.updatedTime),
    raw: o,
  };
  Object.keys(out).forEach((k) => (out[k] === undefined || out[k] === "") && delete out[k]);
  return out;
};

// Fills learned over REST come without their trades (NATS sends those separately):
// flag the order so orderReconciler fetches them.
const fillFlag = (source, newQty, oldQty) =>
  source === "SYNC" && new Decimal(String(newQty || 0)).gt(String(oldQty || 0))
    ? { fillSyncPendingSince: new Date() }
    : {};

/**
 * Upsert an exchange order into the DB. Ignores updates older than what we already have,
 * so a late REST response can't overwrite a newer NATS update (or vice versa).
 */
const upsertOrderFromExchange = async (sub, rawOrder, source = "SYNC") => {
  const n = normalizeOrder(rawOrder);
  if (!n.orderId && !n.orderLinkId) return null;

  const or = [];
  if (n.orderLinkId) or.push({ orderLinkId: n.orderLinkId });
  if (n.orderId) or.push({ orderId: n.orderId });

  const existing = await OptionsOrder.findOne({ subAccount: sub._id, $or: or });

  if (existing) {
    if (
      existing.exchangeUpdatedTime &&
      n.exchangeUpdatedTime &&
      existing.exchangeUpdatedTime > n.exchangeUpdatedTime
    ) {
      return existing; // stale update
    }
    Object.assign(existing, n, { source }, fillFlag(source, n.cumExecQty, existing.cumExecQty));
    existing.showPlatinx = showPlatinx.forOrder(existing);
    return existing.save();
  }

  // Order placed outside Platinx (or before we stored it): create it
  if (!n.symbol || !n.side || !n.orderType || n.qty === undefined) return null;
  try {
    return await OptionsOrder.create({
      ...n,
      ...fillFlag(source, n.cumExecQty, 0),
      showPlatinx: showPlatinx.forOrder(n),
      orderLinkId: n.orderLinkId || `ext-${n.orderId}`,
      subAccount: sub._id,
      user: sub.user,
      source,
    });
  } catch (e) {
    if (e.code === 11000) return OptionsOrder.findOne({ subAccount: sub._id, $or: or });
    throw e;
  }
};

const normalizeTrade = (t) => {
  const out = {
    execId: t.execId ? String(t.execId) : undefined,
    orderId: t.orderId ? String(t.orderId) : undefined,
    orderLinkId: t.orderLinkId || undefined,
    symbol: t.symbol,
    side: t.side,
    execPrice: t.execPrice,
    execQty: t.execQty,
    execValue: t.execValue,
    execFee: t.execFee,
    feeRate: t.feeRate,
    isMaker: t.isMaker,
    execType: t.execType,
    markPrice: t.markPrice,
    indexPrice: t.indexPrice,
    markIv: t.markIv,
    execTime: toDate(t.execTime),
    raw: t,
  };
  Object.keys(out).forEach((k) => (out[k] === undefined || out[k] === "") && delete out[k]);
  return out;
};

const upsertTradeFromExchange = async (sub, rawTrade, source = "SYNC") => {
  const n = normalizeTrade(rawTrade);
  if (!n.execId || !n.symbol) return null;
  return OptionsTrade.findOneAndUpdate(
    { execId: n.execId },
    { $set: { ...n, showPlatinx: showPlatinx.forTrade(n), subAccount: sub._id, user: sub.user, source } },
    { upsert: true, new: true }
  );
};

/**
 * Place a buy/sell options order.
 * input: { symbol, side, orderType, qty, price?, timeInForce?, reduceOnly?, orderIv? }
 */
const placeOrder = async (sub, input) => {
  assertCanTrade(sub);
  const { symbol, timeInForce, reduceOnly, orderIv } = input;

  if (!symbol) throw new AppError("symbol is required (e.g. BTC-27DEC26-100000-C)", 400);
  const side = SIDES[String(input.side || "").toUpperCase()];
  if (!side) throw new AppError("side must be Buy or Sell", 400);
  const orderType = TYPES[String(input.orderType || "").toUpperCase()];
  if (!orderType) throw new AppError("orderType must be Limit or Market", 400);
  const qty = positiveDecimal(input.qty, "qty");

  let price;
  if (orderType === "Limit") {
    if (input.price === undefined && !orderIv) throw new AppError("price is required for Limit orders", 400);
    if (input.price !== undefined) price = inrPriceToUsdt(positiveDecimal(input.price, "price"), side);
  }
  if (timeInForce && !TIFS.includes(timeInForce)) {
    throw new AppError(`timeInForce must be one of ${TIFS.join(", ")}`, 400);
  }

  const orderLinkId = uuidv4();
  const body = {
    category: config.category,
    symbol: String(symbol).toUpperCase(),
    side,
    orderType,
    qty: qty.toString(),
    orderLinkId,
  };
  if (price) body.price = price.toString();
  if (orderIv) body.orderIv = String(orderIv);
  if (timeInForce) body.timeInForce = timeInForce;
  else if (orderType === "Limit") body.timeInForce = "GTC";
  if (reduceOnly !== undefined) body.reduceOnly = Boolean(reduceOnly);

  const orderFields = {
    subAccount: sub._id,
    user: sub.user,
    orderLinkId,
    symbol: body.symbol,
    ...parseOptionSymbol(body.symbol),
    side,
    orderType,
    qty: body.qty,
    price: body.price || "0",
    timeInForce: body.timeInForce,
    reduceOnly: Boolean(body.reduceOnly),
    orderStatus: "PendingSubmit",
    source: "API",
  };
  const order = await OptionsOrder.create({ ...orderFields, showPlatinx: showPlatinx.forOrder(orderFields) });

  const credentials = await getCredentials(sub._id);
  let res;
  try {
    res = await tradingRequest("POST", PATHS.create, { body, credentials, context: "Place options order" });
  } catch (err) {
    order.orderStatus = "Failed";
    order.rejectReason = err.message;
    order.raw = err.exchangeResponse;
    await order.save();
    throw err;
  }

  if (isDryRun(res)) {
    order.orderStatus = "DryRun";
    order.raw = { request: res.request };
    await order.save();
    return { dryRun: true, order, request: res.request };
  }

  const orderId = res?.result?.orderId;
  // NATS may already have advanced the status; only move forward from PendingSubmit
  if (orderId) {
    await OptionsOrder.updateOne({ _id: order._id }, { $set: { orderId: String(orderId) } });
  }
  await OptionsOrder.updateOne({ _id: order._id, orderStatus: "PendingSubmit" }, { $set: { orderStatus: "New" } });

  return { dryRun: false, order: await OptionsOrder.findById(order._id), exchange: res?.result };
};

const findOwnOrder = async (sub, { orderId, orderLinkId }) => {
  if (!orderId && !orderLinkId) throw new AppError("orderId or orderLinkId is required", 400);
  const q = { subAccount: sub._id };
  if (orderLinkId) q.orderLinkId = orderLinkId;
  else q.orderId = String(orderId);
  const order = await OptionsOrder.findOne(q);
  if (!order) throw new AppError("Order not found", 404);
  return order;
};

const exchangeRef = (order) =>
  order.orderId ? { orderId: order.orderId } : { orderLinkId: order.orderLinkId };

/**
 * Modify price and/or qty of an open order.
 */
const amendOrder = async (sub, { orderId, orderLinkId, price, qty, orderIv }) => {
  assertCanTrade(sub);
  const order = await findOwnOrder(sub, { orderId, orderLinkId });
  if (!OptionsOrder.OPEN_STATUSES.includes(order.orderStatus)) {
    throw new AppError(`Order is ${order.orderStatus} and cannot be modified`, 400);
  }
  if (price === undefined && qty === undefined && orderIv === undefined) {
    throw new AppError("Provide price, qty or orderIv to modify", 400);
  }

  const body = { category: config.category, symbol: order.symbol, ...exchangeRef(order) };
  if (price !== undefined) body.price = inrPriceToUsdt(positiveDecimal(price, "price"), order.side).toString();
  if (qty !== undefined) body.qty = positiveDecimal(qty, "qty").toString();
  if (orderIv !== undefined) body.orderIv = String(orderIv);

  const credentials = await getCredentials(sub._id);
  const res = await tradingRequest("POST", PATHS.amend, { body, credentials, context: "Modify options order" });
  if (isDryRun(res)) return { dryRun: true, request: res.request };

  // Optimistic local update; NATS / sync will confirm
  if (body.price) order.price = body.price;
  if (body.qty) order.qty = body.qty;
  await order.save();
  return { dryRun: false, order, exchange: res?.result };
};

/**
 * CoinSwitch says the order isn't open although our DB does: pull its real state (which also
 * corrects the DB) and report that. Returns the original error if the state can't be determined.
 */
const explainMissingOrder = async (sub, order, err) => {
  try {
    const { order: latest } = await getOrder(sub, { orderLinkId: order.orderLinkId, refresh: true });
    if (!OptionsOrder.OPEN_STATUSES.includes(latest.orderStatus)) {
      return new AppError(`Order is already ${latest.orderStatus} and cannot be cancelled`, 400);
    }
  } catch (e) {
    console.error(`[options] refresh after failed cancel of ${order.orderLinkId} failed:`, e.message);
  }
  return err;
};

const cancelOrder = async (sub, { orderId, orderLinkId }) => {
  const order = await findOwnOrder(sub, { orderId, orderLinkId });
  if (!OptionsOrder.OPEN_STATUSES.includes(order.orderStatus)) {
    throw new AppError(`Order is ${order.orderStatus} and cannot be cancelled`, 400);
  }
  const body = { category: config.category, symbol: order.symbol, ...exchangeRef(order) };
  const credentials = await getCredentials(sub._id);
  let res;
  try {
    res = await tradingRequest("POST", PATHS.cancel, { body, credentials, context: "Cancel options order" });
  } catch (err) {
    if (err.upstreamBody?.retCode === ORDER_NOT_FOUND) throw await explainMissingOrder(sub, order, err);
    throw err;
  }
  if (isDryRun(res)) return { dryRun: true, request: res.request };
  return { dryRun: false, order, exchange: res?.result };
};

const cancelAllOrders = async (sub, { symbol, baseCoin } = {}) => {
  const body = { category: config.category };
  if (symbol) body.symbol = String(symbol).toUpperCase();
  if (baseCoin) body.baseCoin = String(baseCoin).toUpperCase();
  const credentials = await getCredentials(sub._id);
  const res = await tradingRequest("POST", PATHS.cancelAll, {
    body,
    credentials,
    context: "Cancel all options orders",
  });
  if (isDryRun(res)) return { dryRun: true, request: res.request };
  return { dryRun: false, exchange: res?.result };
};

/**
 * Orders from the DB. status: "open" | "closed" | a specific orderStatus.
 */
const listOrders = async (sub, { status, symbol, page = 1, limit = 30 }) => {
  const q = { subAccount: sub._id, isDeleted: false };
  if (status === "open") q.orderStatus = { $in: OptionsOrder.OPEN_STATUSES };
  else if (status === "closed") q.orderStatus = { $nin: [...OptionsOrder.OPEN_STATUSES, "PendingSubmit"] };
  else if (status) q.orderStatus = status;
  if (symbol) q.symbol = String(symbol).toUpperCase();

  const lim = Math.min(Number(limit) || 30, 100);
  const pg = Math.max(Number(page) || 1, 1);
  const [items, total] = await Promise.all([
    OptionsOrder.find(q).sort({ createdAt: -1 }).skip((pg - 1) * lim).limit(lim).select("-raw"),
    OptionsOrder.countDocuments(q),
  ]);
  return { items, total, page: pg, totalPages: Math.ceil(total / lim) };
};

/**
 * One order as CoinSwitch has it now (open orders, then history). Returns null if unknown there.
 */
const fetchOrder = async (sub, order) => {
  const credentials = await getCredentials(sub._id);
  const query = { category: config.category, symbol: order.symbol, ...exchangeRef(order) };
  const get = async (path, extra = {}) => {
    const res = await tradingRequest("GET", path, {
      query: { ...query, ...extra },
      credentials,
      context: "Get options order",
    });
    return isDryRun(res) ? null : res?.result?.list?.[0] || null;
  };

  const item = (await get(PATHS.realtime)) || (await get(PATHS.history));
  if (item || !order.createdAt) return item;

  // History covers only the last 7 days by default: for older orders ask for their own week
  const created = order.createdAt.getTime();
  if (Date.now() - created < 6 * DAY_MS) return null;
  const startTime = created - 60 * 1000;
  return get(PATHS.history, { startTime: String(startTime), endTime: String(startTime + 7 * DAY_MS) });
};

/**
 * All open orders on CoinSwitch (raw items, every page).
 */
const fetchOpenOrders = async (sub) => {
  const credentials = await getCredentials(sub._id);
  const items = [];
  let cursor;
  for (let page = 0; page < 10; page += 1) {
    const query = { category: config.category, limit: "50", openOnly: "0" };
    if (cursor) query.cursor = cursor;
    let res;
    try {
      res = await tradingRequest("GET", PATHS.realtime, {
        query,
        credentials,
        context: "Sync open options orders",
      });
    } catch (e) {
      if (page === 0) throw e;
      break; // keep the pages we have; orders not listed are looked up one by one
    }
    if (isDryRun(res)) return { dryRun: true, items: [] };
    const list = res?.result?.list || [];
    items.push(...list);
    const next = res?.result?.nextPageCursor;
    if (!next || next === cursor || list.length < 50) break;
    // CoinSwitch/Bybit returns the cursor URL-encoded; the query builder encodes it again
    cursor = decodeURIComponent(next);
  }
  return { dryRun: false, items };
};

/**
 * Pull the executions of one order into the DB.
 */
const syncOrderTrades = async (sub, order) => {
  const credentials = await getCredentials(sub._id);
  const query = { category: config.category, symbol: order.symbol, ...exchangeRef(order), limit: "100" };
  if (order.exchangeUpdatedTime) {
    // Same 7-day limit as order history: end the window at the order's last update
    const endTime = order.exchangeUpdatedTime.getTime() + 60 * 1000;
    query.startTime = String(endTime - 7 * DAY_MS);
    query.endTime = String(endTime);
  }
  const res = await tradingRequest("GET", PATHS.executions, {
    query,
    credentials,
    context: "Sync options order trades",
  });
  if (isDryRun(res)) return { dryRun: true, synced: 0 };

  let synced = 0;
  for (const t of res?.result?.list || []) {
    if (await upsertTradeFromExchange(sub, t, "SYNC")) synced += 1;
  }
  return { dryRun: false, synced };
};

/**
 * Single order; refresh=true pulls the latest state from CoinSwitch first.
 */
const getOrder = async (sub, { orderId, orderLinkId, refresh = false }) => {
  const order = await findOwnOrder(sub, { orderId, orderLinkId });
  if (!refresh) return { order };

  const credentials = await getCredentials(sub._id);
  const query = { category: config.category, symbol: order.symbol, ...exchangeRef(order) };
  const res = await tradingRequest("GET", PATHS.realtime, { query, credentials, context: "Get options order" });
  if (isDryRun(res)) return { order, dryRun: true, request: res.request };

  const item = res?.result?.list?.[0] || (await fetchOrder(sub, order));
  const updated = item ? await upsertOrderFromExchange(sub, item, "SYNC") : order;
  return { order: updated };
};

/**
 * Pull open orders (and optionally recent history) from CoinSwitch into the DB.
 */
const syncOrders = async (sub, { includeHistory = false, limit = 50 } = {}) => {
  const credentials = await getCredentials(sub._id);
  const base = { category: config.category, limit: String(Math.min(Number(limit) || 50, 50)) };

  const open = await tradingRequest("GET", PATHS.realtime, {
    query: { ...base, openOnly: "0" },
    credentials,
    context: "Sync open options orders",
  });
  if (isDryRun(open)) return { dryRun: true, request: open.request };

  const lists = [open?.result?.list || []];
  if (includeHistory) {
    const hist = await tradingRequest("GET", PATHS.history, {
      query: base,
      credentials,
      context: "Sync options order history",
    });
    lists.push(hist?.result?.list || []);
  }

  let synced = 0;
  for (const item of lists.flat()) {
    if (await upsertOrderFromExchange(sub, item, "SYNC")) synced += 1;
  }
  return { dryRun: false, synced };
};

const syncTrades = async (sub, { symbol, limit = 50 } = {}) => {
  const credentials = await getCredentials(sub._id);
  const query = { category: config.category, limit: String(Math.min(Number(limit) || 50, 100)) };
  if (symbol) query.symbol = String(symbol).toUpperCase();
  const res = await tradingRequest("GET", PATHS.executions, { query, credentials, context: "Sync options trades" });
  if (isDryRun(res)) return { dryRun: true, request: res.request };

  let synced = 0;
  for (const t of res?.result?.list || []) {
    if (await upsertTradeFromExchange(sub, t, "SYNC")) synced += 1;
  }
  return { dryRun: false, synced };
};

const listTrades = async (sub, { symbol, orderId, page = 1, limit = 30 }) => {
  const q = { subAccount: sub._id };
  if (symbol) q.symbol = String(symbol).toUpperCase();
  if (orderId) q.orderId = String(orderId);
  const lim = Math.min(Number(limit) || 30, 100);
  const pg = Math.max(Number(page) || 1, 1);
  const [items, total] = await Promise.all([
    OptionsTrade.find(q).sort({ execTime: -1 }).skip((pg - 1) * lim).limit(lim).select("-raw"),
    OptionsTrade.countDocuments(q),
  ]);
  return { items, total, page: pg, totalPages: Math.ceil(total / lim) };
};

module.exports = {
  placeOrder,
  amendOrder,
  cancelOrder,
  cancelAllOrders,
  listOrders,
  getOrder,
  fetchOrder,
  fetchOpenOrders,
  syncOrderTrades,
  syncOrders,
  syncTrades,
  listTrades,
  upsertOrderFromExchange,
  upsertTradeFromExchange,
};
