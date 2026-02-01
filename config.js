
module.exports = {
  // Account settings
  COOKIES_FILE: "cookies.json",
  accountType: "real", // "real" or "demo"

  // Browser & Connection
  browser: {
    headless: true,
    wsWaitTimeout: 60_000,
    maxReconnectAttempts: 3,
    reconnectDelay: 2000,
  },

  urls: {
    demo: "https://pocketoption.com/en/cabinet/demo-quick-high-low/",
    real: "https://pocketoption.com/en/cabinet/quick-high-low/"
  }
};
