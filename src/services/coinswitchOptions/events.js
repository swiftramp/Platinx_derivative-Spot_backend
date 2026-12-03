// services/coinswitchOptions/events.js
// In-process event bus to decouple services (e.g. subaccount creation -> NATS subscribe).
const { EventEmitter } = require("events");

const bus = new EventEmitter();
bus.setMaxListeners(50);

const EVENTS = {
  SUBACCOUNT_READY: "subaccount:ready", // (subAccountDoc)
  SUBACCOUNT_DISABLED: "subaccount:disabled", // (subAccountDoc)
};

module.exports = { bus, EVENTS };
