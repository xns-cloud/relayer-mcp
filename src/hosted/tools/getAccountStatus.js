'use strict';

const { AccountServiceError } = require('../consoleClient');
const { jsonResult, failureResult, READ_ONLY_OPEN } = require('./results');
const { shapeAccount, numberOrNull, UNEXPECTED_ANSWER } = require('./accountShape');

const ACCOUNT_STATUS_PATH = '/api/mcp/account-status';

/**
 * Tool: get_account_status. The caller's storage accounts with plan, this month's charges
 * and whether the account is suspended or past the free tier.
 */
module.exports = function registerGetAccountStatus(server, { consoleClient }) {
    server.registerTool(
        'get_account_status',
        {
            title: 'Get account status',
            description: 'Show the signed-in user\'s XNS storage accounts: the plan on each (plan.kind is six for $6 per TB a month, twelve for $12, free for the free 100 GB trial, other when the console names another plan, null when the kind is missing or not one of these; plan.id is the internal plan code, not for display), charges so far this month in US dollars per account, a month total (totalThisMonthUsd) that is the figure the account page shows after credits and discounts, whether the account is suspended, and when the free tier was used up or enforced.',
            annotations: { ...READ_ONLY_OPEN, title: 'Get account status' },
        },
        async (extra) => {
            try {
                const data = await consoleClient.getJson(ACCOUNT_STATUS_PATH, extra.authInfo.token);
                if (data === null || typeof data !== 'object' || !Array.isArray(data.accounts)) {
                    throw new AccountServiceError(UNEXPECTED_ANSWER, 200);
                }
                return jsonResult({ totalThisMonthUsd: numberOrNull(data.totalThisMonthUsd), accounts: data.accounts.map(shapeAccount) });
            } catch (err) {
                if (err instanceof AccountServiceError) return failureResult(err.message);
                throw err;
            }
        }
    );
};
