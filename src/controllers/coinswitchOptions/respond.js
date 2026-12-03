// Shared response helper for CoinSwitch options controllers.
// Dry-run results are returned with HTTP 200 and dryRun: true so the client can inspect the
// signed request that WOULD have been sent.
module.exports = (res, message, data, statusCode = 200) =>
  res.status(statusCode).json({
    status: true,
    message: data && data.dryRun ? `[DRY RUN] ${message}` : message,
    data,
  });
