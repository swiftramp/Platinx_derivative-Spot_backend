const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

const OPEN_STATUSES = ["Created", "New", "PartiallyFilled", "Untriggered"];
const statusEnum = [
  "PendingSubmit", // stored locally, not yet acknowledged by CoinSwitch
  "Created",
  "New",
  "PartiallyFilled",
  "Untriggered",
  "Filled",
  "Cancelled",
  "PartiallyFilledCanceled",
  "Rejected",
  "Deactivated",
  "Triggered",
  "Failed", // our side: request to CoinSwitch failed
  "DryRun",
];

const optionsOrderSchema = new Schema(
  {
    subAccount: {
      type: Schema.Types.ObjectId,
      ref: "CoinswitchOptionsSubAccount",
      required: true,
      index: true,
    },
    user: { type: String, required: true, index: true },

    orderId: { type: String, unique: true, sparse: true, index: true }, // CoinSwitch order id
    orderLinkId: { type: String, required: true, unique: true, index: true }, // our client order id

    // Option contract, e.g. BTC-27DEC26-100000-C
    symbol: { type: String, required: true, uppercase: true, trim: true, index: true },
    underlying: { type: String, uppercase: true },
    expiry: { type: String }, // as in symbol, e.g. 27DEC26
    strike: { ...D("0") },
    optionType: { type: String, enum: ["CALL", "PUT", null] },

    side: { type: String, enum: ["Buy", "Sell"], required: true },
    orderType: { type: String, enum: ["Limit", "Market"], required: true },
    timeInForce: { type: String },
    reduceOnly: { type: Boolean, default: false },

    price: { ...D("0") },
    qty: { ...D("0"), required: true },
    cumExecQty: { ...D("0") },
    cumExecValue: { ...D("0") },
    cumExecFee: { ...D("0") },
    avgPrice: { ...D("0") },

    // INR copy of the USDT money fields above (USDT x fixed rate)
    showPlatinx: {
      symbol: { type: String }, // symbol with the strike in INR (display only)
      strike: { ...D("0") },
      price: { ...D("0") },
      avgPrice: { ...D("0") },
      cumExecValue: { ...D("0") },
      cumExecFee: { ...D("0") },
      usdtInrRate: { ...D("0") },
    },

    orderStatus: { type: String, enum: statusEnum, default: "PendingSubmit", index: true },
    rejectReason: { type: String },
    cancelType: { type: String },

    exchangeCreatedTime: { type: Date },
    exchangeUpdatedTime: { type: Date },

    // REST sync bookkeeping (orderReconciler)
    lastRestCheckAt: { type: Date },
    lastFillCheckAt: { type: Date },
    fillSyncPendingSince: { type: Date }, // fill learned over REST, its trades still have to be fetched

    source: { type: String, enum: ["API", "NATS", "SYNC"], default: "API" },
    raw: { type: Schema.Types.Mixed },
    isDeleted: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { getters: true, virtuals: true },
    toObject: { getters: true, virtuals: true },
  }
);

optionsOrderSchema.virtual("isOpen").get(function () {
  return OPEN_STATUSES.includes(this.orderStatus);
});

optionsOrderSchema.index({ subAccount: 1, orderStatus: 1, createdAt: -1 });
optionsOrderSchema.index({ subAccount: 1, symbol: 1, createdAt: -1 });

const OptionsOrder = mongoose.model("CoinswitchOptionsOrder", optionsOrderSchema);
OptionsOrder.OPEN_STATUSES = OPEN_STATUSES;
module.exports = OptionsOrder;
