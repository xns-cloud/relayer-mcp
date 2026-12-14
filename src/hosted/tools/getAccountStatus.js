'use strict';

const { AccountServiceError } = require('../consoleClient');
const { jsonResult, failureResult, READ_ONLY_OPEN } = require('./results');

const ACCOUNT_STATUS_PATH = '/api/mcp/account-status';

function textOrNull(value) {
    return typeof value === 'string' ? value : null;
}

function numberOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Only the documented fields are passed on; anything else the service adds is dropped.
function shapeAccount(account) {
    const plan = account && typeof account.plan === 'object' && account.plan ? account.plan : {};
    const freeTier = account && typeof account.freeTier === 'object' && account.freeTier ? account.freeTier : {};
    return {
        id: account == null || account.id == null ? null : String(account.id),
        name: textOrNull(account && account.name),
        plan: { id: textOrNull(plan.id), usdPerTb: numberOrNull(plan.usdPerTb) },
        chargesThisMonthUsd: numberOrNull(account && account.chargesThisMonthUsd),
        suspended: Boolean(account && account.suspended),
        freeTier: { consumedAt: textOrNull(freeTier.consumedAt), enforcedAt: textOrNull(freeTier.enforcedAt) },
    };
}

/**
 * Tool: get_account_status. The caller's storage accounts with plan, this month's charges
 * and whether the account is suspended or past the free tier.
 */
module.exports = function registerGetAccountStatus(server, { consoleClient }) {
    server.registerTool(
        'get_account_status',
        {
            title: 'Get account status',
            description: 'Show the signed-in user\'s XNS storage accounts: the plan on each ($6 or $12 per TB a month), charges so far this month in US dollars per account, a month total (totalThisMonthUsd) that is the figure the account page shows after credits and discounts, whether the account is suspended, and when the free tier was used up or enforced.',
            annotations: READ_ONLY_OPEN,
        },
        async (extra) => {
            try {
                const data = await consoleClient.getJson(ACCOUNT_STATUS_PATH, extra.authInfo.token);
                const accounts = Array.isArray(data && data.accounts) ? data.accounts.map(shapeAccount) : [];
                return jsonResult({ totalThisMonthUsd: numberOrNull(data && data.totalThisMonthUsd), accounts });
            } catch (err) {
                if (err instanceof AccountServiceError) return failureResult(err.message);
                throw err;
            }
        }
    );
};
