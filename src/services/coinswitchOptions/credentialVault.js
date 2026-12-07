// services/coinswitchOptions/credentialVault.js
// AES-256-GCM encryption for subaccount API secrets stored in MongoDB.

const crypto = require("crypto");
const config = require("./config");

const ALGO = "aes-256-gcm";

const getKey = () => {
  const hex = config.credentialsEncKey;
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(
      "CS_OPTIONS_CREDENTIALS_ENC_KEY must be set to a 32-byte hex string (64 hex chars)"
    );
  }
  return Buffer.from(hex, "hex");
};

// Output format: v1:<iv hex>:<auth tag hex>:<cipher hex>
const encrypt = (plain) => {
  if (plain === undefined || plain === null || plain === "") return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, getKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`;
};

const decrypt = (payload) => {
  if (!payload) return payload;
  const parts = String(payload).split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unrecognised encrypted credential format");
  }
  const [, ivHex, tagHex, dataHex] = parts;
  // console.log("\n\n\n\n+++++++++++ while decrypting subaccount keys \n\n ", ivHex, tagHex, dataHex);
  const decipher = crypto.createDecipheriv(ALGO, getKey(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8");
};

module.exports = { encrypt, decrypt };
