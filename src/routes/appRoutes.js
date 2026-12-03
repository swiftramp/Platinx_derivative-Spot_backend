const express = require("express");

const coinswitchRoutes = require("./coinswitchRoutes");
const pi42Routes = require("./pi42Routes");
const coinswitchOptionsRoutes = require("./coinswitchOptionsRoutes");
const coinswitchOptionsAdminRoutes = require("./coinswitchOptionsAdminRoutes");


exports.appRoutes = (app) => {
  app.use("/public", express.static("public"));

  //coinswitch routes
  // app.use("/api/coinswitch", coinswitchRoutes);
  // app.use("/api/pi42", pi42Routes);
  app.use("/api/spot", coinswitchRoutes);
  app.use("/api/fno", pi42Routes);

  // coinswitch options (B2B subaccounts)
  app.use("/api/options", coinswitchOptionsRoutes);
  app.use("/api/admin/options", coinswitchOptionsAdminRoutes);
};
