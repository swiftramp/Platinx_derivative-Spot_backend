// controllers/coinswitchOptions/OptionsFundController.js
const catchAsync = require("../../utils/catchAsync");
const respond = require("./respond");
const OptionsFundService = require("../../services/coinswitchOptions/OptionsFundService");
const OptionsWalletLedgerService = require("../../services/coinswitchOptions/OptionsWalletLedgerService");
const { present } = require("../../services/coinswitchOptions/currency");

/**
 * Moves funds between the Platinx main wallet (INR) and the options wallet.
 * Amounts in and out are INR; CoinSwitch is sent USDT at the fixed conversion rate.
 */
class OptionsFundController {
  constructor() {
    this.optionsFundService = new OptionsFundService();
    this.optionsWalletLedgerService = new OptionsWalletLedgerService();
  }

  // POST /api/options/wallet/deposit  { amount }  (INR, minimum CS_OPTIONS_MIN_FUND_IN_INR)
  FundIn = catchAsync(async (req, res) => {
    const result = await this.optionsFundService.FundIn(req.optionsSubAccount, req.body.amount);
    respond(res, "Funds moved to options wallet", result);
  });

  // POST /api/options/wallet/withdraw  { amount }  (INR, no minimum or maximum)
  FundOut = catchAsync(async (req, res) => {
    const result = await this.optionsFundService.FundOut(req.optionsSubAccount, req.body.amount);
    respond(res, "Funds moved to main wallet", result);
  });

  // GET /api/options/wallet/transactions?type=&status=&page=&limit=
  GetFundHistory = catchAsync(async (req, res) => {
    const result = await this.optionsFundService.GetFundHistory(req.optionsSubAccount, req.query);
    respond(res, "Options transactions", { ...result, items: present.list(present.transaction, result.items) });
  });

  // GET /api/options/wallet/ledger?event=&page=&limit=
  GetWalletLedger = catchAsync(async (req, res) => {
    const result = await this.optionsWalletLedgerService.GetLedger(req.optionsSubAccount, req.query);
    respond(res, "Options wallet ledger", result);
  });
}

module.exports = OptionsFundController;
