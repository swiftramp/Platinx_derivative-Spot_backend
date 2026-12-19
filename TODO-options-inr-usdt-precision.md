# TO-DO: INR ⇄ USDT Precision in Options Fund In / Fund Out

> Status: **Planned, no code changed yet**
> Branch: `1.0.0` · Last related commit: `54a7801` (USDT→INR at env rate 104)
> Area: `src/services/coinswitchOptions/*`

---

## Index

1. [Summary](#1-summary)
2. [How It Works Today](#2-how-it-works-today)
3. [The Problem in Numbers](#3-the-problem-in-numbers)
4. [Root Cause (Code References)](#4-root-cause-code-references)
5. [Everywhere the 2-Decimal Rule Leaks](#5-everywhere-the-2-decimal-rule-leaks)
6. [Target Behaviour](#6-target-behaviour)
7. [Open Questions / Blockers](#7-open-questions--blockers)
8. [Task List (Checklist)](#8-task-list-checklist)
9. [Test Matrix](#9-test-matrix)
10. [Brief of Tasks Further (Next Steps)](#10-brief-of-tasks-further-next-steps)

---

## 1. Summary

Users send and see **INR**; CoinSwitch options move **USDT**. The rate is fixed from env
`CS_OPTIONS_CONVERSION_RATE=104`.

On every fund transfer (main wallet ⇄ options wallet) the **USDT amount is cut down to 2 decimals**
(`TRANSFER_DECIMALS = 2`). At rate 104 the smallest step is `0.01 USDT = ₹1.04`, so any amount that
is not a multiple of ₹1.04 is cut down, and the user moves less than they typed.

| What the user does | Typed | Actually moved | Left behind |
|---|---|---|---|
| Fund in | ₹100.00 | ₹99.84 (0.96 USDT) | ₹0.16 stays in main wallet |
| Fund in | ₹1,000.00 | ₹999.44 (9.61 USDT) | ₹0.56 stays in main wallet |
| Fund out full balance ₹100.00 | ₹100.00 | ₹99.84 | ₹0.16 stuck in options wallet |

- Loss per transfer: anywhere from **₹0.00 to ₹1.03**.
- Nothing is lost in money terms (the remainder stays in the source wallet), but the **visible
  mismatch** between what was typed and what arrived looks like a bug or missing money to the user.
- Fund out of the "full" balance can **never empty** the options wallet: dust below 0.01 USDT stays.
- Wallet INR values are shown **unrounded** (for example `99.999952`) while transfers are 2-decimal,
  so the shown balance and the withdrawable amount don't match.

**Fix direction:** move USDT at higher precision (4–6 decimals, whatever CoinSwitch accepts), keep INR
at 2 decimals, and round INR display values consistently. Remaining difference then drops to
≤ ₹0.01 (practically zero).

---

## 2. How It Works Today

### Fund In (main wallet → options)
```
User enters INR (max 2 dp)
  → amountUsdt = floor2(INR / 104)            // TRANSFER_DECIMALS = 2, ROUND_DOWN
  → amountInr  = ceil2(amountUsdt × 104)       // DEBIT side rounds up
  → main wallet DEBIT amountInr
  → CoinSwitch: main book → master (USDT)
  → CoinSwitch: master → subaccount (USDT)
  → remainderInr = requested − amountInr  (stays in main wallet, not shown to user)
```

### Fund Out (options → main wallet)
```
User enters INR
  → amountUsdt = floor2(INR / 104)
  → amountInr  = floor2(amountUsdt × 104)      // CREDIT side rounds down
  → check available USDT (raw.list[0].totalAvailableBalance)
  → CoinSwitch: subaccount → master → main book
  → main wallet CREDIT amountInr
```

### Display
- `usdtToInr()` returns `USDT × rate` with **no rounding** (all decimals kept).
- Wallet `showPlatinx` (walletBalance, availableBalance, equity, unrealisedPnl) and ledger INR fields
  use this unrounded value.

---

## 3. The Problem in Numbers

Rate = 104 → 1 step = 0.01 USDT = ₹1.04

| Requested INR | INR/104 (exact) | USDT moved (2 dp) | INR moved | Difference |
|---|---|---|---|---|
| 1.00 | 0.009615… | 0.00 | — | **Rejected** ("min ₹1.04") |
| 1.04 | 0.01 | 0.01 | 1.04 | 0.00 |
| 50.00 | 0.480769… | 0.48 | 49.92 | 0.08 |
| 100.00 | 0.961538… | 0.96 | 99.84 | 0.16 |
| 500.00 | 4.807692… | 4.80 | 499.20 | 0.80 |
| 1,000.00 | 9.615384… | 9.61 | 999.44 | 0.56 |
| 10,000.00 | 96.153846… | 96.15 | 9,999.60 | 0.40 |

Same `₹100` at **6 USDT decimals**: `0.961538 USDT × 104 = 99.999952` → INR 2 dp = **₹100.00** (debit, round up)
→ difference ₹0.00 (house absorbs ₹0.000048).

Same `₹100` at **4 USDT decimals**: `0.9615 × 104 = 99.996` → **₹100.00** (debit, round up) /
**₹99.99** (credit, round down) → max difference ₹0.01.

Also: `CS_OPTIONS_MIN_FUND_IN_INR` defaults to ₹1, but with 2 dp the real minimum is ₹1.04, so
₹1.00–₹1.03 passes the first check and then fails with "Amount is too small".

---

## 4. Root Cause (Code References)

| # | File | Line(s) | What |
|---|---|---|---|
| R1 | [currency.js](src/services/coinswitchOptions/currency.js) | `TRANSFER_DECIMALS = 2` | USDT cut to 2 dp on every transfer, **main cause** |
| R2 | [currency.js](src/services/coinswitchOptions/currency.js) | `transferAmounts()` | `ROUND_DOWN` at 2 dp, then INR re-derived from truncated USDT |
| R3 | [currency.js](src/services/coinswitchOptions/currency.js) | `minTransferInr()` | Min = 0.01 × rate = ₹1.04 |
| R4 | [currency.js](src/services/coinswitchOptions/currency.js) | `usdtToInr()` / `fmt()` | INR display not rounded (shows 6+ dp) |
| R5 | [OptionsFundService.js](src/services/coinswitchOptions/OptionsFundService.js) | `CreateTransaction()` | Stores `amountUsdt.toFixed(2)`, would re-truncate even if R1 changes |
| R6 | [OptionsFundService.js](src/services/coinswitchOptions/OptionsFundService.js) | `FundIn` / `FundOut` logs | `amountUsdt.toFixed(2)` in logs |
| R7 | [OptionsFundService.js](src/services/coinswitchOptions/OptionsFundService.js) | `AssertAvailable()` | Withdrawable INR computed via 2 dp USDT, so the error message shows the reduced amount |
| R8 | [OptionsFundService.js](src/services/coinswitchOptions/OptionsFundService.js) | `ToTransferAmounts()` | Error text hard-codes "(0.01 USDT)" |
| R9 | [walletService.js](src/services/coinswitchOptions/walletService.js) | `parseAmount()` | Admin `fundMaster` limited to `TRANSFER_DECIMALS` |
| R10 | [masterService.js](src/services/coinswitchOptions/masterService.js) | `assertAmount()` | `Number(amount)`: float; OK up to ~6 dp but watch precision |
| R11 | [mainWalletClient.js](src/services/coinswitchOptions/mainWalletClient.js) | `call()` | Sends `Number(amountINR)` to main wallet (2 dp INR, OK) |
| R12 | [OptionsWalletLedgerService.js](src/services/coinswitchOptions/OptionsWalletLedgerService.js) | `WriteRow()` | INR ledger columns unrounded |

---

## 5. Everywhere the 2-Decimal Rule Leaks

- **Fund In** → user debited less than typed; remainder silently kept.
- **Fund Out** → user credited less than typed; dust stays in options wallet forever.
- **Fund Out "all"** → impossible to fully drain; balance like `0.001538 USDT (₹0.16)` remains.
- **Insufficient balance message** → shows "Available ₹99.84" while the wallet shows ₹99.999952 / ₹100.
- **Wallet / ledger / portfolio display** → long unrounded INR values, not matching transfer amounts.
- **Response** → `remainderInr` is computed but **not returned** to the client, so the FE can't explain the gap.

---

## 6. Target Behaviour

1. USDT transfer precision = what CoinSwitch accepts (target **6 dp**, fallback **4 dp**), env-driven:
   `CS_OPTIONS_USDT_TRANSFER_DECIMALS`.
2. INR stays at **2 dp**. Debit rounds **up**, credit rounds **down** (house never loses more than a fraction of a paisa).
3. Typed INR ≈ moved INR (difference ≤ ₹0.01; ₹0.00 at 6 dp for normal amounts).
4. All INR values shown to the user rounded to **2 dp** (balances `ROUND_DOWN` so shown ≤ withdrawable).
5. Fund out supports **"withdraw all"** (move full available USDT, credit `floor2(USDT × rate)`).
6. Transfer response includes `requestedInr`, `amountInr`, `remainderInr` so the FE can show any gap.
7. Minimum transfer = `max(CS_OPTIONS_MIN_FUND_IN_INR, minTransferInr())`, one clear error message.

---

## 7. Open Questions / Blockers

| # | Question | Owner | Blocks |
|---|---|---|---|
| Q1 | What decimal precision does CoinSwitch accept on **subaccount transfer** (`TRANSFER_IN/OUT`)? | Backend + CoinSwitch | T1 |
| Q2 | Same for **main book ⇄ master** transfer (`IN/OUT`)? | Backend + CoinSwitch | T1 |
| Q3 | Does CoinSwitch round/truncate silently or reject extra decimals? (compare `response.data.amount` with sent amount) | Backend | T1 |
| Q4 | Should the house absorb sub-paisa rounding, or must it always favour the user? | Product | T2 |
| Q5 | Do we need to clean up existing dust balances in options wallets? | Product / Ops | T9 |

---

## 8. Task List (Checklist)

### Phase A: Verify
- [ ] **T1** Test CoinSwitch transfers with 4 and 6 USDT decimals in dry-run / staging; record what is accepted and what `response.data.amount` returns. (Q1–Q3)

### Phase B: Core fix (`currency.js`)
- [ ] **T2** Replace `TRANSFER_DECIMALS = 2` with env `CS_OPTIONS_USDT_TRANSFER_DECIMALS` (default from T1 result); keep `INR_DECIMALS = 2`.
- [ ] **T3** Update `transferAmounts()` to use the new USDT precision; keep debit-up / credit-down INR rounding.
- [ ] **T4** Update `minTransferInr()` and its error text (no hard-coded "0.01 USDT").
- [ ] **T5** Add `usdtToInrDisplay()` (2 dp, `ROUND_DOWN`) for user-facing INR; keep `usdtToInr()` exact for internal math.

### Phase C: Fund service (`OptionsFundService.js`)
- [ ] **T6** `CreateTransaction()`: store `amountUsdt` with the new precision (not `toFixed(2)`); update log lines.
- [ ] **T7** `AssertAvailable()`: compute withdrawable INR with the new precision; message matches shown balance.
- [ ] **T8** Add **fund out "all"** option (`amount: "ALL"` or `all: true`): move full available USDT.
- [ ] **T9** Return `requestedInr`, `amountInr`, `remainderInr` in the transfer response (`present.transaction`).
- [ ] **T10** Unify min-amount check: `max(config.minFundInInr, minTransferInr())`.

### Phase D: Display / ledger
- [ ] **T11** Wallet `showPlatinx` + `walletService.applyBalancePayload` INR fields → 2 dp display rounding.
- [ ] **T12** Ledger INR columns (`OptionsWalletLedgerService.WriteRow`) → 2 dp.
- [ ] **T13** Portfolio `showPlatinx.refreshPortfolio` INR → decide on 2 dp (Mongo `$round` / `$trunc`).

### Phase E: Safety
- [ ] **T14** `masterService.assertAmount()` / `PreviewFund*`: send amount as a fixed-precision value, not float math (`Decimal.toFixed(n)` then `Number`).
- [ ] **T15** Admin `fundMaster` `parseAmount()`: allow the new USDT precision.
- [ ] **T16** Update file header comments (currency.js, OptionsFundService.js, optionsTransaction model) that say "2 decimals" / "0.01 USDT = ₹1.04".
- [ ] **T17** Add `CS_OPTIONS_USDT_TRANSFER_DECIMALS` to `config.env` and env docs.

### Phase F: Verify & release
- [ ] **T18** Run the test matrix (section 9) on staging.
- [ ] **T19** Reconcile: sum of main-wallet debits/credits vs CoinSwitch USDT × rate for test users.
- [ ] **T20** FE: show 2 dp everywhere; show "₹x kept in wallet" if `remainderInr > 0`; add "Withdraw all".

---

## 9. Test Matrix

| # | Case | Input | Expected (6 dp USDT) |
|---|---|---|---|
| 1 | Fund in round amount | ₹100.00 | debit ₹100.00, USDT 0.961538, remainder ₹0.00 |
| 2 | Fund in odd amount | ₹123.45 | debit ₹123.45, USDT 1.187019 |
| 3 | Fund in minimum | ₹1.00 | accepted (if min env = 1), USDT 0.009615 |
| 4 | Fund in below min | ₹0.50 | rejected with one clear message |
| 5 | Fund in 3 dp INR | ₹10.123 | rejected "at most 2 decimals" |
| 6 | Fund out partial | ₹50.00 | credit ₹50.00 (or ₹49.99 at 4 dp) |
| 7 | Fund out all | ALL | options wallet USDT = 0 after sync |
| 8 | Fund out > available | ₹avail + 1 | rejected, message shows same ₹ as wallet view |
| 9 | Round trip | in ₹100 → out all | main wallet back to start ±₹0.01 |
| 10 | Wallet display | any | every INR field has ≤ 2 dp |
| 11 | Ledger | after 1–9 | INR columns 2 dp; USDT balance continuous |
| 12 | Failure rollback | force step 2/3 failure | refund amount = debited amount exactly |

---

## 10. Brief of Tasks Further (Next Steps)

1. **First:** confirm CoinSwitch USDT transfer precision (T1). Everything else depends on it.
2. **Then:** make USDT precision env-driven and fix `transferAmounts` + `CreateTransaction` (T2–T6). This alone removes the ₹0.16 / ₹0.56-type gaps.
3. **Next:** fix the user-visible side: 2 dp INR display, matching "available" message, remainder in response, "withdraw all" (T7–T13).
4. **Harden:** float-safe amounts to CoinSwitch, admin path, comments, env docs (T14–T17).
5. **Ship:** staging test matrix + reconciliation, then FE changes (T18–T20).

> Estimated effort: backend ~1 day after T1 is answered; FE ~0.5 day; QA ~0.5 day.
> No DB migration needed: old transactions keep their 2 dp values; new ones use the new precision.
