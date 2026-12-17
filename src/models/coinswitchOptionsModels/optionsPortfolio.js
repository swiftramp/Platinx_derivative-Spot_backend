const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// Aggregated snapshot of a user's options account (wallet + positions + lifetime flows)
const optionsPortfolioSchema = new Schema(
  {
    subAccount: {
      type: Schema.Types.ObjectId,
      ref: "CoinswitchOptionsSubAccount",
      required: true,
      unique: true,
      index: true,
    },
    user: { type: String, required: true, index: true },

    totalEquity: { ...D("0") },
    walletBalance: { ...D("0") },
    unrealisedPnl: { ...D("0") },
    realisedPnl: { ...D("0") },
    positionsValue: { ...D("0") },

    openPositionsCount: { type: Number, default: 0 },
    openOrdersCount: { type: Number, default: 0 },

    totalDeposited: { ...D("0") }, // USDT, lifetime
    totalWithdrawn: { ...D("0") }, // USDT, lifetime
    netInvested: { ...D("0") },

    usdtInrRate: { ...D("0") },
    totalEquityINR: { ...D("0") },

    // INR copy of the USDT money fields above (USDT x fixed rate), rebuilt by showPlatinx.refreshPortfolio
    showPlatinx: {
      totalEquity: { ...D("0") },
      walletBalance: { ...D("0") },
      unrealisedPnl: { ...D("0") },
      realisedPnl: { ...D("0") },
      positionsValue: { ...D("0") },
      totalDeposited: { ...D("0") },
      totalWithdrawn: { ...D("0") },
      netInvested: { ...D("0") },
      usdtInrRate: { ...D("0") },
    },

    lastSyncedAt: { type: Date },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

module.exports = mongoose.model("CoinswitchOptionsPortfolio", optionsPortfolioSchema);
