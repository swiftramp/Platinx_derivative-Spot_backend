const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// Current options positions of a subaccount (one document per symbol)
const optionsPositionSchema = new Schema(
  {
    subAccount: {
      type: Schema.Types.ObjectId,
      ref: "CoinswitchOptionsSubAccount",
      required: true,
      index: true,
    },
    user: { type: String, required: true, index: true },

    symbol: { type: String, required: true, uppercase: true, trim: true },
    underlying: { type: String, uppercase: true },
    expiry: { type: String },
    strike: { ...D("0") },
    optionType: { type: String, enum: ["CALL", "PUT", null] },

    side: { type: String }, // Buy (long) / Sell (short) / "" when flat
    size: { ...D("0") },
    avgPrice: { ...D("0") },
    markPrice: { ...D("0") },
    positionValue: { ...D("0") },
    unrealisedPnl: { ...D("0") },
    cumRealisedPnl: { ...D("0") },

    // Greeks, when reported
    delta: { type: String },
    gamma: { type: String },
    vega: { type: String },
    theta: { type: String },

    // INR copy of the USDT money fields above (USDT x fixed rate)
    showPlatinx: {
      symbol: { type: String }, // symbol with the strike in INR (display only)
      strike: { ...D("0") },
      avgPrice: { ...D("0") },
      markPrice: { ...D("0") },
      positionValue: { ...D("0") },
      unrealisedPnl: { ...D("0") },
      cumRealisedPnl: { ...D("0") },
      vega: { ...D("0") },
      theta: { ...D("0") },
      usdtInrRate: { ...D("0") },
    },

    status: { type: String, enum: ["OPEN", "CLOSED"], default: "OPEN", index: true },
    lastSyncedAt: { type: Date },
    raw: { type: Schema.Types.Mixed },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

optionsPositionSchema.index({ subAccount: 1, symbol: 1 }, { unique: true });

module.exports = mongoose.model("CoinswitchOptionsPosition", optionsPositionSchema);
