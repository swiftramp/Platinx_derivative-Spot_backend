// controllers/coinswitchOptions/subAccountController.js
const catchAsync = require("../../utils/catchAsync");
const AppError = require("../../utils/AppError");
const respond = require("./respond");
const { subAccountService } = require("../../services/coinswitchOptions");

// Only this user may regenerate the keys of all options subaccounts
const KEY_REGENERATION_USER_ID = "71b24cc3-5b1b-4b6a-b451-3af9c309a255";

// GET /api/options/account  -> tells the frontend whether to show "Create options account"
exports.getMyAccount = catchAsync(async (req, res) => {
  console.log("++++++\n\n\ngetMyAccount: req.userId:", req.userId);
  const sub = await subAccountService.getByUser(req.userId);
  respond(res, "Options account status", {
    exists: Boolean(sub && ["ACTIVE", "DISABLED"].includes(sub.status)),
    canCreate: !sub || ["FAILED"].includes(sub.status) || sub.isDeleted,
    account: subAccountService.publicView(sub),
  });
});

// POST /api/options/account  -> creates the user's CoinSwitch subaccount if missing
exports.createMyAccount = catchAsync(async (req, res) => {
  const result = await subAccountService.createForUser(req.userId);
  respond(res, "Options account created", result, result.dryRun ? 200 : 201);
});

// POST /api/options/account/regenerate-keys  -> new CoinSwitch keys for ALL linked users
exports.regenerateAllKeys = catchAsync(async (req, res) => {
  if (req.userId !== KEY_REGENERATION_USER_ID) {
    throw new AppError("You are not allowed to perform this action", 403);
  }
  respond(res, "Subaccount key regeneration finished", await subAccountService.regenerateAllKeys());
});
