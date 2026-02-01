const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const injectObserver = require("./observer");
const getBalanceHelper = require("./getBalance");
const config = require("./config");

/* ------------------------------------------------------------------ */
/* CONFIG */
/* ------------------------------------------------------------------ */

const TARGET_URL = config.urls[config.accountType] || config.urls.demo;
const COOKIES_FILE = path.join(__dirname, config.COOKIES_FILE);

const WS_WAIT_TIMEOUT = config.browser.wsWaitTimeout;
const MAX_RECONNECT_ATTEMPTS = config.browser.maxReconnectAttempts;
const RECONNECT_DELAY = config.browser.reconnectDelay;

/* ------------------------------------------------------------------ */
/* STATE */
/* ------------------------------------------------------------------ */

let browser = null;
let context = null;
let page = null;
let reconnectAttempts = 0;

/* ------------------------------------------------------------------ */
/* HELPERS */
/* ------------------------------------------------------------------ */

function normalizeCookies(rawCookies = []) {
    return rawCookies.map(c => {
        const cookie = {
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path || "/",
            secure: !!c.secure,
        };

        if (typeof c.expirationDate === "number") {
            cookie.expires = Math.floor(c.expirationDate);
        }

        if (typeof c.httpOnly === "boolean") {
            cookie.httpOnly = c.httpOnly;
        }

        if (c.sameSite) {
            const v = String(c.sameSite).toLowerCase();
            if (v === "lax") cookie.sameSite = "Lax";
            if (v === "strict") cookie.sameSite = "Strict";
            if (v === "none") cookie.sameSite = "None";
        }

        return cookie;
    });
}

function validateTradeParams(asset, direction, amount, time) {
    // Validate asset (alphanumeric and common symbols only)
    if (!/^[A-Z0-9_\-\/]+$/i.test(asset)) {
        throw new Error("Invalid asset name");
    }

    // Validate direction
    if (!["call", "put"].includes(direction.toLowerCase())) {
        throw new Error("Invalid direction - must be 'call' or 'put'");
    }

    // Validate amount (positive number)
    if (typeof amount !== "number" || amount <= 0) {
        throw new Error("Invalid amount - must be positive number");
    }

    // Validate time (positive integer in seconds)
    if (!Number.isInteger(time) || time <= 0) {
        throw new Error("Invalid time - must be positive integer");
    }

    return true;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* BROWSER */
/* ------------------------------------------------------------------ */

async function startBrowser() {
    if (page) return page;

    if (!fs.existsSync(COOKIES_FILE)) {
        throw new Error("cookies.json not found");
    }

    browser = await chromium.launch({
        headless: config.browser.headless,
        args: [
            '--disable-features=NetworkService',
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding'
        ]
    });
    context = await browser.newContext();

    const raw = JSON.parse(fs.readFileSync(COOKIES_FILE, "utf8"));
    const cookies = normalizeCookies(raw.cookies || []);
    await context.addCookies(cookies);

    page = await context.newPage();

    /* ---------------- WebSocket Interception ---------------- */

    await page.addInitScript(() => {
        if (window.__WS_HOOKED__) return;
        window.__WS_HOOKED__ = true;

        window.__TRADING_WS__ = null;
        window.__WS_CONNECTION_COUNT__ = 0;
        window.__WS_TRACKED__ = new Map();

        const OriginalWebSocket = window.WebSocket;

        window.WebSocket = function (url, protocols) {
            const ws = new OriginalWebSocket(url, protocols);

            if (/\.po\.market/.test(url)) {
                const connectionId = ++window.__WS_CONNECTION_COUNT__;
                const region = url.match(/api-([\w-]+)\.po\.market/)?.[1] || 'unknown';

                console.log(`🔌 WebSocket #${connectionId} [${region}] created`);

                window.__WS_TRACKED__.set(ws, {
                    id: connectionId,
                    region: region,
                    url: url,
                    createdAt: Date.now()
                });

                ws.addEventListener("open", () => {
                    const info = window.__WS_TRACKED__.get(ws);
                    console.log(`✅ WebSocket #${info.id} [${info.region}] CONNECTED`);

                    // Only set as active if no other is active
                    if (!window.__TRADING_WS__ || window.__TRADING_WS__.readyState !== 1) {
                        window.__TRADING_WS__ = ws;
                        console.log(`🎯 WebSocket #${info.id} [${info.region}] SET AS ACTIVE`);
                    } else {
                        console.log(`⚠️ WebSocket #${info.id} [${info.region}] IGNORED (another active)`);
                    }
                });

                ws.addEventListener("message", (event) => {
                    const data = event.data;
                    const info = window.__WS_TRACKED__.get(ws);

                    // Log Socket.io messages for debugging (only for active WS)
                    if (ws === window.__TRADING_WS__) {
                        // Socket.io ping/pong: "2" = ping, "3" = pong
                        if (data === "2") {
                            console.log(`💓 Server ping received #${info?.id || '?'}`);
                        } else if (data === "3") {
                            console.log(`💓 Pong sent #${info?.id || '?'}`);
                        }
                    }
                });

                ws.addEventListener("error", (error) => {
                    const info = window.__WS_TRACKED__.get(ws);
                    // Only log errors for active WS
                    if (ws === window.__TRADING_WS__) {
                        console.error(`❌ WebSocket #${info?.id || '?'} [${info?.region || '?'}] ERROR`);
                    }
                });

                ws.addEventListener("close", (event) => {
                    const info = window.__WS_TRACKED__.get(ws);

                    // Only log if it was the active WS
                    if (ws === window.__TRADING_WS__) {
                        console.error(`⚠️ WebSocket #${info?.id || '?'} [${info?.region || '?'}] CLOSED - Code: ${event.code}, Reason: ${event.reason || 'None'}`);
                        window.__TRADING_WS__ = null;
                    }

                    // Clean up tracking
                    window.__WS_TRACKED__.delete(ws);
                });
            }

            return ws;
        };

        Object.setPrototypeOf(window.WebSocket, OriginalWebSocket);
        window.WebSocket.prototype = OriginalWebSocket.prototype;
    });

    /* ---------------- Keep Page Active ---------------- */

    await page.addInitScript(() => {
        // Prevent idle/sleep optimizations
        setInterval(() => {
            if (document.body) {
                document.body.setAttribute('data-keepalive', Date.now());
            }
        }, 10000);
    });

    /* ---------------- Console Relay ---------------- */

    page.on("console", msg => {
        const text = msg.text();
        // Only log important WebSocket events
        if (text.includes("🎯") || text.includes("⚠️") || text.includes("SET AS ACTIVE") ||
            text.includes("CLOSED") || text.includes("✅ Trade observer")) {
            console.log("PAGE:", text);
        }
    });

    /* ---------------- Navigation ---------------- */

    console.log("🌐 Navigating to", TARGET_URL);
    await page.goto(TARGET_URL, { waitUntil: "domcontentloaded" });

    console.log("⏳ Waiting for trading WebSocket (platform tries multiple regions)...");

    // Wait for ANY WebSocket to connect successfully
    await page.waitForFunction(
        () => window.__TRADING_WS__ !== null && window.__TRADING_WS__.readyState === 1,
        [],
        { timeout: WS_WAIT_TIMEOUT }
    );

    const activeRegion = await page.evaluate(() => {
        const ws = window.__TRADING_WS__;
        const info = window.__WS_TRACKED__.get(ws);
        return info?.region || 'unknown';
    });

    console.log(`✅ Trading WebSocket connected to region: ${activeRegion}`);

    // Wait for deals list to appear
    console.log("⏳ Waiting for deals list...");
    await page.waitForSelector('.scrollbar-container.deals-list', {
        state: 'visible',
        timeout: 60000
    });
    console.log("Deals list loaded");

    // Inject the observer AFTER page is ready
    await injectObserver(page);
    console.log("✅ Trade observer active");

    // Reset reconnect counter on successful startup
    reconnectAttempts = 0;

    return page;
}

/* ------------------------------------------------------------------ */
/* WEBSOCKET HEALTH CHECK */
/* ------------------------------------------------------------------ */

async function ensureWebSocketReady() {
    if (!page) {
        throw new Error("Browser not initialized");
    }

    const isReady = await page.evaluate(() => {
        return window.__TRADING_WS__ !== null &&
            window.__TRADING_WS__.readyState === 1;
    });

    if (!isReady) {
        reconnectAttempts++;

        if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
            throw new Error(`WebSocket reconnection failed after ${MAX_RECONNECT_ATTEMPTS} attempts`);
        }

        console.log(`⚠️ WebSocket not ready (attempt ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}), refreshing page...`);

        // Add delay before retry
        if (reconnectAttempts > 1) {
            await delay(RECONNECT_DELAY * reconnectAttempts);
        }

        await page.reload({ waitUntil: "domcontentloaded" });

        // Wait for WebSocket with proper readyState check
        await page.waitForFunction(
            () => window.__TRADING_WS__ !== null && window.__TRADING_WS__.readyState === 1,
            [],
            { timeout: WS_WAIT_TIMEOUT }
        );

        // Wait for deals list after reload
        await page.waitForSelector('.scrollbar-container.deals-list', {
            state: 'visible',
            timeout: 30000
        });

        // Re-inject observer after reload
        await injectObserver(page);
        console.log("✅ WebSocket reconnected!");

        // Reset counter on successful reconnect
        reconnectAttempts = 0;
    }
}

/* ------------------------------------------------------------------ */
/* TRADING */
/* ------------------------------------------------------------------ */

async function placeTrade(asset, direction, amount, time) {
    if (!page) {
        throw new Error("Browser not initialized");
    }

    // Validate inputs before proceeding
    validateTradeParams(asset, direction, amount, time);

    // Ensure WebSocket is ready before placing trade
    await ensureWebSocketReady();

    const isDemo = config.accountType === "demo" ? 1 : 0;

    return page.evaluate(
        ({ asset, direction, amount, time, isDemo }) => {
            const ws = window.__TRADING_WS__;

            if (!ws || ws.readyState !== 1) {
                throw new Error("Trading WebSocket not connected");
            }

            // Check buffer
            if (ws.bufferedAmount > 1024) {
                throw new Error("Trading WebSocket buffer overflow");
            }

            // Safely construct JSON payload
            const orderData = {
                asset: asset,
                amount: amount,
                action: direction,
                isDemo: isDemo,
                tournamentId: 0,
                requestId: String(Date.now()),
                optionType: 100,
                time: time
            };

            const payload = `42["openOrder",${JSON.stringify(orderData)}]`;

            ws.send(payload);
            console.log("🚀 Trade placed:", payload);

            return { success: true, requestId: orderData.requestId };
        },
        { asset, direction, amount, time, isDemo }
    );
}

/* ------------------------------------------------------------------ */
/* RESULT WAITING */
/* ------------------------------------------------------------------ */

async function waitForResult(timeoutMs = 70000) {
    if (!page) {
        throw new Error("Browser not initialized");
    }

    console.log("⏳ Waiting for trade result...");

    // Clear any previous result and pending tracking
    await page.evaluate(() => {
        window.__LAST_TRADE_RESULT__ = null;
        if (window.__PENDING_TRADES__) {
            window.__PENDING_TRADES__.clear();
        }
    });

    try {
        // Wait for the result to appear
        await page.waitForFunction(
            () => window.__LAST_TRADE_RESULT__ !== null,
            [],
            { timeout: timeoutMs }
        );

        // Retrieve the result
        const result = await page.evaluate(() => {
            const data = window.__LAST_TRADE_RESULT__;
            window.__LAST_TRADE_RESULT__ = null; // Clear after reading
            return data;
        });

        return result;
    } catch (err) {
        if (err.message.includes("timeout")) {
            console.error(`⏱️ Timeout waiting for trade result (${timeoutMs}ms)`);
            return null;
        }
        throw err;
    }
}

/* ------------------------------------------------------------------ */
/* ACCOUNT INFO */
/* ------------------------------------------------------------------ */

async function getBalance() {
    if (!page) {
        throw new Error("Browser not initialized");
    }
    return await getBalanceHelper(page);
}

/* ------------------------------------------------------------------ */
/* CLEANUP */
/* ------------------------------------------------------------------ */

async function cleanup() {
    console.log("🧹 Cleaning up browser resources...");

    try {
        // Close page
        if (page) {
            await page.close().catch(() => { });
            page = null;
        }

        // Close context
        if (context) {
            await context.close().catch(() => { });
            context = null;
        }

        // Close browser
        if (browser) {
            await browser.close().catch(() => { });
            browser = null;
        }

        console.log("✅ Cleanup complete");
    } catch (err) {
        console.error("⚠️ Cleanup error:", err.message);
    }
}

// Handle process termination
process.on("SIGINT", async () => {
    console.log("\n🛑 Received SIGINT, shutting down...");
    await cleanup();
    process.exit(0);
});

process.on("SIGTERM", async () => {
    console.log("\n🛑 Received SIGTERM, shutting down...");
    await cleanup();
    process.exit(0);
});

process.on("uncaughtException", async (err) => {
    console.error("💥 Uncaught exception:", err);
    await cleanup();
    process.exit(1);
});

module.exports = {
    startBrowser,
    placeTrade,
    waitForResult,
    getBalance,
    cleanup,
};