const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// Latest known balance of a user's options subaccount (synced from CoinSwitch balance API / NATS).
const optionsWalletSchema = new Schema(
  {
    subAccount: {
      type: Schema.Types.ObjectId,
      ref: "CoinswitchOptionsSubAccount",
      required: true,
      index: true,
    },
    user: { type: String, required: true, index: true },
    asset: { type: String, default: "USDT", uppercase: true, trim: true },

    walletBalance: { ...D("0") },
    equity: { ...D("0") },
    availableBalance: { ...D("0") }, // available to trade / withdraw, when reported
    unrealisedPnl: { ...D("0") },

    walletBalanceINR: { ...D("0") },
    equityINR: { ...D("0") },
    usdtInrRate: { ...D("0") },

    accountType: { type: String }, // e.g. UNIFIED
    lastSyncedAt: { type: Date },
    raw: { type: Schema.Types.Mixed }, // balance_detail as returned by CoinSwitch
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

optionsWalletSchema.index({ subAccount: 1, asset: 1 }, { unique: true });

module.exports = mongoose.model("CoinswitchOptionsWallet", optionsWalletSchema);
