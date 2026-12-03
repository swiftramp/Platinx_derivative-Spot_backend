// controllers/coinswitchOptions/positionController.js
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const { positionService } = require("../../services/coinswitchOptions");

// GET /api/options/positions?status=OPEN|CLOSED|ALL&symbol=&refresh=true
exports.listPositions = catchAsync(async (req, res) => {
  const sub = req.optionsSubAccount;
  if (req.query.refresh === "true") {
    const r = await positionService.syncPositions(sub);
    if (r.dryRun) return respond(res, "Options positions", r);
  }
  respond(res, "Options positions", await positionService.listPositions(sub, req.query));
});
