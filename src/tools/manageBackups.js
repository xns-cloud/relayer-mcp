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

// The Relayer's own sentence for a refusal, or undefined when it sent no text.
const serverSentence = (data) => [data?.message, data?.error]
    .find((text) => typeof text === 'string' && text.trim() !== '');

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
                            try {
                                return await http.put(`${relayerUiBase}/api/v1/backup/start`, {}, { headers });
                            } catch (err) {
                                // axios reports a timeout as ECONNABORTED.
                                if (err.code === 'ECONNABORTED') return { timedOut: true };
                                throw err;
                            }
                        case 'restore':
                            try {
                                return await http.put(
                                    `${relayerUiBase}/api/v1/backup/restore`,
                                    components && components.length > 0 ? { file, components } : { file },
                                    { headers },
                                );
                            } catch (err) {
                                if (err.code === 'ECONNABORTED') return { timedOut: true };
                                throw err;
                            }
                        case 'delete':
                        default:
                            return http.del(`${relayerUiBase}/api/v1/backup/remove`, { headers, data: { file } });
                    }
                };

                let { status, data, timedOut } = await send(token);
                if (status === 401) {
                    token = await tokenMgr.reauth();
                    ({ status, data, timedOut } = await send(token));
                }

                // The Relayer answers a start or a restore once it is done, so a timeout is
                // not a failure. Calling it one invites a second one.
                if (timedOut) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                action,
                                message: action === 'restore'
                                    ? 'The restore may still be running. Wait a few minutes and check the Relayer before restoring again or restarting anything.'
                                    : 'The backup may still be waiting or running. Check the list before starting another.',
                            }, null, 2),
                        }],
                    };
                }

                if (status >= 400 || data?.success === false) {
                    const detail = data?.message || data?.error || `HTTP ${status}`;
                    console.error(`[manage_backups] ${action} failed: ${detail}`);
                    // A 409, or a 200 that reports a failure, carries a sentence written
                    // for the user. Text on any other status stays in the log.
                    const reason = status === 409 || status === 200 ? serverSentence(data) : undefined;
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
                } else if (action === 'start') {
                    result.message = 'Backup started. It appears in the list when finished.';
                } else if (action === 'restore') {
                    result.message = 'Restore initiated — services restart as part of the restore. Verify recovery with check_relayer_health.';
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
