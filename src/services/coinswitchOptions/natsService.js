// services/coinswitchOptions/natsService.js
// CoinSwitch private NATS stream. Each connection streams exactly ONE subaccount and must be
// authenticated with that subaccount's key, so we keep one connection per active subaccount.
//
// Token is rebuilt on every (re)connect via tokenAuthenticator (30s epoch window).
// Subjects (no wildcards allowed):
//   b2b.<subaccount_id>.options.order_updates
//   b2b.<subaccount_id>.options.trade_updates
//   b2b.<subaccount_id>.futures.wallet_updates   (unified wallet balance changes)

const { wsconnect, tokenAuthenticator } = require("@nats-io/nats-core");
const config = require("./config");
const { buildNatsToken } = require("./auth");
const { bus, EVENTS } = require("./events");
const subAccountService = require("./subAccountService");
const orderService = require("./orderService");
const eventProcessor = require("./eventProcessor");

const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000;
const RECONNECT_SYNC_JITTER_MS = 5000;

// subAccount _id (string) -> { sub, nc, attempts, retryTimer, syncTimer }
// An entry stays here while we WANT the stream; nc is null while connecting or waiting to retry.
const connections = new Map();

const isCurrent = (key, entry) => connections.get(key) === entry;

const subjectsFor = (id) => [
  `b2b.${id}.options.order_updates`,
  `b2b.${id}.options.trade_updates`,
  `b2b.${id}.futures.wallet_updates`,
];

// NATS does not replay events missed while we were offline, so pull them over REST.
const syncMissedOrders = async (key, entry) => {
  if (!isCurrent(key, entry)) return;
  try {
    await orderService.syncOrders(entry.sub, { includeHistory: true });
  } catch (e) {
    console.error(`[options-nats] subaccount ${entry.sub.subaccountId} order sync failed:`, e.message);
  }
};

// All streams tend to reconnect together: spread the syncs, and collapse repeated reconnects into one.
const scheduleSync = (key, entry) => {
  clearTimeout(entry.syncTimer);
  entry.syncTimer = setTimeout(() => syncMissedOrders(key, entry), Math.random() * RECONNECT_SYNC_JITTER_MS);
};

const scheduleRetry = (key, entry) => {
  const delay = Math.min(RETRY_MIN_MS * 2 ** entry.attempts, RETRY_MAX_MS);
  entry.attempts += 1;
  clearTimeout(entry.retryTimer);
  entry.retryTimer = setTimeout(() => openStream(key, entry), delay);
  console.log(`[options-nats] subaccount ${entry.sub.subaccountId}: retrying in ${delay / 1000}s`);
};

// Never rejects: a failed attempt is logged and retried until disconnectSubAccount is called.
const openStream = async (key, entry) => {
  const { sub } = entry;
  let nc;
  try {
    const { apiKey, apiSecret } = await subAccountService.getCredentials(sub._id);
    nc = await wsconnect({
      servers: config.natsWsUrl,
      name: `platinx-options-${sub.subaccountId}`,
      authenticator: tokenAuthenticator(() => buildNatsToken(apiKey, apiSecret)),
      reconnect: true,
      maxReconnectAttempts: -1,
      reconnectTimeWait: 2000,
    });
  } catch (e) {
    if (!isCurrent(key, entry)) return;
    console.error(`[options-nats] subaccount ${sub.subaccountId} connect failed:`, e.message);
    scheduleRetry(key, entry);
    return;
  }

  // Disconnected (or replaced, e.g. new keys) while we were connecting
  if (!isCurrent(key, entry)) {
    await nc.close().catch(() => {});
    return;
  }
  entry.nc = nc;
  entry.attempts = 0;

  nc.closed().then((err) => {
    console.log(`[options-nats] subaccount ${sub.subaccountId} closed${err ? `: ${err.message}` : ""}`);
    // Still wanted: the client gave up by itself (e.g. repeated auth errors)
    if (isCurrent(key, entry)) {
      entry.nc = null;
      scheduleRetry(key, entry);
    }
  });

  for (const subject of subjectsFor(sub.subaccountId)) {
    nc.subscribe(subject, {
      callback: (err, msg) => {
        if (err) {
          console.error(`[options-nats] ${subject} error:`, err.message);
          return;
        }
        let event;
        try {
          event = msg.json();
        } catch (e) {
          console.error(`[options-nats] bad JSON on ${subject}`);
          return;
        }
        eventProcessor.handle(sub, event);
      },
    });
  }

  (async () => {
    for await (const s of nc.status()) {
      if (["disconnect", "reconnect", "error"].includes(s.type)) {
        console.log(`[options-nats] subaccount ${sub.subaccountId}: ${s.type}`);
      }
      if (s.type === "reconnect") scheduleSync(key, entry);
    }
  })().catch(() => {});

  console.log(`[options-nats] streaming subaccount ${sub.subaccountId} (user ${sub.user})`);

  // Subscriptions must be active before the sync, or an update in between would be lost
  nc.flush()
    .catch(() => {})
    .then(() => syncMissedOrders(key, entry));
};

const connectSubAccount = async (sub) => {
  const key = String(sub._id);
  if (connections.has(key)) return;
  if (!config.natsWsUrl) throw new Error("CS_OPTIONS_NATS_WS_URL is not configured");

  const entry = { sub, nc: null, attempts: 0, retryTimer: null, syncTimer: null };
  connections.set(key, entry);
  await openStream(key, entry);
};

const disconnectSubAccount = async (subAccountId) => {
  const key = String(subAccountId);
  const entry = connections.get(key);
  if (!entry) return;
  connections.delete(key);
  clearTimeout(entry.retryTimer);
  clearTimeout(entry.syncTimer);
  if (entry.nc) await entry.nc.drain().catch(() => entry.nc.close());
};

let started = false;

const start = async () => {
  if (started || !config.natsEnabled) {
    if (!config.natsEnabled) console.log("[options-nats] disabled (CS_OPTIONS_NATS_ENABLED != true)");
    return;
  }
  started = true;

  bus.on(EVENTS.SUBACCOUNT_READY, (sub) => {
    disconnectSubAccount(sub._id)
      .then(() => connectSubAccount(sub))
      .catch((e) => console.error("[options-nats] connect failed:", e.message));
  });
  bus.on(EVENTS.SUBACCOUNT_DISABLED, (sub) => disconnectSubAccount(sub._id));

  const subs = await subAccountService.listActiveForStreaming();
  console.log(`[options-nats] connecting ${subs.length} subaccount stream(s)`);
  for (const sub of subs) {
    try {
      await connectSubAccount(sub);
    } catch (e) {
      console.error(`[options-nats] subaccount ${sub.subaccountId} connect failed:`, e.message);
    }
    await new Promise((r) => setTimeout(r, 100)); // avoid a connection burst on boot
  }
};

const stop = async () => {
  await Promise.all([...connections.keys()].map(disconnectSubAccount));
};

const status = () =>
  [...connections.values()].map((c) => ({
    subaccountId: c.sub.subaccountId,
    user: c.sub.user,
    closed: !c.nc || c.nc.isClosed(), // true while connecting or waiting to retry
  }));

module.exports = { start, stop, status, connectSubAccount, disconnectSubAccount };
