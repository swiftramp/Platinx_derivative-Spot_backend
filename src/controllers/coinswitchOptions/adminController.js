// controllers/coinswitchOptions/adminController.js
// Admin panel APIs for the CoinSwitch options master account.
const catchAsync = require("../../utils/catchAsync");
const AppError = require("../../utils/AppError");
const respond = require("./respond");
const {
  masterService,
  subAccountService,
  walletService,
  natsService,
  userSocketService,
} = require("../../services/coinswitchOptions");
const { OptionsSubAccount, OptionsTransaction } = require("../../models/coinswitchOptionsModels");

// GET /api/admin/options/subaccounts?linked=true|false&status=active|disabled
exports.listSubaccounts = catchAsync(async (req, res) => {
  respond(res, "Subaccounts", await subAccountService.listForAdmin(req.query));
});

// GET /api/admin/options/subaccounts/linked?user=&page=&limit=   (DB only, no CoinSwitch call)
exports.listLinked = catchAsync(async (req, res) => {
  const { user, status, page = 1, limit = 50 } = req.query;
  const q = { isDeleted: false };
  if (user) q.user = String(user);
  if (status) q.status = String(status).toUpperCase();
  const lim = Math.min(Number(limit) || 50, 200);
  const pg = Math.max(Number(page) || 1, 1);
  const [items, total] = await Promise.all([
    OptionsSubAccount.find(q).sort({ createdAt: -1 }).skip((pg - 1) * lim).limit(lim).lean(),
    OptionsSubAccount.countDocuments(q),
  ]);
  respond(res, "Linked subaccounts", { items, total, page: pg, totalPages: Math.ceil(total / lim) });
});

// POST /api/admin/options/subaccounts/link  { user, subaccountId, apiKey, apiSecret, force? }
exports.linkUser = catchAsync(async (req, res) => {
  const { user, subaccountId, apiKey, apiSecret, force } = req.body;
  if (!user || !subaccountId) throw new AppError("user and subaccountId are required", 400);
  const result = await subAccountService.linkUser({
    user,
    subaccountId,
    apiKey,
    apiSecret,
    force: force === true || force === "true",
    admin: req.adminId,
  });
  respond(res, "User linked with subaccount", result);
});

// POST /api/admin/options/subaccounts/unlink  { user }
exports.unlinkUser = catchAsync(async (req, res) => {
  if (!req.body.user) throw new AppError("user is required", 400);
  respond(res, "User unlinked", await subAccountService.unlinkUser(req.body.user));
});

// POST /api/admin/options/subaccounts/create-for-user  { user }
exports.createForUser = catchAsync(async (req, res) => {
  if (!req.body.user) throw new AppError("user is required", 400);
  respond(res, "Subaccount created", await subAccountService.createForUser(req.body.user));
});

// POST /api/admin/options/subaccounts/disable  { user }   (irreversible on CoinSwitch)
exports.disableSubaccount = catchAsync(async (req, res) => {
  if (!req.body.user) throw new AppError("user is required", 400);
  respond(res, "Subaccount disabled", await subAccountService.disable(req.body.user));
});

// GET /api/admin/options/balance/master
exports.masterBalance = catchAsync(async (req, res) => {
  respond(res, "Master balance", await masterService.getMasterBalance());
});

// GET /api/admin/options/balance/subaccount?subaccountId=
exports.subaccountBalance = catchAsync(async (req, res) => {
  if (!req.query.subaccountId) throw new AppError("subaccountId is required", 400);
  respond(res, "Subaccount balance", await masterService.getSubaccountBalance(req.query.subaccountId));
});

// GET /api/admin/options/balance/consolidated
exports.consolidatedBalance = catchAsync(async (req, res) => {
  respond(res, "Consolidated balance", await masterService.getConsolidatedBalance());
});

// POST /api/admin/options/master/fund  { direction: IN|OUT, amount, masterSubaccountId }
exports.fundMaster = catchAsync(async (req, res) => {
  const { direction, amount, masterSubaccountId } = req.body;
  respond(res, "Master funding requested", await walletService.fundMaster({ direction, amount, masterSubaccountId }));
});

// GET /api/admin/options/transactions/reconciliation  -> transfers needing manual action
exports.needsReconciliation = catchAsync(async (req, res) => {
  const items = await OptionsTransaction.find({ status: "NEEDS_RECONCILIATION" }).sort({ createdAt: -1 }).limit(200);
  respond(res, "Transactions needing reconciliation", items);
});

// GET /api/admin/options/stream/status
exports.streamStatus = catchAsync(async (req, res) => {
  respond(res, "Realtime status", {
    natsConnections: natsService.status(),
    connectedUsers: userSocketService.connectedUsers(),
  });
});
