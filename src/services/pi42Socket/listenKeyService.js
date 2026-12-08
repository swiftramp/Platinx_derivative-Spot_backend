// services/pi42Socket/listenKeyService.js
// Listen key REST calls: https://docs.pi42.com/#create-listen-key

const crypto = require("crypto");
const axios = require("axios");
const config = require("./config");

const request = async (method) => {
  const { apiKey, apiSecret } = config;
  if (!apiKey || !apiSecret) {
    throw new Error("PI42_API_KEY and PI42_API_SECRET are required for listen key auth");
  }

  const body = JSON.stringify({ timestamp: Date.now().toString() });
  const signature = crypto.createHmac("sha256", apiSecret).update(body).digest("hex");

  try {
    const { data } = await axios({
      method,
      url: `${config.authBaseUrl}/v1/retail/listen-key`,
      data: body,
      headers: {
        "api-key": apiKey,
        "Content-Type": "application/json",
        signature,
      },
      timeout: 15000,
    });
    return data;
  } catch (err) {
    // Rethrow without the axios request, which holds the api key.
    const reason = err.response?.data?.message || err.message;
    throw new Error(`Pi42 listen key ${method} failed (${err.response?.status ?? "no response"}): ${reason}`);
  }
};

const createListenKey = async () => {
  const data = await request("POST");
  if (!data?.listenKey) throw new Error("Pi42 did not return a listenKey");
  return data.listenKey;
};

const updateListenKey = () => request("PUT");

// Ends the stream for every instance using the same API key.
const deleteListenKey = () => request("DELETE");

module.exports = { createListenKey, updateListenKey, deleteListenKey };
