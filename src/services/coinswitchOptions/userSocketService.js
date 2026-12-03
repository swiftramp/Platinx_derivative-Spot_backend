// services/coinswitchOptions/userSocketService.js
// Authenticated websocket that pushes options order/trade/wallet updates to Platinx users.
//
// Runs on its own port (CS_OPTIONS_USER_SOCKET_PORT, default 3536) so it does not interfere with
// the existing websocket server, which accepts every upgrade on the main HTTP port.
//
// Connect:  ws://<host>:3536/?token=<jwt>     (or "Authorization: Bearer <jwt>" header)
// Messages: { channel: "options.order" | "options.trade" | "options.wallet" | "options.position",
//             data: {...}, ts }

const WebSocket = require("ws");
const url = require("url");
const verifyAccessToken = require("../../middleware/verifyAccessToken");
const config = require("./config");

let wss = null;
let heartbeat = null;
const socketsByUser = new Map(); // user -> Set<ws>

// Reuse the HTTP middleware so websocket auth matches REST auth exactly
const authenticate = (req) =>
  new Promise((resolve) => {
    const { query } = url.parse(req.url, true);
    const fakeReq = {
      cookies: {},
      headers: { authorization: query.token ? `Bearer ${query.token}` : req.headers.authorization },
    };
    verifyAccessToken(fakeReq, {}, (err) => resolve(err ? null : fakeReq.userId));
  });

const addSocket = (user, ws) => {
  if (!socketsByUser.has(user)) socketsByUser.set(user, new Set());
  socketsByUser.get(user).add(ws);
};

const removeSocket = (user, ws) => {
  const set = socketsByUser.get(user);
  if (!set) return;
  set.delete(ws);
  if (!set.size) socketsByUser.delete(user);
};

const start = () => {
  if (wss) return wss;
  wss = new WebSocket.Server({ port: config.userSocketPort });

  wss.on("connection", async (ws, req) => {
    const user = await authenticate(req);
    if (!user) {
      ws.close(4401, "Unauthorized");
      return;
    }
    ws.isAlive = true;
    addSocket(user, ws);
    ws.send(JSON.stringify({ channel: "options.connected", data: { user }, ts: Date.now() }));

    ws.on("pong", () => (ws.isAlive = true));
    ws.on("message", (raw) => {
      // only application-level ping is supported; the stream is push-only
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.action === "ping") ws.send(JSON.stringify({ channel: "pong", ts: Date.now() }));
      } catch (e) {
        /* ignore malformed */
      }
    });
    ws.on("close", () => removeSocket(user, ws));
    ws.on("error", () => removeSocket(user, ws));
  });

  heartbeat = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!ws.isAlive) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  console.log(`📡 Options user socket listening on port ${config.userSocketPort}`);
  return wss;
};

const pushToUser = (user, channel, data) => {
  const set = socketsByUser.get(String(user));
  if (!set?.size) return 0;
  const payload = JSON.stringify({ channel, data, ts: Date.now() });
  let sent = 0;
  set.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
      sent += 1;
    }
  });
  return sent;
};

const stop = () =>
  new Promise((resolve) => {
    if (heartbeat) clearInterval(heartbeat);
    if (!wss) return resolve();
    wss.close(() => resolve());
    wss = null;
  });

const connectedUsers = () => socketsByUser.size;

module.exports = { start, stop, pushToUser, connectedUsers };
