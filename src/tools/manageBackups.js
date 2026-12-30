'use strict';

const { z } = require('zod');
const { createHttpClient } = require('../lib/httpClient');
const { createTokenManager } = require('../lib/ensureToken');

const RELAYER_UI_BASE = 'http://localhost:8888';

// Selective-restore component keys accepted by relayer-ui Backup.restore
// (server/api/v1/Backup.js shouldRestore switch). Omitting components
// restores everything in the archive.
const COMPONENTS = ['db', 'conf', 'hostio', 'samba'];

// The ending of a backup locked with the owner's recovery key.
const LOCKED_ENDING = '.age';

// The Relayer's own sentence for a refusal, or undefined when it sent none. Text of several
// lines is a program's output, which older Relayers passed on.
const serverSentence = (data) => [data?.message, data?.error]
    .find((text) => typeof text === 'string' && text.trim() !== '' && !/[\r\n]/.test(text.trim()));

// The request went out whole and no answer came: a timeout, or a connection that was cut.
// One that is still connecting when the time is up has sent nothing.
const sentUnanswered = (err) => {
    const request = err.request?._currentRequest ?? err.request; // follow-redirects wraps it
    return !err.response && request?.writableFinished === true;
};

// A proxy between here and the Relayer stopped waiting, or lost it.
const isProxyError = ({ status, data }) => (status === 502 || status === 504) && serverSentence(data) === undefined;

const NO_ANSWER = {
    start: 'The Relayer has not said how the backup ended. It may still be waiting or running, or it may have failed. Look for a new file in the list in a few minutes, before starting another. If none comes, the Relayer\'s log says why.',
    restore: 'The Relayer has not said how the restore ended. It may still be running, or it may have failed. Don\'t restore again or restart anything yet. Give it a few minutes, then check the files and settings; the Relayer\'s log says how the restore ended.',
};

// `file` is null once that backup is gone.
const unfinishedRestore = ({ at, file, parts }) => {
    const how = file === null
        ? 'That backup is gone, so to finish it, restore another one with every component.'
        : `To finish it, restore ${file} again with these components: ${parts.join(', ')}.`;
    return ` The restore of ${file ?? 'a backup'} on ${new Date(at).toISOString()} did not finish. ${how}`;
};

/**
 * Tool 15: manage_backups
 * One verb, four actions over relayer-ui's backup API:
 *   list    -> GET    /api/v1/backup/list
 *   start   -> PUT    /api/v1/backup/start   (server runs a disk preflight)
 *   restore -> PUT    /api/v1/backup/restore { file, components? }
 *   delete  -> DELETE /api/v1/backup/remove  { file }
 * Single tool by design — backups are a small closed verb set and each extra
 * tool definition is per-turn context weight for every agent session.
 */
module.exports = function registerManageBackups(server, options = {}) {
    const http = options.httpClient || createHttpClient(options);
    const relayerUiBase = options.relayerUiBase || RELAYER_UI_BASE;

    const tokenMgr = createTokenManager(options);
    const { ensureToken } = tokenMgr;

    server.registerTool(
        'manage_backups',
        {
            title: 'Manage backups',
            description: 'Manage Relayer configuration backups: list archives, start a backup, restore from an archive, or delete one. Restore OVERWRITES current state and restarts services — always confirm with the operator and state which archive and components first. A locked backup (name ending in .age) is restored in the Relayer\'s dashboard, on the Backup tab under Configure, where the owner enters the recovery key; never ask for the key.',
            inputSchema: {
                action: z.enum(['list', 'start', 'restore', 'delete'])
                    .describe('Backup operation to perform.'),
                // A bare string here reaches restore/delete, so bound it to an archive
                // name: no path separators, no traversal, no whitespace-only (MR !33).
                file: z.string().trim().min(1).regex(/^[A-Za-z0-9._-]+$/, 'file must be an archive name from action "list" — no path separators')
                    .refine((v) => !v.includes('..'), 'file must not contain ".."')
                    .optional()
                    .describe('Archive file name from list (e.g. "1718000000000.zip"). Required for restore and delete. A name ending in .age is a locked backup: it can be deleted here but not restored.'),
                // An explicitly EMPTY array previously collapsed to a full restore,
                // identical to omitting the field — a destructive surprise for a caller
                // that filtered its selection down to nothing (MR !33). Omit the field to
                // restore everything; an empty list is now rejected.
                components: z.array(z.enum(COMPONENTS)).nonempty('components must name at least one component; omit the field entirely to restore everything').optional()
                    .describe('Restore only these components (db, conf, hostio, samba). Omit to restore everything.'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                openWorldHint: true,
            },
        },
        async ({ action, file, components }) => {
            try {
                if ((action === 'restore' || action === 'delete') && !file) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: `Action "${action}" requires a file name. Call manage_backups with action "list" to see available archives.`,
                            }),
                        }],
                        isError: true,
                    };
                }

                // The key must not pass through the assistant, so this tool has no field for it
                // and does not send a restore of a locked backup.
                if (action === 'restore' && file.endsWith(LOCKED_ENDING)) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: "This backup is locked with the owner's recovery key. Restore it in the Relayer's dashboard: Configure, Backup tab, Restore on its row. The key is entered there; don't ask for it here.",
                            }),
                        }],
                        isError: true,
                    };
                }

                let token = await ensureToken();

                const send = async (tok) => {
                    const headers = { keycloaktoken: tok };
                    switch (action) {
                        case 'list':
                            return http.get(`${relayerUiBase}/api/v1/backup/list`, { headers });
                        case 'start':
                            return http.put(`${relayerUiBase}/api/v1/backup/start`, {}, { headers });
                        case 'restore':
                            return http.put(
                                `${relayerUiBase}/api/v1/backup/restore`,
                                components && components.length > 0 ? { file, components } : { file },
                                { headers },
                            );
                        case 'delete':
                        default:
                            return http.del(`${relayerUiBase}/api/v1/backup/remove`, { headers, data: { file } });
                    }
                };

                // The Relayer answers a start or a restore once it is done, so no answer is
                // not a failure. Calling it one invites a second one.
                const attempt = async (tok) => {
                    try {
                        const answer = await send(tok);
                        if (!(action in NO_ANSWER) || !isProxyError(answer)) return answer;
                        console.error(`[manage_backups] ${action}: no answer from the Relayer (HTTP ${answer.status})`);
                    } catch (err) {
                        if (!(action in NO_ANSWER) || !sentUnanswered(err)) throw err;
                        console.error(`[manage_backups] ${action}: no answer from the Relayer (${err.message})`);
                    }
                    return { unanswered: true };
                };

                let { status, data, unanswered } = await attempt(token);
                if (status === 401) {
                    token = await tokenMgr.reauth();
                    ({ status, data, unanswered } = await attempt(token));
                }

                if (unanswered) {
                    return {
                        content: [{ type: 'text', text: JSON.stringify({ action, message: NO_ANSWER[action] }, null, 2) }],
                    };
                }

                // A redirect or a web page comes from something else at that address.
                const fromRelayer = data !== null && typeof data === 'object';
                if (status < 200 || status >= 300 || !fromRelayer || data.success === false) {
                    const detail = data?.message || data?.error || `HTTP ${status}`;
                    console.error(`[manage_backups] ${action} failed: ${detail}`);
                    // A refusal, or a 200 that reports a failure, carries a sentence written
                    // for the user. A server error's text stays in the log.
                    let reason = status < 500 ? serverSentence(data) : undefined;
                    if (status < 400 && !fromRelayer) {
                        reason = `Backup ${action} failed: that address did not answer as a Relayer. Check XNS_RELAYER_URL, http or https included.`;
                    } else if (action === 'restore' && data?.reason === 'restore-in-progress') {
                        // Its own sentence says to try again, but it may be this caller's first request.
                        reason = 'A restore is already running, so this one didn\'t start. If it is the one you asked for, don\'t send it again.';
                    } else if (action === 'delete' && status === 200 && reason === undefined) {
                        reason = 'The backup was not deleted. List the backups again: it may be gone, or locked since, which adds .age to its name.';
                    }
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                action,
                                // Backups-disabled is a state, not a fault — route the
                                // agent to the fix instead of a dead end.
                                error: data?.disabled
                                    ? 'Backups are disabled. Enable them with update_settings {"BACKUP_ENABLED": true} first.'
                                    : reason ?? `Backup ${action} failed. See server log for detail.`,
                            }, null, 2),
                        }],
                        isError: true,
                    };
                }

                const result = { success: true, action };
                if (action === 'list') {
                    result.files = (data?.files || []).map((f) => ({
                        name: f.name,
                        size: f.stats?.size,
                        created: f.stats?.mtime || f.stats?.ctime,
                    }));
                    result.message = result.files.length
                        ? 'Backup archives listed. Use the name field for restore/delete.'
                        : 'No backup archives found yet. Use action "start" to create one.';
                    if (data.restoreUnfinished) {
                        result.message += unfinishedRestore(data.restoreUnfinished);
                    }
                } else if (action === 'start') {
                    result.message = 'Backup started. It appears in the list when finished.';
                } else if (action === 'restore') {
                    result.message = 'Restore initiated — services restart as part of the restore. Verify recovery with check_relayer_health.';
                    if (data.otherCostCenter) {
                        result.message += ` The backup was made under the cost center ${data.otherCostCenter}, and this Relayer is under another one. Its tenants are listed once this Relayer is changed to that cost center.`;
                    }
                } else {
                    result.file = file;
                    result.message = 'Backup archive deleted.';
                }

                return {
                    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                };
            } catch (err) {
                console.error(`[manage_backups] ${action}: ${err.message}`);
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: false,
                            error: err.code === 'SIGNIN_LINK'
                                ? err.message
                                : `Backup ${action} failed. See server log for detail.`,
                        }),
                    }],
                    isError: true,
                };
            }
        },
    );

    return { ensureToken, getTokenState: tokenMgr.getTokenState, setTokenState: tokenMgr.setTokenState };
};
