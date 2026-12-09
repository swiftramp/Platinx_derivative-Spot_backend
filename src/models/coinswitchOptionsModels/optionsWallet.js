const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// Latest known balance of a user's options subaccount (synced from CoinSwitch balance API / NATS).
// USDT values are what CoinSwitch reports; INR values are always USDT x conversionRate (104),
// never CoinSwitch's own INR figures.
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

    walletBalanceUsdt: { ...D("0") },
    availableBalanceUsdt: { ...D("0") }, // available to trade / withdraw
    equityUsdt: { ...D("0") },
    unrealisedPnlUsdt: { ...D("0") },

    walletBalanceInr: { ...D("0") },
    availableBalanceInr: { ...D("0") },
    equityInr: { ...D("0") },
    unrealisedPnlInr: { ...D("0") },

    conversionRate: { ...D("0") }, // INR per 1 USDT used for the INR values above
    coinswitchRate: { ...D("0") }, // CoinSwitch's market USDT/INR rate, for reference only

    // Balance as of the latest OptionsWalletLedger entry; keeps the ledger chain atomic
    ledgerBalanceUsdt: { ...D("0") },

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
