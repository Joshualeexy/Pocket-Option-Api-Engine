/**
 * Injects a MutationObserver into the page to monitor the closed trades list.
 * When a NEW trade result appears (not historical), it stores the result
 * in window.__LAST_TRADE_RESULT__ for retrieval.
 * 
 * KEY LOGIC:
 * - WIN: finalValue has "price-up" class with actual amount (e.g., ₦2,685)
 * - LOSS: finalValue is ₦0 (settled loss)
 * - PENDING: ₦0 but just placed, waiting for result
 * 
 * We only capture the FIRST NEW trade that appears at the TOP of the list after observer starts.
 */

async function injectObserver(page) {
    await page.evaluate(() => {
        if (window.__TRADE_OBSERVER_ACTIVE__) {
            console.log("⚠️ Observer already active");
            return;
        }

        window.__TRADE_OBSERVER_ACTIVE__ = true;
        window.__LAST_TRADE_RESULT__ = null;
        window.__OBSERVER_START_TIME__ = Date.now();
        window.__PENDING_TRADES__ = new Set(); // Track trades that are added as 0

        /**
         * Extracts trade data from a trade item element
         */
        function extractTradeData(tradeElement) {
            try {
                const firstRow = tradeElement.querySelector(".item-row");
                if (!firstRow) return null;

                // Extract asset name (e.g., "EUR/USD OTC")
                const assetLink = firstRow.querySelector("a");
                const asset = assetLink ? assetLink.textContent.trim() : "";

                // Extract profit percentage (e.g., "+92%")
                const profitSpan = firstRow.querySelector(".price-up, .price-down");
                const profitPercent = profitSpan ? profitSpan.textContent.trim() : null;

                // Extract time (e.g., "12:02")
                const timeDiv = firstRow.querySelectorAll("div")[1];
                const time = timeDiv ? timeDiv.textContent.trim() : null;

                // Extract amount, final value, and profit from second row
                const secondRow = tradeElement.querySelectorAll(".item-row")[1];
                if (!secondRow) return null;

                const cells = secondRow.querySelectorAll("div");

                // Direction and Amount
                const amountCell = cells[0];
                const amountText = amountCell ? amountCell.textContent.trim() : "";
                const hasUpArrow = amountCell?.querySelector(".fa-arrow-up");
                const hasDownArrow = amountCell?.querySelector(".fa-arrow-down");
                const direction = hasUpArrow ? "call" : (hasDownArrow ? "put" : "unknown");
                const amount = amountText.match(/[^\d\s]+[\d,]+/)?.[0] || null;

                // Final value (middle cell)
                const finalValueCell = cells[1];
                const finalValueText = finalValueCell ? finalValueCell.textContent.trim() : "";
                const finalValue = finalValueText.match(/[^\d\s]+[\d,]+/)?.[0] || "0";
                const hasPriceUpClass = finalValueCell?.classList.contains("price-up");

                // Profit/Loss (right cell)
                const profitCell = cells[2];
                const profitText = profitCell ? profitCell.textContent.trim() : "";
                const profit = profitText.match(/[+\-]?[^\d\s]+[\d,]+/)?.[0] || "0";
                const hasProfitUpClass = profitCell?.classList.contains("price-up");

                return {
                    asset,
                    profitPercent,
                    time,
                    direction,
                    amount,
                    finalValue,
                    profit,
                    hasPriceUpClass,
                    hasProfitUpClass,
                };
            } catch (err) {
                console.error("❌ Error extracting trade data:", err);
                return null;
            }
        }

        /**
         * Utility to check if an amount string represents zero (agnostic of currency symbol)
         */
        function isZeroAmount(amountStr) {
            if (!amountStr) return true;
            // Remove everything that isn't a digit
            const numeric = amountStr.replace(/[^\d]/g, '');
            return numeric === '0' || numeric === '';
        }

        /**
         * Check if this trade is COMPLETED (has final result)
         * 
         * RULES:
         * - WIN: finalValue has price-up class AND is not zero
         * - LOSS: finalValue is zero (both middle and right cells are 0)
         * - PENDING: Just placed, shows 0 but hasn't settled yet
         * 
         * The key is we only capture trades that appear AFTER the observer starts.
         */
        function isCompletedTrade(tradeData) {
            if (!tradeData) return false;

            // WIN: Has actual profit with color class
            if (tradeData.hasPriceUpClass && !isZeroAmount(tradeData.finalValue)) {
                return true;
            }

            // LOSS: Final value is zero (settled as loss)
            // We can't distinguish pending from loss by value alone,
            // so we rely on capturing only NEW trades via mutation observer
            if (isZeroAmount(tradeData.finalValue) && isZeroAmount(tradeData.profit)) {
                return true;
            }

            return false;
        }

        /**
         * Determine win/loss status
         */
        function getTradeResult(tradeData) {
            if (!tradeData) return null;

            const isWin = tradeData.hasPriceUpClass && !isZeroAmount(tradeData.finalValue);

            const isLoss = !isWin;

            return {
                asset: tradeData.asset,
                direction: tradeData.direction,
                amount: tradeData.amount,
                time: tradeData.time,
                profitPercent: tradeData.profitPercent,
                finalValue: tradeData.finalValue,
                profit: tradeData.profit,
                isWin,
                isLoss,
                result: isWin ? "WIN" : "LOSS",
                timestamp: new Date().toISOString()
            };
        }

        /**
         * Main observer callback
         * Only captures the FIRST new trade that appears after observer starts
         */
        const observer = new MutationObserver((mutations) => {
            // Only search for a result if the slot is empty
            if (window.__LAST_TRADE_RESULT__ !== null) {
                return;
            }

            for (const mutation of mutations) {
                // Only care about NEW nodes being added (new trades appearing at top)
                if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType !== 1) continue;

                        // Check if this is a trade item
                        if (node.classList && node.classList.contains("deals-list__item")) {
                            const tradeData = extractTradeData(node);

                            if (tradeData) {
                                console.log("📊 Trade data:", JSON.stringify(tradeData, null, 2));

                                if (isCompletedTrade(tradeData)) {
                                    const result = getTradeResult(tradeData);

                                    // If we have a result (Win or Loss), capture it immediately.
                                    // We don't wait for updates on 'Instant' platforms.
                                    console.log(`🎯 Trade captured on addition: ${result.result} (${result.finalValue})`);
                                    window.__LAST_TRADE_RESULT__ = result;
                                    return;
                                } else {
                                    console.log("⏳ Trade detected but not completed yet (pending)");
                                    // Still track it just in case it's a slow platform
                                    window.__PENDING_TRADES__.add(node);
                                }
                            }
                        }
                    }
                }

                // Also watch for UPDATES to existing trades (backup for non-instant results)
                if (mutation.type === "characterData" ||
                    mutation.type === "attributes" ||
                    (mutation.type === "childList" && mutation.target.closest)) {

                    const tradeItem = mutation.target.closest?.(".deals-list__item");

                    if (tradeItem) {
                        const tradeData = extractTradeData(tradeItem);

                        if (tradeData && isCompletedTrade(tradeData)) {
                            const result = getTradeResult(tradeData);

                            // Check if this is the first (newest) trade
                            const isNewest = document.querySelector(".deals-list__item") === tradeItem;

                            if (isNewest) {
                                console.log(`🔄 Trade updated and captured: ${result.result} (${result.finalValue})`);
                                window.__LAST_TRADE_RESULT__ = result;
                                window.__PENDING_TRADES__.delete(tradeItem);
                                return;
                            }
                        }
                    }
                }
            }
        });

        // Find the trades list container
        const tradesList = document.querySelector(".deals-list");

        if (!tradesList) {
            console.error("❌ Could not find .deals-list container");
            return;
        }

        // Start observing
        observer.observe(tradesList, {
            childList: true,      // Watch for added/removed children
            subtree: true,        // Watch all descendants
            characterData: true,  // Watch for text changes
            attributes: true,     // Watch for status changes (classes)
        });

        console.log("✅ Trade observer initialized - waiting for NEW trade result");
    });
}

module.exports = injectObserver;