// controllers/coinswitchOptions/subAccountController.js
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const { subAccountService } = require("../../services/coinswitchOptions");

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
