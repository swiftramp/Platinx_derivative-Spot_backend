// services/coinswitchOptions/masterService.js
// Thin wrappers over the CoinSwitch B2B master APIs (see "B2B API Documentation").
// All calls are signed with the MASTER account key.

const AppError = require("../../utils/AppError");
const config = require("./config");
const { masterRequest, mainBookRequest, isDryRun } = require("./httpClient");

const TRANSFER_TYPES = ["TRANSFER_IN", "TRANSFER_OUT"];

const assertNumericId = (subaccountId) => {
  if (!/^\d+$/.test(String(subaccountId ?? ""))) {
    throw new AppError(`invalid subaccount_id "${subaccountId}": must be numeric`, 400);
  }
};

const assertAmount = (amount) => {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new AppError("amount must be greater than zero", 400);
  return n;
};

// 3.1  POST /master/subaccount/create -> { api_key, api_secret, subaccount_id }
const createSubaccount = () =>
  masterRequest("POST", "/master/subaccount/create", { context: "Create subaccount" });

// 3.2  GET /master/subaccounts -> { subaccounts: [{ subaccount_id, is_master?, is_active? }] }
const listSubaccounts = () =>
  masterRequest("GET", "/master/subaccounts", { context: "List subaccounts" });

// 3.3  PUT /master/subaccount/disable (irreversible on CoinSwitch)
const disableSubaccount = (subaccountId) => {
  assertNumericId(subaccountId);
  return masterRequest("PUT", "/master/subaccount/disable", {
    body: { subaccount_id: String(subaccountId) },
    context: "Disable subaccount",
  });
};

// POST /master/subaccount/generate-keys -> { api_key, api_secret }
// Unlike the other master endpoints, subaccount_id is sent as a JSON number here.
const generateSubaccountKeys = (subaccountId) => {
  assertNumericId(subaccountId);
  const id = Number(subaccountId);
  if (!Number.isSafeInteger(id)) {
    throw new AppError(`subaccount_id "${subaccountId}" is too large to send as a number`, 400);
  }
  return masterRequest("POST", "/master/subaccount/generate-keys", {
    body: { subaccount_id: id },
    context: "Generate subaccount keys",
  });
};

// 3.4  POST /master/transfer  (master <-> subaccount, USDT only)
const transfer = ({ subaccountId, transferType, amount }) => {
  assertNumericId(subaccountId);
  if (!TRANSFER_TYPES.includes(transferType)) {
    throw new AppError("invalid transfer_type: must be TRANSFER_IN or TRANSFER_OUT", 400);
  }
  return masterRequest("POST", "/master/transfer", {
    body: {
      subaccount_id: String(subaccountId),
      transfer_type: transferType,
      amount: assertAmount(amount),
      coin: config.coin,
    },
    context: `Subaccount ${transferType}`,
  });
};

// 3.5  POST /funds/transfer/master-account  (Platinx CoinSwitch main book <-> master, main-book key)
//      direction IN = main book -> master, OUT = master -> main book. client_txn_id is the idempotency key.
const transferMainBookToMaster = async ({ masterSubaccountId, direction, amount, clientTxnId }) => {
  if (!["IN", "OUT"].includes(direction)) throw new AppError("direction must be IN or OUT", 400);
  if (!clientTxnId) throw new AppError("client_txn_id is required", 400);
  const id = masterSubaccountId || (await getMasterSubaccountId());
  assertNumericId(id);
  const body = {
    subaccount_id: String(id),
    amount: assertAmount(amount),
    direction,
    client_txn_id: clientTxnId,
    quote_asset: config.coin,
  };
  return mainBookRequest("POST", "/funds/transfer/master-account", {
    body,
    context: `Main book ${direction} master`,
  });
};

// subaccount_id of the master itself: env, else the is_master entry of GET /master/subaccounts
let cachedMasterId = null;
const getMasterSubaccountId = async () => {
  if (config.masterSubaccountId) return String(config.masterSubaccountId);
  if (cachedMasterId) return cachedMasterId;
  const res = await listSubaccounts();
  if (isDryRun(res)) return "0"; // placeholder, nothing is sent in dry-run
  const master = (res?.data?.subaccounts || []).find((s) => s.is_master);
  if (!master?.subaccount_id) {
    throw new AppError("Master subaccount_id not found; set CS_OPTIONS_MASTER_SUBACCOUNT_ID", 500);
  }
  cachedMasterId = String(master.subaccount_id);
  return cachedMasterId;
};

// 3.6  GET /master/balance
const getMasterBalance = () =>
  masterRequest("GET", "/master/balance", { context: "Master balance" });

// 3.7  GET /master/subaccount/balance?subaccount_id=
const getSubaccountBalance = (subaccountId) => {
  assertNumericId(subaccountId);
  return masterRequest("GET", "/master/subaccount/balance", {
    query: { subaccount_id: String(subaccountId) },
    context: "Subaccount balance",
  });
};

// 3.8  GET /master/balance/consolidated
const getConsolidatedBalance = () =>
  masterRequest("GET", "/master/balance/consolidated", { context: "Consolidated balance" });

module.exports = {
  createSubaccount,
  listSubaccounts,
  disableSubaccount,
  generateSubaccountKeys,
  transfer,
  transferMainBookToMaster,
  getMasterSubaccountId,
  getMasterBalance,
  getSubaccountBalance,
  getConsolidatedBalance,
};
