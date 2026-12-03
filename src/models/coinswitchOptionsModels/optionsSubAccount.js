const mongoose = require("mongoose");
const { Schema } = mongoose;

// One CoinSwitch options subaccount per Platinx user.
const optionsSubAccountSchema = new Schema(
  {
    // Platinx user id
    user: { type: String, required: true, unique: true, index: true },

    // CoinSwitch subaccount_id (int64 -> stored as string to avoid precision loss)
    subaccountId: { type: String, unique: true, sparse: true, index: true },

    // Subaccount Ed25519 public key (hex). Used for /v5 trading and the NATS stream.
    apiKey: { type: String, select: false },

    // Subaccount api_secret, AES-256-GCM encrypted (see services/coinswitchOptions/credentialVault.js)
    apiSecretEnc: { type: String, select: false },

    // CREATING -> placeholder while the CoinSwitch create call is in flight
    // ACTIVE   -> usable
    // DISABLED -> disabled on CoinSwitch (only TRANSFER_OUT allowed)
    // FAILED   -> creation failed, user may retry
    status: {
      type: String,
      enum: ["CREATING", "ACTIVE", "DISABLED", "FAILED"],
      default: "CREATING",
      index: true,
    },

    // Mirror of CoinSwitch is_active
    isActive: { type: Boolean, default: false },

    // How this subaccount got attached to the user
    linkedBy: { type: String, enum: ["SELF", "ADMIN"], default: "SELF" },
    linkedByAdmin: { type: String }, // admin identifier, when linkedBy = ADMIN
    linkedAt: { type: Date },

    // Subscribe this subaccount to the CoinSwitch NATS private stream
    streamEnabled: { type: Boolean, default: true },

    lastError: { type: String },
    isDeleted: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

optionsSubAccountSchema.index({ status: 1, isDeleted: 1 });

module.exports = mongoose.model("CoinswitchOptionsSubAccount", optionsSubAccountSchema);
