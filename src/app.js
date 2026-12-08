const express = require("express");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const morgan = require("morgan");

const { appRoutes } = require("./routes/appRoutes");
const AppError = require("./utils/AppError");
const globalErrorHandler = require("./controllers/errorController");

const app = express();

app.use(cookieParser());

// ====================== BODY PARSER ======================
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

// ====================== CORS ======================
const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:5173",
  "http://160.187.87.138:860",
  "http://127.0.0.1:3000",
  "https://platinx.exchange",
  "https://trade.platinx.exchange",
  "https://trade-platinx-sandbox.pages.dev",
  "https://bh7g8cjh-5173.inc1.devtunnels.ms"
];

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests without Origin (Postman, curl, mobile apps)
    if (!origin) {
      return callback(null, true);
    }

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    console.log("❌ Blocked by CORS:", origin);
    return callback(new Error("Not allowed by CORS"));
  },

  credentials: true,

  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],

  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "Accept",
  ],

  exposedHeaders: ["Content-Length", "X-Request-ID"],
};

app.use(cors(corsOptions));

// ====================== LOGGER ======================
app.use(morgan("dev"));

// ====================== COOKIE PARSER ======================
// app.use(cookieParser());

// ====================== ROUTES ======================
appRoutes(app);

// ====================== 404 ======================
app.use((req, res, next) => {
  next(new AppError(`The route ${req.originalUrl} not found on this server`, 404));
});

// ====================== GLOBAL ERROR HANDLER ======================
app.use(globalErrorHandler);

module.exports = app;
