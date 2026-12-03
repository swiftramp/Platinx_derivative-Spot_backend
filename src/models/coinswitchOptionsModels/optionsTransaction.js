const mongoose = require("mongoose");
const { D } = require("../pi42Models/decimal");
const { Schema } = mongoose;

// Fund movements between the Platinx main wallet (INR) and the user's options subaccount (USDT).
// Each step is recorded so a failure mid-way can be reconciled.
const typeEnum = ["DEPOSIT", "WITHDRAWAL"];
const statusEnum = [
  "INITIATED",
  // deposit:  main wallet debit -> main book IN master -> master TRANSFER_IN subaccount
  "MAIN_WALLET_DEBITED", // INR taken from Platinx wallet
  "MASTER_FUNDED", // USDT moved main book -> master
  // withdrawal: subaccount TRANSFER_OUT master -> master OUT main book -> main wallet credit
  "MASTER_RECEIVED", // USDT moved subaccount -> master
  "EXCHANGE_TRANSFERRED", // USDT moved master -> main book, Platinx credit pending
  "SUCCESS",
  "FAILED",
  "REFUNDED", // deposit failed on CoinSwitch, INR returned to main wallet
  "NEEDS_RECONCILIATION", // a compensating step also failed: manual action required
  "DRY_RUN",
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

    asset: { type: String, default: "USDT" },
    amount: { ...D("0"), required: true }, // USDT
    amountINR: { ...D("0") }, // INR debited/credited on Platinx main wallet
    usdtInrRate: { ...D("0") },

    clientTxnId: { type: String, unique: true, index: true }, // our idempotency key
    exchangeTxnId: { type: String, index: true }, // CoinSwitch txn_id of master <-> subaccount
    mainBookTxnId: { type: String, index: true }, // CoinSwitch txn_id of main book <-> master
    mainWalletRef: { type: Schema.Types.Mixed }, // response from Platinx main wallet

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
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

optionsTransactionSchema.index({ subAccount: 1, createdAt: -1 });

module.exports = mongoose.model("CoinswitchOptionsTransaction", optionsTransactionSchema);
