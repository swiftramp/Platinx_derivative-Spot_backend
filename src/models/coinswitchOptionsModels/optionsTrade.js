const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// Executions (fills) of options orders
const optionsTradeSchema = new Schema(
  {
    subAccount: {
      type: Schema.Types.ObjectId,
      ref: "CoinswitchOptionsSubAccount",
      required: true,
      index: true,
    },
    user: { type: String, required: true, index: true },

    execId: { type: String, required: true, unique: true, index: true },
    orderId: { type: String, index: true },
    orderLinkId: { type: String, index: true },

    symbol: { type: String, required: true, uppercase: true, trim: true, index: true },
    side: { type: String, enum: ["Buy", "Sell"] },

    execPrice: { ...D("0") },
    execQty: { ...D("0") },
    execValue: { ...D("0") },
    execFee: { ...D("0") },
    feeRate: { ...D("0") },
    isMaker: { type: Boolean },
    execType: { type: String },
    markPrice: { ...D("0") },
    indexPrice: { ...D("0") },
    markIv: { type: String },

    // INR copy of the USDT money fields above (USDT x fixed rate)
    showPlatinx: {
      symbol: { type: String }, // symbol with the strike in INR (display only)
      strike: { ...D("0") },
      execPrice: { ...D("0") },
      execValue: { ...D("0") },
      execFee: { ...D("0") },
      markPrice: { ...D("0") },
      indexPrice: { ...D("0") },
      usdtInrRate: { ...D("0") },
    },

    execTime: { type: Date, index: true },
    source: { type: String, enum: ["NATS", "SYNC"], default: "SYNC" },
    raw: { type: Schema.Types.Mixed },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

optionsTradeSchema.index({ subAccount: 1, execTime: -1 });

module.exports = mongoose.model("CoinswitchOptionsTrade", optionsTradeSchema);
