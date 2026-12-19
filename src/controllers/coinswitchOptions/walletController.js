// controllers/coinswitchOptions/walletController.js
// Balance, rate and portfolio. Fund in / fund out: OptionsFundController.
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const { walletService, positionService } = require("../../services/coinswitchOptions");
const { present } = require("../../services/coinswitchOptions/currency");

// GET /api/options/wallet/balance?live=true
exports.getBalance = catchAsync(async (req, res) => {
  let fetchLive = req.query.live
  fetchLive = "true";
  const sub = req.optionsSubAccount;
  if (fetchLive === "true") {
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

// GET /api/options/portfolio
exports.getPortfolio = catchAsync(async (req, res) => {
  const sub = req.optionsSubAccount;
  await positionService.recomputePortfolio(sub);
  respond(res, "Options portfolio", present.portfolio(await positionService.getPortfolio(sub)));
});
