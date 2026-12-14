const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// Fund movements between the Platinx main wallet (INR) and the user's options subaccount (USDT).
// The user deals in INR; CoinSwitch moves USDT. Both are kept, with the rate used between them.
const typeEnum = ["DEPOSIT", "WITHDRAWAL"];
const statusEnum = [
  "INITIATED",
  // fund in:  main wallet debit -> main book IN master -> master TRANSFER_IN subaccount
  "MAIN_WALLET_DEBITED", // INR taken from Platinx wallet
  "MASTER_FUNDED", // USDT moved main book -> master
  // fund out: subaccount TRANSFER_OUT master -> master OUT main book -> main wallet credit
  "MASTER_RECEIVED", // USDT moved subaccount -> master
  "EXCHANGE_TRANSFERRED", // USDT moved master -> main book, Platinx credit pending
  "SUCCESS",
  "FAILED",
  "REFUNDED", // fund in failed on CoinSwitch, INR returned to main wallet
  "NEEDS_RECONCILIATION", // a compensating step also failed: manual action required
];

const optionsTransactionSchema = new Schema(
  {
    subAccount: {
      type: Schema.Types.ObjectId,
      ref: "CoinswitchOptionsSubAccount",
      required: true,
      index: true,
    },
    user: { type: String, required: true, index: true },
    subaccountId: { type: String, index: true },

    type: { type: String, enum: typeEnum, required: true, index: true },
    status: { type: String, enum: statusEnum, default: "INITIATED", index: true },

    requestedInr: { ...D("0") }, // INR the user entered (2 decimals)
    amountInr: { ...D("0"), required: true }, // debited from / credited to the Platinx main wallet = amountUsdt x rate
    amountUsdt: { ...D("0"), required: true }, // moved on CoinSwitch, 2 decimals
    conversionRate: { ...D("0"), required: true }, // INR per 1 USDT (CS_OPTIONS_CONVERSION_RATE)

    clientTxnId: { type: String, unique: true, index: true }, // our idempotency key
    coinswitchReference: {
      mainBookTxnId: { type: String, index: true }, // main book <-> master
      subaccountTxnId: { type: String, index: true }, // master <-> subaccount
    },

    // Every CoinSwitch response exactly as received, plus a "platinx_response" key with the INR view
    coinswitchResponses: { type: Schema.Types.Mixed, default: {} },
    mainWalletResponses: { type: Schema.Types.Mixed, default: {} }, // { debit | credit | refund }

    failureReason: { type: String },
    steps: [
      {
        _id: false,
        step: String,
        ok: Boolean,
        at: { type: Date, default: Date.now },
        detail: Schema.Types.Mixed,
      },
    ],
  },
  {
    timestamps: true,
    versionKey: false,
    minimize: false,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

optionsTransactionSchema.index({ subAccount: 1, createdAt: -1 });

module.exports = mongoose.model("CoinswitchOptionsTransaction", optionsTransactionSchema);
