// services/coinswitchOptions/orderReconciler.js
// REST fallback for the NATS stream: regularly compares the orders that are open in our DB with
// CoinSwitch, so fills/cancels are picked up even when NATS is down, silent or missed an event.
// Only subaccounts with something to check are polled.

const { OptionsOrder, OptionsSubAccount } = require("../../models/coinswitchOptionsModels");
const config = require("./config");
const orderService = require("./orderService");
const positionService = require("./positionService");
const userSocket = require("./userSocketService");
const { present } = require("./currency");

const BATCH = 50; // single-order lookups per subaccount per run; the rest follow in the next runs
const NEW_ORDER_GRACE_MS = 10 * 1000; // CoinSwitch may not list an order right after it is placed
const RECHECK_MS = 10 * 60 * 1000; // wait before looking up an order again that gave no answer
const FILL_GIVE_UP_MS = 24 * 60 * 60 * 1000; // stop looking for executions CoinSwitch doesn't return

const pause = () => new Promise((r) => setTimeout(r, 100)); // stay gentle on the CoinSwitch rate limit

const openFilter = () => ({ isDeleted: false, orderStatus: { $in: OptionsOrder.OPEN_STATUSES } });
const fillFilter = () => ({ isDeleted: false, fillSyncPendingSince: { $type: "date" } });

const stateOf = (o) => `${o.orderStatus}|${o.cumExecQty}`;

const reconcileOrders = async (sub) => {
  const before = new Map(
    (await OptionsOrder.find({ subAccount: sub._id, ...openFilter() })).map((o) => [String(o._id), stateOf(o)])
  );
  let updated = 0;
  const apply = async (item) => {
    const order = await orderService.upsertOrderFromExchange(sub, item, "SYNC");
    if (!order || before.get(String(order._id)) === stateOf(order)) return;
    if (!before.has(String(order._id)) && !OptionsOrder.OPEN_STATUSES.includes(order.orderStatus)) return;
    updated += 1;
    userSocket.pushToUser(sub.user, "options.order", present.order(order));
  };

  // 1) everything CoinSwitch still has open
  const open = await orderService.fetchOpenOrders(sub);
  if (open.dryRun) return 0;
  for (const item of open.items) await apply(item);

  // 2) open in our DB but not on CoinSwitch: filled, cancelled, ... -> look up each one
  const missing = await OptionsOrder.find({
    subAccount: sub._id,
    ...openFilter(),
    orderId: { $nin: open.items.map((o) => String(o.orderId)) },
    createdAt: { $lt: new Date(Date.now() - NEW_ORDER_GRACE_MS) },
    $or: [{ lastRestCheckAt: null }, { lastRestCheckAt: { $lt: new Date(Date.now() - RECHECK_MS) } }],
  })
    .sort({ lastRestCheckAt: 1, createdAt: -1 })
    .limit(BATCH);

  for (const order of missing) {
    try {
      const item = await orderService.fetchOrder(sub, order);
      if (item) await apply(item);
      else console.warn(`[options-sync] order ${order.orderId || order.orderLinkId} not found on CoinSwitch`);
    } catch (e) {
      console.error(`[options-sync] order ${order.orderId || order.orderLinkId} lookup failed:`, e.message);
    }
    await OptionsOrder.updateOne({ _id: order._id }, { $set: { lastRestCheckAt: new Date() } });
    await pause();
  }
  return updated;
};

// Orders whose fill we learned over REST: NATS never delivered the trades, so fetch them too.
const reconcileFills = async (sub) => {
  const orders = await OptionsOrder.find({ subAccount: sub._id, ...fillFilter() })
    .sort({ lastFillCheckAt: 1 })
    .limit(BATCH);
  if (!orders.length) return;

  await positionService.syncPositions(sub);
  userSocket.pushToUser(
    sub.user,
    "options.position",
    present.list(present.position, await positionService.listPositions(sub))
  );

  for (const order of orders) {
    const since = order.fillSyncPendingSince;
    let done = false;
    try {
      const { synced } = await orderService.syncOrderTrades(sub, order);
      done = synced > 0;
    } catch (e) {
      console.error(`[options-sync] trades of order ${order.orderId} failed:`, e.message);
    }
    if (!done && Date.now() - since.getTime() > FILL_GIVE_UP_MS) {
      console.warn(`[options-sync] no trades returned for filled order ${order.orderId}, giving up`);
      done = true;
    }
    await OptionsOrder.updateOne({ _id: order._id }, { $set: { lastFillCheckAt: new Date() } });
    // Matching on `since` keeps the flag if another fill arrived meanwhile
    if (done) {
      await OptionsOrder.updateOne(
        { _id: order._id, fillSyncPendingSince: since },
        { $unset: { fillSyncPendingSince: 1 } }
      );
    }
    await pause();
  }
};

const running = new Map(); // subAccount _id -> promise (poller and NATS reconnect may overlap)

/** Bring one subaccount's orders, trades and positions up to date over REST. */
const reconcileSubAccount = (sub) => {
  const key = String(sub._id);
  if (!running.has(key)) {
    const job = (async () => {
      const updated = await reconcileOrders(sub);
      if (updated) {
        console.log(`[options-sync] subaccount ${sub.subaccountId}: ${updated} order(s) updated over REST`);
        await positionService.recomputePortfolio(sub);
      }
      await reconcileFills(sub);
      return { updated };
    })().finally(() => running.delete(key));
    running.set(key, job);
  }
  return running.get(key);
};

const runOnce = async () => {
  const [withOpen, withFills] = await Promise.all([
    OptionsOrder.distinct("subAccount", openFilter()),
    OptionsOrder.distinct("subAccount", fillFilter()),
  ]);
  const subs = await OptionsSubAccount.find({
    _id: { $in: [...withOpen, ...withFills] },
    isDeleted: false,
    status: { $in: ["ACTIVE", "DISABLED"] },
  }).lean();

  for (const sub of subs) {
    try {
      await reconcileSubAccount(sub);
    } catch (e) {
      console.error(`[options-sync] subaccount ${sub.subaccountId} failed:`, e.message);
    }
    await pause();
  }
};

let timer = null;
let active = false;

// The next run is scheduled after the previous one ends, so runs never overlap
const loop = async () => {
  try {
    await runOnce();
  } catch (e) {
    console.error("[options-sync] run failed:", e.message);
  }
  if (active) timer = setTimeout(loop, config.orderPollMs);
};

const start = () => {
  if (active || config.dryRun || !config.orderPollMs) return;
  active = true;
  console.log(`[options-sync] REST order sync every ${config.orderPollMs / 1000}s`);
  loop();
};

const stop = () => {
  active = false;
  clearTimeout(timer);
};

module.exports = { start, stop, runOnce, reconcileSubAccount };
