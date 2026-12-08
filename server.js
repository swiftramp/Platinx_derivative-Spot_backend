process.on("uncaughtException", (err) => {
  console.log(err, "dsljfsdlfj");
  console.log("❌ UNCAUGHT EXCEPTION:", err.name, err.message);
  process.exit(1);
});

const ApiTradingClient = require("./apiTradingClient");

const mongoose = require("mongoose");
const dotenv = require("dotenv");
// Load env before requiring services that read credentials during startup.
dotenv.config({ path: "config.env" });

const http = require("http");
const app = require("./src/app");
const { initializeWebSocket } = require("./src/services/webSocketService");
const { connectPi42Socket, disconnectPi42Socket } = require("./src/services/pi42Socket");
const coinswitchOptions = require("./src/services/coinswitchOptions");

const instanceName = process.env.INSTANCE_NAME || process.env.NODE_ENV || "unknown";
const enableCoinswitchOrderSocket =
  process.env.ENABLE_COINSWITCH_ORDER_SOCKET === "true";
let connectCoinswitchOrderSocket = null;

if (enableCoinswitchOrderSocket) {
  ({ connectCoinswitchOrderSocket } = require("./src/services/coinswitchSocketService"));
  console.log(`CoinSwitch order socket enabled on instance: ${instanceName}`);
} else {
  console.log(`CoinSwitch order socket disabled on instance: ${instanceName}`);
}

const apiKey = process.env.API_KEY;
const secretKey = process.env.API_SECRET;

// MongoDB Connection
mongoose
  .connect(process.env.DB_URL)
  .then(() => console.log("✅ MongoDB connected successfully"))
  .catch((err) => {
    console.log("❌ MongoDB connection error:", err);
    process.exit(1);
  });

const Port = process.env.PORT || 9000;

const server = http.createServer(app);

// Initialize WebSocket server
initializeWebSocket(server);
connectPi42Socket(); // Connect Pi42 Socket

// Start server
server.listen(Port, () => {
  if (connectCoinswitchOrderSocket) {
    connectCoinswitchOrderSocket();
  }
  console.log(`🚀 Server running on port: ${Port}`);
  console.log(`📡 WebSocket available at ws://localhost:${Port}`);

  // CoinSwitch options: NATS order/trade stream + user websocket (both off unless enabled in env)
  mongoose.connection
    .asPromise()
    .then(() => coinswitchOptions.startRealtime())
    .catch((err) => console.error("❌ CoinSwitch options realtime failed to start:", err.message));
});


process.on("unhandledRejection", (err) => {
  console.log("❌ UNHANDLED REJECTION:", err.name, err.message);
  server.close(() => {
    process.exit(1);
  });
});

// Graceful shutdown
process.on("SIGINT", () => {
  console.log("\n⏹️  Shutting down gracefully...");
  coinswitchOptions.stopRealtime().catch(() => {});
  disconnectPi42Socket();

  server.close(() => {
    console.log("✅ Server closed");
    mongoose.connection.close(() => {
      console.log("✅ MongoDB connection closed");
      process.exit(0);
    });
  });
});

const client = new ApiTradingClient(secretKey, apiKey);
