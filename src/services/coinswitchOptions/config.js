// services/coinswitchOptions/config.js
// Central config for the CoinSwitch Options (B2B master/subaccount) integration.
// Everything is read lazily so that dotenv has loaded before first use.

const bool = (v, def) => {
  if (v === undefined || v === null || v === "") return def;
  return String(v).toLowerCase() === "true";
};

const config = {
  // CoinSwitch DMA host. B2B master paths are under /dma/api/v1, trading paths under /v5.
  get baseUrl() {
    return process.env.CS_OPTIONS_BASE_URL || process.env.BASE_URL_DMA || "https://dma.coinswitch.co";
  },
  b2bPrefix: "/dma/api/v1",

  // Master account credentials (Ed25519). Only these may call /master/* endpoints.
  get masterApiKey() {
    return process.env.CS_OPTIONS_MASTER_API_KEY;
  },
  get masterApiSecret() {
    return process.env.CS_OPTIONS_MASTER_API_SECRET;
  },

  // Platinx "main book" CoinSwitch key, needed only for /funds/transfer/master-account.
  // Defaults to the Platinx CoinSwitch account already used for spot/futures (API_KEY / API_SECRET)
  get mainBookApiKey() {
    return process.env.CS_OPTIONS_MAIN_BOOK_API_KEY || process.env.API_KEY;
  },
  get mainBookApiSecret() {
    return process.env.CS_OPTIONS_MAIN_BOOK_API_SECRET || process.env.API_SECRET;
  },
  // subaccount_id of the MASTER account (the "is_master" entry of GET /master/subaccounts).
  // Auto-discovered when empty.
  get masterSubaccountId() {
    return process.env.CS_OPTIONS_MASTER_SUBACCOUNT_ID;
  },
  get mainBookCustodyWalletId() {
    return process.env.CS_OPTIONS_MAIN_BOOK_CUSTODY_WALLET_ID;
  },

  // 32-byte hex key used to encrypt subaccount api secrets at rest (AES-256-GCM).
  get credentialsEncKey() {
    return process.env.CS_OPTIONS_CREDENTIALS_ENC_KEY;
  },

  // SAFETY: when true (the default) no request is sent to CoinSwitch. The service builds and
  // signs the request and returns it as a "dry run" result instead. Set to "false" to go live.
  get dryRun() {
    return bool(process.env.CS_OPTIONS_DRY_RUN, true);
  },

  // Include "?query" in the signed path for B2B master GETs (set "false" to follow the PDF literally)
  get signQueryInMasterPath() {
    return bool(process.env.CS_OPTIONS_SIGN_QUERY, true);
  },

  // Trading API category for options (Bybit v5 compatible API).
  get category() {
    return process.env.CS_OPTIONS_CATEGORY || "option";
  },

  // NATS private stream (order/trade updates per subaccount)
  get natsEnabled() {
    return bool(process.env.CS_OPTIONS_NATS_ENABLED, false);
  },
  get natsWsUrl() {
    return process.env.CS_OPTIONS_NATS_WS_URL;
  },

  // REST order sync, the fallback for NATS. Milliseconds between runs; 0 turns it off.
  get orderPollMs() {
    const ms = Number(process.env.CS_OPTIONS_ORDER_POLL_MS || 60000);
    if (!Number.isFinite(ms)) return 60000;
    return ms <= 0 ? 0 : Math.max(ms, 5000);
  },

  // Websocket server that pushes options updates to Platinx users
  get userSocketEnabled() {
    return bool(process.env.CS_OPTIONS_USER_SOCKET_ENABLED, false);
  },
  get userSocketPort() {
    return Number(process.env.CS_OPTIONS_USER_SOCKET_PORT || 3536);
  },

  // Platinx main wallet (INR) endpoints used to move funds into/out of the options subaccount
  get mainWalletBaseUrl() {
    return process.env.MAIN_WALLET_BASE_URL;
  },
  get mainWalletDebitPath() {
    return process.env.CS_OPTIONS_MAIN_WALLET_DEBIT_PATH || "/optionsDepositFromMainWallet";
  },
  get mainWalletCreditPath() {
    return process.env.CS_OPTIONS_MAIN_WALLET_CREDIT_PATH || "/optionsWithdrawToMainWallet";
  },
  get platinxClientSecret() {
    return process.env.PLATINX_CLIENT_SECRET;
  },

  // Smallest INR amount a user may move from the main wallet into the options wallet
  get minFundInInr() {
    return Number(process.env.CS_OPTIONS_MIN_FUND_IN_INR || 104);
  },

  // Coin supported by the B2B transfer APIs
  coin: "USDT",

  requestTimeoutMs: 15000,
};

module.exports = config;
