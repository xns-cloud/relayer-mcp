'use strict';

const { AccountServiceError } = require('../consoleClient');
const { jsonResult, failureResult, READ_ONLY_OPEN } = require('./results');

const MACHINE_CREDENTIALS_PATH = '/api/auth/machine-credentials';
const UNEXPECTED_ANSWER = 'The XNS account service answered in an unexpected form. Try again later.';

function textOrNull(value) {
    return typeof value === 'string' ? value : null;
}

// A whitelist, not a blacklist: only these fields leave this function, so a token or key the
// service might one day add to a row cannot reach the model. Every value is plain text, and
// the state comes from revoked_at and the installation state, never from a secret.
function shapeRelayer(row) {
    const installation = row && typeof row.installation === 'object' && row.installation ? row.installation : {};
    const revokedAt = textOrNull(row && row.revoked_at);
    const installationState = textOrNull(installation.installation_state);
    let state = installationState || 'active';
    if (revokedAt) state = 'revoked';
    return {
        id: row == null || row.id == null ? null : String(row.id),
        label: textOrNull(row && row.label),
        state,
        createdAt: textOrNull(row && row.created_at),
        lastUsedAt: textOrNull(row && row.last_used_at),
        revokedAt,
    };
}

/**
 * Tool: list_my_relayers. The Relayers the signed-in user has claimed, from the account service.
 */
module.exports = function registerListMyRelayers(server, { consoleClient }) {
    server.registerTool(
        'list_my_relayers',
        {
            title: 'List my Relayers',
            description: 'List the Relayers the signed-in user has claimed to their XNS account: label, state (active, suspended or revoked), when each was created, and when it was last used. Never returns keys or tokens.',
            annotations: { ...READ_ONLY_OPEN, title: 'List my Relayers' },
        },
        async (extra) => {
            try {
                const data = await consoleClient.getJson(MACHINE_CREDENTIALS_PATH, extra.authInfo.token);
                if (!Array.isArray(data)) throw new AccountServiceError(UNEXPECTED_ANSWER, 200);
                const rows = data;
                return jsonResult({ count: rows.length, relayers: rows.map(shapeRelayer) });
            } catch (err) {
                if (err instanceof AccountServiceError) return failureResult(err.message);
                throw err;
            }
        }
    );
};
