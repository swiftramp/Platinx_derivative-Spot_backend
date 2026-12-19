// controllers/coinswitchOptions/positionController.js
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const { positionService } = require("../../services/coinswitchOptions");
const { present } = require("../../services/coinswitchOptions/currency");

// GET /api/options/positions?status=OPEN|CLOSED|ALL&symbol=&refresh=true
exports.listPositions = catchAsync(async (req, res) => {
  // let refresh = req.query.refresh
  let refresh = "true";
  const sub = req.optionsSubAccount;
  if (refresh === "true") {
    const r = await positionService.syncPositions(sub);
    if (r.dryRun) return respond(res, "Options positions", r);
  }
  const positions = await positionService.listPositions(sub, req.query);
  respond(res, "Options positions", present.list(present.position, positions));
});
