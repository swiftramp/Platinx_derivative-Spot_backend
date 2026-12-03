// controllers/coinswitchOptions/walletController.js
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const { walletService, positionService } = require("../../services/coinswitchOptions");

// POST /api/options/wallet/deposit   { amount }  (USDT; INR debited from Platinx wallet)
exports.deposit = catchAsync(async (req, res) => {
  const result = await walletService.deposit(req.optionsSubAccount, req.body.amount);
  respond(res, "Funds moved to options account", result);
});

// POST /api/options/wallet/withdraw  { amount }  (USDT; INR credited to Platinx wallet)
exports.withdraw = catchAsync(async (req, res) => {
  const result = await walletService.withdraw(req.optionsSubAccount, req.body.amount);
  respond(res, "Funds moved to main wallet", result);
});

// GET /api/options/wallet/balance?live=true
exports.getBalance = catchAsync(async (req, res) => {
  const sub = req.optionsSubAccount;
  if (req.query.live === "true") {
    const live = await walletService.syncBalance(sub);
    return respond(res, "Options balance fetched", live);
  }
  respond(res, "Options balance fetched", await walletService.getStoredBalance(sub));
});

// GET /api/options/wallet/rate  -> USDT/INR rate used for conversions
exports.getRate = catchAsync(async (req, res) => {
  const rate = await walletService.getUsdtInrRate();
  respond(res, "USDT/INR rate", { usdtInrRate: rate, dryRun: rate === null });
});

// GET /api/options/wallet/transactions?type=&status=&page=&limit=
exports.getTransactions = catchAsync(async (req, res) => {
  respond(res, "Options transactions", await walletService.getTransactions(req.optionsSubAccount, req.query));
});

// GET /api/options/portfolio
exports.getPortfolio = catchAsync(async (req, res) => {
  const sub = req.optionsSubAccount;
  await positionService.recomputePortfolio(sub);
  respond(res, "Options portfolio", await positionService.getPortfolio(sub));
});
