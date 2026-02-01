/**
 * Scrapes the current balance from the Pocket Option UI.
 * Works for both Demo and Real accounts by detecting the active balance block.
 */

async function getBalance(page) {
    return await page.evaluate(() => {
        const block = document.querySelector('.balance-info-block');
        if (!block) return null;

        // Extract Label (e.g., "QT Real" or "QT Demo")
        const label = block.querySelector('.balance-info-block__label')?.textContent.trim() || 'Unknown';

        // Extract Currency (e.g., "NGN" or "USD")
        const currency = block.querySelector('.balance-info-block__currency')?.textContent.trim() || '';

        // Extract Balance Value
        // We look for the span with 'js-hd' - it usually holds the data
        const balanceSpan = block.querySelector('.balance-info-block__balance .js-hd');

        if (!balanceSpan) return null;

        // Use data-hd-show if available (it has the unmasked value)
        const rawValue = balanceSpan.getAttribute('data-hd-show') || balanceSpan.textContent;

        // Clean the string (remove commas and currency symbols) to get a float
        const numericValue = parseFloat(rawValue.replace(/[^\d.]/g, ''));

        return {
            type: label.toLowerCase().includes('demo') ? 'demo' : 'real',
            label: label,
            currency: currency,
            value: numericValue,
            formatted: `${currency} ${rawValue}`.trim(),
            timestamp: new Date().toISOString()
        };
    });
}

module.exports = getBalance;
