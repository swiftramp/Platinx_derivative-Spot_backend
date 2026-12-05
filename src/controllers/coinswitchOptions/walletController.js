// controllers/coinswitchOptions/walletController.js
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const { walletService, positionService } = require("../../services/coinswitchOptions");
const { present } = require("../../services/coinswitchOptions/currency");

// Users deal in INR; stored/exchange values are USDT (see services/coinswitchOptions/currency.js)
const presentTransfer = (result) =>
  result.dryRun
    ? result
    : { ...result, transaction: present.transaction(result.transaction), balance: present.wallet(result.balance) };

// POST /api/options/wallet/deposit   { amount }  (INR; converted to USDT for CoinSwitch)
exports.deposit = catchAsync(async (req, res) => {
  const result = await walletService.deposit(req.optionsSubAccount, req.body.amount);
  respond(res, "Funds moved to options account", presentTransfer(result));
});

// POST /api/options/wallet/withdraw  { amount }  (INR; converted to USDT for CoinSwitch)
exports.withdraw = catchAsync(async (req, res) => {
  const result = await walletService.withdraw(req.optionsSubAccount, req.body.amount);
  respond(res, "Funds moved to main wallet", presentTransfer(result));
});

// GET /api/options/wallet/balance?live=true
exports.getBalance = catchAsync(async (req, res) => {
  const sub = req.optionsSubAccount;
  if (req.query.live === "true") {
    const live = await walletService.syncBalance(sub);
    return respond(res, "Options balance fetched", live?.dryRun ? live : present.wallet(live));
  }
  respond(res, "Options balance fetched", present.wallet(await walletService.getStoredBalance(sub)));
});

// GET /api/options/wallet/rate  -> USDT/INR rate used for conversions
exports.getRate = catchAsync(async (req, res) => {
  const rate = await walletService.getUsdtInrRate();
  respond(res, "USDT/INR rate", { usdtInrRate: rate, dryRun: false });
});

// GET /api/options/wallet/transactions?type=&status=&page=&limit=
exports.getTransactions = catchAsync(async (req, res) => {
  const result = await walletService.getTransactions(req.optionsSubAccount, req.query);
  respond(res, "Options transactions", { ...result, items: present.list(present.transaction, result.items) });
});

// GET /api/options/portfolio
exports.getPortfolio = catchAsync(async (req, res) => {
  const sub = req.optionsSubAccount;
  await positionService.recomputePortfolio(sub);
  respond(res, "Options portfolio", present.portfolio(await positionService.getPortfolio(sub)));
});
