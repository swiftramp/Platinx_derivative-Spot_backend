// services/coinswitchOptions/OptionsWalletLedgerService.js
// Keeps a row-by-row log of the options wallet balance in USDT and in INR (USDT x conversion rate).
//
// Each row continues from the previous one: balanceBefore of a row is balanceAfter of the last.
// The running balance lives on OptionsWallet.ledgerBalanceUsdt and is moved with a single atomic
// update, so concurrent fund transfers and balance syncs cannot read the same "before" value.

const Decimal = require("decimal.js");
const mongoose = require("mongoose");
const { OptionsWallet, OptionsWalletLedger } = require("../../models/coinswitchOptionsModels");
const config = require("./config");
const currency = require("./currency");

const toDecimal128 = (value) => mongoose.Types.Decimal128.fromString(new Decimal(value).toFixed());

class OptionsWalletLedgerService {
  /**
   * USDT added to the options wallet by a fund in.
   * @param {object} sub          OptionsSubAccount
   * @param {object} transaction  OptionsTransaction
   */
  async RecordFundIn(sub, transaction) {
    return this.RecordChange(sub, "FUND_IN", transaction.amountUsdt, transaction._id);
  }

  /**
   * USDT taken out of the options wallet by a fund out.
   */
  async RecordFundOut(sub, transaction) {
    return this.RecordChange(sub, "FUND_OUT", new Decimal(transaction.amountUsdt).neg(), transaction._id);
  }

  /**
   * USDT returned to the options wallet after a failed fund out.
   */
  async RecordRollback(sub, transaction) {
    return this.RecordChange(sub, "ROLLBACK", transaction.amountUsdt, transaction._id);
  }

  /**
   * Balance reported by CoinSwitch. Logs the difference from the last ledger balance
   * (trading P&L, fees, settlements); writes nothing when the balance has not moved.
   * @param {object} sub
   * @param {string} reportedUsdt  walletBalance from the CoinSwitch balance API
   */
  async RecordSync(sub, reportedUsdt) {
    const previous = await OptionsWallet.findOneAndUpdate(
      { subAccount: sub._id, asset: config.coin },
      { $set: { ledgerBalanceUsdt: toDecimal128(reportedUsdt) }, $setOnInsert: { user: sub.user } },
      { upsert: true, new: false }
    );

    const before = new Decimal(previous?.ledgerBalanceUsdt || 0);
    const after = new Decimal(reportedUsdt || 0);
    if (before.eq(after)) return null;

    return this.WriteRow(sub, {
      event: "BALANCE_SYNC",
      source: "COINSWITCH_SYNC",
      before,
      after,
    });
  }

  async RecordChange(sub, event, changeUsdt, referenceId) {
    const change = new Decimal(changeUsdt);
    const wallet = await OptionsWallet.findOneAndUpdate(
      { subAccount: sub._id, asset: config.coin },
      { $inc: { ledgerBalanceUsdt: toDecimal128(change) }, $setOnInsert: { user: sub.user } },
      { upsert: true, new: true }
    );

    const after = new Decimal(wallet.ledgerBalanceUsdt);
    return this.WriteRow(sub, {
      event,
      source: "FUND_SERVICE",
      referenceId: String(referenceId),
      before: after.minus(change),
      after,
    });
  }

  async WriteRow(sub, { event, source, referenceId, before, after }) {
    const change = after.minus(before);
    return OptionsWalletLedger.create({
      subAccount: sub._id,
      user: sub.user,
      event,
      source,
      referenceId,
      changeUsdt: change.toFixed(),
      changeInr: currency.usdtToInr(change.toFixed()),
      balanceBeforeUsdt: before.toFixed(),
      balanceAfterUsdt: after.toFixed(),
      balanceBeforeInr: currency.usdtToInr(before.toFixed()),
      balanceAfterInr: currency.usdtToInr(after.toFixed()),
      conversionRate: currency.getRate().toFixed(),
    });
  }

  async GetLedger(sub, { event, page = 1, limit = 30 }) {
    const query = { subAccount: sub._id };
    if (event) query.event = String(event).toUpperCase();
    const pageSize = Math.min(Number(limit) || 30, 100);
    const pageNo = Math.max(Number(page) || 1, 1);

    const [items, total] = await Promise.all([
      OptionsWalletLedger.find(query)
        .sort({ createdAt: -1 })
        .skip((pageNo - 1) * pageSize)
        .limit(pageSize),
      OptionsWalletLedger.countDocuments(query),
    ]);
    return { items, total, page: pageNo, totalPages: Math.ceil(total / pageSize) };
  }
}

module.exports = OptionsWalletLedgerService;
