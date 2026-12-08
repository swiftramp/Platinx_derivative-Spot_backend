// services/pi42Socket/index.js
// Connection to the Pi42 authenticated stream.

const io = require("socket.io-client");
const config = require("./config");
const { createListenKey, updateListenKey } = require("./listenKeyService");
const { registerEventHandlers } = require("./eventHandlers");

let socket = null;
let renewTimer = null;
let reconnectTimer = null;
let running = false;

const closeSocket = () => {
  clearInterval(renewTimer);
  clearTimeout(reconnectTimer);
  renewTimer = null;
  reconnectTimer = null;
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
};

// Full reconnect, with a new listen key in listenKey mode. Plain network drops do not
// come through here: socket.io retries those by itself.
const scheduleReconnect = () => {
  if (!running) return;
  closeSocket();
  reconnectTimer = setTimeout(openSocket, config.reconnectDelayMs);
};

const startListenKeyRenewal = () => {
  renewTimer = setInterval(async () => {
    const renewing = socket;
    try {
      await updateListenKey();
    } catch (err) {
      console.error("❌ PI42 listen key renewal failed:", err.message);
      if (socket === renewing) scheduleReconnect();
    }
  }, config.listenKeyRenewMs);
};

const openSocket = async () => {
  const useListenKey = config.authMode === "listenKey";

  try {
    let url = config.streamUrl;
    // Polling fails behind Pi42's load balancer ("Session ID unknown")
    const options = { transports: ["websocket"], forceNew: true };

    if (useListenKey) {
      url += `/${await createListenKey()}`;
      if (!running) return; // stopped while waiting for the key
    } else {
      options.extraHeaders = { cookie: config.cookie };
    }

    socket = io(url, options);
  } catch (err) {
    console.error("❌ PI42 Socket Init Error:", err.message);
    scheduleReconnect();
    return;
  }

  const current = socket;

  current.on("connect", () => {
    console.log("✅ PI42 Socket Connected:", current.id);
  });

  current.on("connect_error", (err) => {
    console.error(
      "🚨 PI42 Future's Socket Connection Error:",
      err.message,
      err.description?.message ?? ""
    );
    if (current.active) return; // network error, socket.io is retrying

    // Pi42 refused the login. A new listen key can fix that, the same cookie cannot.
    if (useListenKey) scheduleReconnect();
    else console.error("🚨 PI42 rejected SOCKET_COOKIE. Update it and restart the server.");
  });

  current.on("disconnect", (reason) => {
    console.log("❌ PI42 Future's Socket Disconnected:", reason);
    if (!current.active) scheduleReconnect(); // closed by Pi42, socket.io does not retry
  });

  current.on("sessionExpired", () => {
    console.warn("⚠️ PI42 session expired, reconnecting");
    scheduleReconnect();
  });

  registerEventHandlers(current);
  if (useListenKey) startListenKeyRenewal();
};

const connectPi42Socket = () => {
  if (running) {
    console.log("⚠️ PI42 socket already started");
    return;
  }

  const { authMode } = config;
  if (!["cookie", "listenKey"].includes(authMode)) {
    console.error(`❌ PI42 socket not started: unknown PI42_SOCKET_AUTH "${authMode}"`);
    return;
  }
  const missing =
    authMode === "cookie" ? !config.cookie : !config.apiKey || !config.apiSecret;
  if (missing) {
    const needed = authMode === "cookie" ? "SOCKET_COOKIE" : "PI42_API_KEY and PI42_API_SECRET";
    console.error(`❌ PI42 socket not started: ${needed} not set`);
    return;
  }

  running = true;
  console.log(`🔌 Connecting to PI42 FAWSS (${authMode}): ${config.streamUrl}`);
  openSocket();
};

const disconnectPi42Socket = () => {
  running = false;
  closeSocket();
  console.log("🛑 PI42 socket stopped");
};

module.exports = { connectPi42Socket, disconnectPi42Socket };
