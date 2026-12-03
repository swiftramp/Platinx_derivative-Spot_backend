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
const eventProcessor = require("./eventProcessor");

const connections = new Map(); // subAccount _id (string) -> { nc, subaccountId, user }

const subjectsFor = (id) => [
  `b2b.${id}.options.order_updates`,
  `b2b.${id}.options.trade_updates`,
  `b2b.${id}.futures.wallet_updates`,
];

const connectSubAccount = async (sub) => {
  const key = String(sub._id);
  if (connections.has(key)) return connections.get(key);
  if (!config.natsWsUrl) throw new Error("CS_OPTIONS_NATS_WS_URL is not configured");

  const { apiKey, apiSecret } = await subAccountService.getCredentials(sub._id);

  const nc = await wsconnect({
    servers: config.natsWsUrl,
    name: `platinx-options-${sub.subaccountId}`,
    authenticator: tokenAuthenticator(() => buildNatsToken(apiKey, apiSecret)),
    reconnect: true,
    maxReconnectAttempts: -1,
    reconnectTimeWait: 2000,
  });

  const entry = { nc, subaccountId: sub.subaccountId, user: sub.user };
  connections.set(key, entry);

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
    }
  })().catch(() => {});

  nc.closed().then((err) => {
    connections.delete(key);
    console.log(`[options-nats] subaccount ${sub.subaccountId} closed${err ? `: ${err.message}` : ""}`);
  });

  console.log(`[options-nats] streaming subaccount ${sub.subaccountId} (user ${sub.user})`);
  return entry;
};

const disconnectSubAccount = async (subAccountId) => {
  const key = String(subAccountId);
  const entry = connections.get(key);
  if (!entry) return;
  connections.delete(key);
  await entry.nc.drain().catch(() => entry.nc.close());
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
    subaccountId: c.subaccountId,
    user: c.user,
    closed: c.nc.isClosed(),
  }));

module.exports = { start, stop, status, connectSubAccount, disconnectSubAccount };
