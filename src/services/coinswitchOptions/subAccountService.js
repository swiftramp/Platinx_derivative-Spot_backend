// services/coinswitchOptions/subAccountService.js
// Lifecycle of the per-user options subaccount: create, link (admin), disable, credentials.

const AppError = require("../../utils/AppError");
const { OptionsSubAccount } = require("../../models/coinswitchOptionsModels");
const masterService = require("./masterService");
const { isDryRun } = require("./httpClient");
const { encrypt, decrypt } = require("./credentialVault");
const { bus, EVENTS } = require("./events");

// A CREATING placeholder older than this is considered abandoned and may be retried
const STALE_CREATING_MS = 2 * 60 * 1000;

const publicView = (doc) => {
  if (!doc) return null;
  const o = doc.toObject ? doc.toObject() : { ...doc };
  delete o.apiKey;
  delete o.apiSecretEnc;
  return o;
};

const getByUser = (user, { withCredentials = false } = {}) => {
  const q = OptionsSubAccount.findOne({ user: String(user), isDeleted: false });
  if (withCredentials) q.select("+apiKey +apiSecretEnc");
  return q;
};

const getCredentials = async (subAccountId) => {
  const doc = await OptionsSubAccount.findById(subAccountId).select("+apiKey +apiSecretEnc").lean();
  // console.log("\n\n\n\n+++++++++++getCredentials", doc.apiKey, 'apiSecret : ', decrypt(doc.apiSecretEnc), subAccountId, doc);
  if (!doc?.apiKey || !doc?.apiSecretEnc) {
    throw new AppError("Options subaccount credentials not found", 500);
  }
  return { apiKey: doc.apiKey, apiSecret: decrypt(doc.apiSecretEnc) };
};

// Claim the right to create a subaccount for this user, atomically.
const claimCreation = async (user) => {
  const existing = await OptionsSubAccount.findOne({ user }).lean();

  if (!existing) {
    try {
      return { doc: await OptionsSubAccount.create({ user, status: "CREATING" }), fresh: true };
    } catch (e) {
      if (e.code === 11000) throw new AppError("Subaccount creation already in progress", 409);
      throw e;
    }
  }

  if (["ACTIVE", "DISABLED"].includes(existing.status) && !existing.isDeleted) {
    throw new AppError("Options subaccount already exists for this user", 409);
  }

  const staleBefore = new Date(Date.now() - STALE_CREATING_MS);
  const doc = await OptionsSubAccount.findOneAndUpdate(
    {
      _id: existing._id,
      $or: [
        { status: "FAILED" },
        { isDeleted: true },
        { status: "CREATING", updatedAt: { $lt: staleBefore } },
      ],
    },
    { $set: { status: "CREATING", isDeleted: false, lastError: null } },
    { new: true }
  );
  if (!doc) throw new AppError("Subaccount creation already in progress", 409);
  return { doc, fresh: false };
};

/**
 * Create a CoinSwitch subaccount for a Platinx user (self-service).
 */
const createForUser = async (user) => {
  user = String(user);
  const { doc, fresh } = await claimCreation(user);

  let result;
  try {
    result = await masterService.createSubaccount();
  } catch (err) {
    await OptionsSubAccount.updateOne({ _id: doc._id }, { status: "FAILED", lastError: err.message });
    throw err;
  }

  if (isDryRun(result)) {
    // Nothing was created on CoinSwitch: roll back our placeholder
    if (fresh) await OptionsSubAccount.deleteOne({ _id: doc._id });
    else await OptionsSubAccount.updateOne({ _id: doc._id }, { status: "FAILED", lastError: "dry run" });
    return { dryRun: true, request: result.request };
  }

  const data = result?.data || {};
  if (!data.subaccount_id || !data.api_key || !data.api_secret) {
    await OptionsSubAccount.updateOne(
      { _id: doc._id },
      { status: "FAILED", lastError: "CoinSwitch response missing credentials" }
    );
    throw new AppError("CoinSwitch did not return subaccount credentials", 502);
  }

  const updated = await OptionsSubAccount.findByIdAndUpdate(
    doc._id,
    {
      subaccountId: String(data.subaccount_id),
      apiKey: data.api_key,
      apiSecretEnc: encrypt(data.api_secret),
      status: "ACTIVE",
      isActive: true,
      linkedBy: "SELF",
      linkedAt: new Date(),
      lastError: null,
    },
    { new: true }
  );

  bus.emit(EVENTS.SUBACCOUNT_READY, updated);
  return { dryRun: false, subAccount: publicView(updated) };
};

/**
 * Admin: attach an existing CoinSwitch subaccount (e.g. created earlier but never saved) to a user.
 * Credentials are required because CoinSwitch only returns them at creation time.
 */
const linkUser = async ({ user, subaccountId, apiKey, apiSecret, admin, force = false }) => {
  user = String(user);
  subaccountId = String(subaccountId);
  if (!/^\d+$/.test(subaccountId)) throw new AppError("subaccountId must be numeric", 400);
  if (!apiKey || !apiSecret) throw new AppError("apiKey and apiSecret are required", 400);

  // Verify the subaccount belongs to our master (skipped in dry-run since no call is made)
  let isActive = true;
  const list = await masterService.listSubaccounts();
  if (!isDryRun(list)) {
    const entry = (list?.data?.subaccounts || []).find(
      (s) => String(s.subaccount_id) === subaccountId && !s.is_master
    );
    if (!entry) throw new AppError("subaccount not found under the master account", 404);
    isActive = entry.is_active !== false;
  }

  const takenBy = await OptionsSubAccount.findOne({ subaccountId, user: { $ne: user } }).lean();
  if (takenBy) throw new AppError(`subaccount ${subaccountId} is already linked to user ${takenBy.user}`, 409);

  const existing = await OptionsSubAccount.findOne({ user }).lean();
  if (existing?.subaccountId && existing.subaccountId !== subaccountId && !force) {
    throw new AppError(
      `user already linked to subaccount ${existing.subaccountId}; pass force=true to re-link`,
      409
    );
  }

  const doc = await OptionsSubAccount.findOneAndUpdate(
    { user },
    {
      $set: {
        user,
        subaccountId,
        apiKey,
        apiSecretEnc: encrypt(apiSecret),
        status: isActive ? "ACTIVE" : "DISABLED",
        isActive,
        linkedBy: "ADMIN",
        linkedByAdmin: admin || "admin",
        linkedAt: new Date(),
        isDeleted: false,
        lastError: null,
      },
    },
    { upsert: true, new: true }
  );

  bus.emit(EVENTS.SUBACCOUNT_READY, doc);
  return { subAccount: publicView(doc), verifiedOnExchange: !isDryRun(list) };
};

/**
 * Admin: unlink (soft) a user from their subaccount. Does not touch CoinSwitch.
 */
const unlinkUser = async (user) => {
  const doc = await OptionsSubAccount.findOneAndUpdate(
    { user: String(user), isDeleted: false },
    { $set: { isDeleted: true, streamEnabled: false } },
    { new: true }
  );
  if (!doc) throw new AppError("No linked options subaccount for this user", 404);
  bus.emit(EVENTS.SUBACCOUNT_DISABLED, doc);
  return publicView(doc);
};

/**
 * Admin: disable on CoinSwitch (irreversible) and mirror locally.
 */
const disable = async (user) => {
  const doc = await getByUser(user);
  if (!doc?.subaccountId) throw new AppError("No options subaccount for this user", 404);
  if (doc.status === "DISABLED") throw new AppError("subaccount is already disabled", 400);

  const result = await masterService.disableSubaccount(doc.subaccountId);
  if (isDryRun(result)) return { dryRun: true, request: result.request };

  doc.status = "DISABLED";
  doc.isActive = false;
  await doc.save();
  return { dryRun: false, subAccount: publicView(doc) };
};

// Generate new keys for one subaccount and store them the same way createForUser does.
const regenerateKeys = async (sub) => {
  const result = await masterService.generateSubaccountKeys(sub.subaccountId);
  if (isDryRun(result)) return { dryRun: true, request: result.request };

  const data = result?.data || {};
  if (!data.api_key || !data.api_secret) {
    throw new AppError("CoinSwitch did not return new subaccount credentials", 502);
  }

  // Logged before the DB write so the keys can be recovered if the write fails
  console.log(
    `[options] new keys user=${sub.user} subaccount=${sub.subaccountId} apiKey=${data.api_key} apiSecret=${data.api_secret}`
  );

  const updated = await OptionsSubAccount.findOneAndUpdate(
    { _id: sub._id, subaccountId: sub.subaccountId },
    { $set: { apiKey: data.api_key, apiSecretEnc: encrypt(data.api_secret), lastError: null } },
    { new: true }
  );
  if (!updated) throw new AppError("New keys generated but the subaccount record changed; keys not saved", 409);

  // Reconnect the private stream with the new keys
  if (updated.streamEnabled && !updated.isDeleted) bus.emit(EVENTS.SUBACCOUNT_READY, updated);
  return { dryRun: false };
};

let regeneratingKeys = false;

/**
 * Generate new CoinSwitch keys for every linked subaccount (caller must be authorised by the controller). One failure does not stop the rest.
 */
const regenerateAllKeys = async () => {
  if (regeneratingKeys) throw new AppError("Key regeneration is already in progress", 409);
  regeneratingKeys = true;
  try {
    encrypt("check"); // fail before generating any key if the encryption key is misconfigured

    const subs = await OptionsSubAccount.find({
      isDeleted: false,
      status: { $in: ["ACTIVE", "DISABLED"] },
      subaccountId: { $type: "string" },
    }).lean();

    const results = [];
    for (const sub of subs) {
      const row = { user: sub.user, subaccountId: sub.subaccountId };
      try {
        const r = await regenerateKeys(sub);
        results.push({ ...row, success: !r.dryRun, ...r });
      } catch (err) {
        console.error(`[options] key regeneration failed for subaccount ${sub.subaccountId}:`, err.message);
        results.push({ ...row, success: false, dryRun: false, error: err.message });
      }
    }

    return {
      dryRun: results.some((r) => r.dryRun),
      total: results.length,
      updated: results.filter((r) => r.success).length,
      failed: results.filter((r) => r.error).length,
      results,
    };
  } finally {
    regeneratingKeys = false;
  }
};

/**
 * Admin: CoinSwitch subaccounts joined with the Platinx users they are linked to.
 */
const listForAdmin = async ({ status, linked } = {}) => {
  const [remote, local] = await Promise.all([
    masterService.listSubaccounts(),
    OptionsSubAccount.find({ isDeleted: false }).lean(),
  ]);

  const byId = new Map(local.filter((l) => l.subaccountId).map((l) => [l.subaccountId, l]));

  if (isDryRun(remote)) {
    return { dryRun: true, request: remote.request, local: local.map(publicView) };
  }

  let rows = (remote?.data?.subaccounts || []).map((s) => {
    const id = s.subaccount_id === null || s.subaccount_id === undefined ? null : String(s.subaccount_id);
    const l = id ? byId.get(id) : null;
    return {
      subaccountId: id,
      isMaster: !!s.is_master,
      isActive: s.is_master ? null : s.is_active !== false,
      linkedUser: l?.user || null,
      linkedBy: l?.linkedBy || null,
      linkedAt: l?.linkedAt || null,
      localStatus: l?.status || null,
    };
  });

  if (linked === "true") rows = rows.filter((r) => r.linkedUser);
  if (linked === "false") rows = rows.filter((r) => !r.linkedUser && !r.isMaster);
  if (status === "active") rows = rows.filter((r) => r.isActive === true);
  if (status === "disabled") rows = rows.filter((r) => r.isActive === false);

  // Local records whose subaccount is not in CoinSwitch's list (stale or wrong master)
  const remoteIds = new Set(rows.map((r) => r.subaccountId));
  const orphans = local
    .filter((l) => l.subaccountId && !remoteIds.has(l.subaccountId))
    .map(publicView);

  return { dryRun: false, subaccounts: rows, orphans };
};

const listActiveForStreaming = () =>
  OptionsSubAccount.find({
    status: { $in: ["ACTIVE", "DISABLED"] },
    isDeleted: false,
    streamEnabled: true,
    subaccountId: { $exists: true },
  }).lean();

module.exports = {
  publicView,
  getByUser,
  getCredentials,
  createForUser,
  linkUser,
  unlinkUser,
  disable,
  regenerateAllKeys,
  listForAdmin,
  listActiveForStreaming,
};
