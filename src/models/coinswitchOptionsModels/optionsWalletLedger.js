const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// One row per change of a user's options wallet balance, in USDT and in INR (USDT x conversionRate).
const eventEnum = ["FUND_IN", "FUND_OUT", "ROLLBACK", "BALANCE_SYNC"];
const sourceEnum = ["FUND_SERVICE", "COINSWITCH_SYNC"];

const optionsWalletLedgerSchema = new Schema(
  {
    subAccount: {
      type: Schema.Types.ObjectId,
      ref: "CoinswitchOptionsSubAccount",
      required: true,
      index: true,
    },
    user: { type: String, required: true, index: true },

    event: { type: String, enum: eventEnum, required: true, index: true },
    source: { type: String, enum: sourceEnum, required: true },
    referenceId: { type: String, index: true }, // OptionsTransaction _id for fund events

    changeUsdt: { ...D("0") },
    changeInr: { ...D("0") },
    balanceBeforeUsdt: { ...D("0") },
    balanceAfterUsdt: { ...D("0") },
    balanceBeforeInr: { ...D("0") },
    balanceAfterInr: { ...D("0") },
    conversionRate: { ...D("0") },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

optionsWalletLedgerSchema.index({ subAccount: 1, createdAt: -1 });

module.exports = mongoose.model("CoinswitchOptionsWalletLedger", optionsWalletLedgerSchema);
