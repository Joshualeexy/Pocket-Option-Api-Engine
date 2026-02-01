# 🚀 Pocket-Option-Api-Engine

**Pocket-Option-Api-Engine** is a lightweight, high-performance Node.js library for programmatic trading on Pocket Option. It bridges the gap between your custom strategies and platform execution by hooking directly into the WebSocket layer.

Unlike traditional bots, this is a **pure execution engine**. It doesn't make decisions; it simply provides a robust `placeTrade()` API that you can call from your own scripts, AI models, or web backends.

---

## 🏗️ Core Features

- **⚡ Zero-Latency Execution**: Bypasses the UI to send trade instructions directly via WebSocket.
- **🛡️ Deterministic Settlement**: Uses `MutationObserver` to track trade results (Win/Loss) with 100% accuracy, even on "Instant" execution types.
- **🌍 Universal Support**: Works blindly with both Demo and Real accounts (configurable).
- **🔌 WebSocket Interception**: Automatically grabs the active trading socket, so you don't need to manage authentication tokens manually.

---

## 📦 Installation

This project is designed to be dropped into your existing Node.js workspace.

1.  **Install Dependencies**:
    ```bash
    npm install
    # or
    npm install playwright
    ```

2.  **Configuration**:
    - Manage your account settings in `config.js`.
    - Ensure your `cookies.json` is present in the root directory (exported from your browser).

---

## 💻 Usage Example

Here is how to use the engine in your own script:

```javascript
const engine = require("./execute");

async function main() {
    try {
        // 1. Initialize the browser and connection
        console.log("Initializing engine...");
        await engine.startBrowser();
        
        // 2. Check Balance
        const balance = await engine.getBalance();
        console.log(`Active Balance: ${balance.formatted}`);

        // 3. Execute a Trade
        // Signature: placeTrade(Asset, Direction, Amount, TimeInSeconds)
        console.log("Placing trade...");
        const trade = await engine.placeTrade("EURUSD_otc", "call", 1000, 30);
        
        console.log(`Trade Sent! ID: ${trade.requestId}`);

        // 4. Wait for the outcome (Optional but recommended)
        const result = await engine.waitForResult();
        
        if (result) {
            console.log(`Outcome: ${result.result} (${result.profit})`);
        } else {
            console.log("Trade timed out or result missed.");
        }

    } catch (error) {
        console.error("Execution Error:", error);
    } finally {
        // 5. Cleanup
        await engine.cleanup();
    }
}

main();
```

---

## 🔧 API Reference

### `engine.startBrowser()`
Launches a headless Chromium instance, navigates to the platform, and waits for the trading WebSocket to become active.

### `engine.placeTrade(asset, direction, amount, time)`
Sends a trade command.
- **asset**: `String` (e.g., `"BTC_otc"`, `"EURUSD"`)
- **direction**: `String` (`"call"` or `"put"`)
- **amount**: `Number` (Investment amount)
- **time**: `Number` (Expiration in seconds, e.g., `5`, `60`, `300`)

### `engine.waitForResult(timeoutMs)`
Returns a `Promise` that resolves when the platform displays a result notification for the most recent trade. Returns trade data (`profit`, `isWin`) or `null` if timed out.

### `engine.getBalance()`
Scrapes the current account (Real/Demo) balance. Returns an object with `currency`, `value`, and `formatted` string.

---

## 🔒 Security Note
This tool uses your personal browser cookies to authenticate. 
- **NEVER** commit `cookies.json` to GitHub or share it with anyone.
- **ALWAYS** treat this API with the same security precautions as your account credentials.

---

## ⚠️ Disclaimer
**Educational Use Only.** The authors accept no liability for losses incurred through the use of this software.
