// services/coinswitchOptions/positionService.js
// Options positions + portfolio aggregation.

const Decimal = require("decimal.js");
const {
  OptionsPosition,
  OptionsPortfolio,
  OptionsOrder,
} = require("../../models/coinswitchOptionsModels");
const { tradingRequest, isDryRun } = require("./httpClient");
const { getCredentials } = require("./subAccountService");
const { parseOptionSymbol } = require("./symbol");
const config = require("./config");
const showPlatinx = require("./showPlatinx");

const upsertPositionFromExchange = async (sub, p) => {
  if (!p?.symbol) return null;
  const size = new Decimal(p.size || 0);
  return OptionsPosition.findOneAndUpdate(
    { subAccount: sub._id, symbol: String(p.symbol).toUpperCase() },
    {
      $set: {
        user: sub.user,
        ...parseOptionSymbol(p.symbol),
        side: p.side || "",
        size: size.toString(),
        avgPrice: p.avgPrice ?? "0",
        markPrice: p.markPrice ?? "0",
        positionValue: p.positionValue ?? "0",
        unrealisedPnl: p.unrealisedPnl ?? "0",
        cumRealisedPnl: p.cumRealisedPnl ?? "0",
        delta: p.delta,
        gamma: p.gamma,
        vega: p.vega,
        theta: p.theta,
        status: size.isZero() ? "CLOSED" : "OPEN",
        lastSyncedAt: new Date(),
        showPlatinx: showPlatinx.forPosition(p),
        raw: p,
      },
    },
    { upsert: true, new: true }
  );
};

/**
 * Pull positions from CoinSwitch. Positions missing from the response are marked CLOSED.
 */
const syncPositions = async (sub, { baseCoin } = {}) => {
  const credentials = await getCredentials(sub._id);
  const query = { category: config.category };
  if (baseCoin) query.baseCoin = String(baseCoin).toUpperCase();

  const res = await tradingRequest("GET", "/v5/position/list", {
    query,
    credentials,
    context: "Sync options positions",
  });
  if (isDryRun(res)) return { dryRun: true, request: res.request };

  const list = res?.result?.list || [];
  const seen = [];
  for (const p of list) {
    const doc = await upsertPositionFromExchange(sub, p);
    if (doc) seen.push(doc.symbol);
  }

  const closeFilter = { subAccount: sub._id, status: "OPEN", symbol: { $nin: seen } };
  if (baseCoin) closeFilter.underlying = String(baseCoin).toUpperCase();
  await OptionsPosition.updateMany(closeFilter, { $set: { status: "CLOSED", size: "0" } });

  await recomputePortfolio(sub);
  return { dryRun: false, synced: seen.length };
};

const listPositions = (sub, { status = "OPEN", symbol } = {}) => {
  const q = { subAccount: sub._id };
  if (status && status !== "ALL") q.status = String(status).toUpperCase();
  if (symbol) q.symbol = String(symbol).toUpperCase();
  return OptionsPosition.find(q).sort({ updatedAt: -1 }).select("-raw");
};

/**
 * Rebuild position/order derived fields of the portfolio from the DB.
 */
const recomputePortfolio = async (sub) => {
  const [positions, openOrdersCount] = await Promise.all([
    OptionsPosition.find({ subAccount: sub._id }).lean({ getters: true }),
    OptionsOrder.countDocuments({ subAccount: sub._id, orderStatus: { $in: OptionsOrder.OPEN_STATUSES } }),
  ]);

  let positionsValue = new Decimal(0);
  let realised = new Decimal(0);
  let openCount = 0;
  for (const p of positions) {
    realised = realised.plus(String(p.cumRealisedPnl || 0));
    if (p.status === "OPEN") {
      openCount += 1;
      positionsValue = positionsValue.plus(String(p.positionValue || 0));
    }
  }

  await OptionsPortfolio.updateOne(
    { subAccount: sub._id },
    {
      $set: {
        user: sub.user,
        positionsValue: positionsValue.toString(),
        realisedPnl: realised.toString(),
        openPositionsCount: openCount,
        openOrdersCount,
      },
    },
    { upsert: true }
  );
  await showPlatinx.refreshPortfolio(sub._id);
  return getPortfolio(sub);
};

const getPortfolio = (sub) => OptionsPortfolio.findOne({ subAccount: sub._id });

module.exports = {
  syncPositions,
  listPositions,
  upsertPositionFromExchange,
  recomputePortfolio,
  getPortfolio,
};
