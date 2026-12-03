// routes/coinswitchOptionsAdminRoutes.js  — mounted at /api/admin/options (admin panel)
const express = require("express");
const upstreamErrorHandler = require("../middleware/coinswitchOptions/upstreamErrorHandler");
const verifyOptionsAdmin = require("../middleware/coinswitchOptions/verifyOptionsAdmin");
const admin = require("../controllers/coinswitchOptions/adminController");

const router = express.Router();

router.use(verifyOptionsAdmin);

// subaccounts
router.get("/subaccounts", admin.listSubaccounts); // CoinSwitch list + linked users
router.get("/subaccounts/linked", admin.listLinked); // DB only
router.post("/subaccounts/link", admin.linkUser);
router.post("/subaccounts/unlink", admin.unlinkUser);
router.post("/subaccounts/create-for-user", admin.createForUser);
router.post("/subaccounts/disable", admin.disableSubaccount);

// balances
router.get("/balance/master", admin.masterBalance);
router.get("/balance/subaccount", admin.subaccountBalance);
router.get("/balance/consolidated", admin.consolidatedBalance);

// treasury
router.post("/master/fund", admin.fundMaster);
router.get("/transactions/reconciliation", admin.needsReconciliation);

// realtime
router.get("/stream/status", admin.streamStatus);

// upstream (CoinSwitch / main wallet) errors are returned exactly as received
router.use(upstreamErrorHandler);

module.exports = router;
