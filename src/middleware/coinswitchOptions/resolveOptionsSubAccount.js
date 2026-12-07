// middleware/coinswitchOptions/resolveOptionsSubAccount.js
// Attaches the logged-in user's options subaccount to req.optionsSubAccount.
// Must run after verifyAccessToken (which sets req.userId).

const AppError = require("../../utils/AppError");
const catchAsync = require("../../utils/catchAsync");
const { OptionsSubAccount } = require("../../models/coinswitchOptionsModels");

const resolveOptionsSubAccount = catchAsync(async (req, res, next) => {
  if (!req.userId) return next(new AppError("user is required", 401));

  const sub = await OptionsSubAccount.findOne({ user: String(req.userId), isDeleted: false }).lean();
  // console.log("resolveOptionsSubAccount: subaccount found:", sub);

  if (!sub || !sub.subaccountId || !["ACTIVE", "DISABLED"].includes(sub.status)) {
    return next(
      new AppError("Options account not created for this user. Create it via POST /api/options/account", 404)
    );
  }

  req.optionsSubAccount = sub;
  next();
});

module.exports = resolveOptionsSubAccount;
