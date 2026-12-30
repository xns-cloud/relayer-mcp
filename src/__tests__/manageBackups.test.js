'use strict';

function createIsolatedTokenState(initial = null) {
    let state = initial;
    return { get: () => state, set: (s) => { state = s; }, clear: () => { state = null; } };
}

describe('manage_backups', () => {
    let server;

    beforeEach(() => {
        server = { registerTool: jest.fn() };
    });

    function registerWithOptions(opts) {
        const register = require('../tools/manageBackups');
        const tokenStateMod = createIsolatedTokenState({
            access_token: 'valid-token',
            refresh_token: 'ref',
            expires_at: Date.now() + 300000,
        });
        return register(server, {
            _tokenStateModule: tokenStateMod,
            acquireToken: jest.fn().mockResolvedValue({
                access_token: 'new-token', refresh_token: 'ref', expires_at: Date.now() + 300000,
            }),
            refreshToken: jest.fn(),
            ...opts,
        });
    }

    test('list → GET /api/v1/backup/list, maps name/size/created', async () => {
        const getMock = jest.fn().mockResolvedValue({
            status: 200,
            data: {
                success: true,
                files: [{ name: '1718000000000.zip', stats: { size: 2048, mtime: '2026-06-11T00:00:00Z' } }],
            },
        });
        registerWithOptions({ httpClient: { get: getMock, put: jest.fn(), del: jest.fn(), post: jest.fn() } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const parsed = JSON.parse((await handler({ action: 'list' })).content[0].text);

        expect(getMock.mock.calls[0][0]).toContain('/api/v1/backup/list');
        expect(parsed.success).toBe(true);
        expect(parsed.files).toEqual([
            { name: '1718000000000.zip', size: 2048, created: '2026-06-11T00:00:00Z' },
        ]);
    });

    test('backups disabled → routes the agent to update_settings, isError', async () => {
        registerWithOptions({
            httpClient: {
                get: jest.fn().mockResolvedValue({
                    status: 200,
                    data: { success: false, disabled: true, message: 'Backups currently disabled' },
                }),
                put: jest.fn(), del: jest.fn(), post: jest.fn(),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ action: 'list' });
        const parsed = JSON.parse(result.content[0].text);

        expect(result.isError).toBe(true);
        expect(parsed.error).toContain('BACKUP_ENABLED');
    });

    test('start → PUT /api/v1/backup/start', async () => {
        const putMock = jest.fn().mockResolvedValue({ status: 200, data: { success: true } });
        registerWithOptions({ httpClient: { get: jest.fn(), put: putMock, del: jest.fn(), post: jest.fn() } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const parsed = JSON.parse((await handler({ action: 'start' })).content[0].text);

        expect(putMock.mock.calls[0][0]).toContain('/api/v1/backup/start');
        expect(parsed.success).toBe(true);
    });

    test('restore without file → isError, no HTTP call', async () => {
        const http = { get: jest.fn(), put: jest.fn(), del: jest.fn(), post: jest.fn() };
        registerWithOptions({ httpClient: http });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ action: 'restore' });
        const parsed = JSON.parse(result.content[0].text);

        expect(result.isError).toBe(true);
        expect(parsed.error).toContain('requires a file name');
        expect(http.put).not.toHaveBeenCalled();
    });

    test('restore with components → PUT body {file, components}', async () => {
        const putMock = jest.fn().mockResolvedValue({ status: 200, data: { success: true } });
        registerWithOptions({ httpClient: { get: jest.fn(), put: putMock, del: jest.fn(), post: jest.fn() } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const parsed = JSON.parse((await handler({
            action: 'restore', file: 'b.zip', components: ['conf', 'samba'],
        })).content[0].text);

        const [url, body] = putMock.mock.calls[0];
        expect(url).toContain('/api/v1/backup/restore');
        expect(body).toEqual({ file: 'b.zip', components: ['conf', 'samba'] });
        expect(parsed.message).toContain('check_relayer_health');
    });

    test('restore without components → body {file} only (full restore)', async () => {
        const putMock = jest.fn().mockResolvedValue({ status: 200, data: { success: true } });
        registerWithOptions({ httpClient: { get: jest.fn(), put: putMock, del: jest.fn(), post: jest.fn() } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        await handler({ action: 'restore', file: 'b.zip' });

        expect(putMock.mock.calls[0][1]).toEqual({ file: 'b.zip' });
    });

    test('delete → DELETE /api/v1/backup/remove with {file} body', async () => {
        const delMock = jest.fn().mockResolvedValue({ status: 200, data: { success: true } });
        registerWithOptions({ httpClient: { get: jest.fn(), put: jest.fn(), del: delMock, post: jest.fn() } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const parsed = JSON.parse((await handler({ action: 'delete', file: 'old.zip' })).content[0].text);

        const [url, config] = delMock.mock.calls[0];
        expect(url).toContain('/api/v1/backup/remove');
        expect(config.data).toEqual({ file: 'old.zip' });
        expect(parsed.success).toBe(true);
        expect(parsed.file).toBe('old.zip');
    });

    test('401 → re-auth and retry', async () => {
        let calls = 0;
        const acquireMock = jest.fn().mockResolvedValue({
            access_token: 'fresh', refresh_token: 'ref', expires_at: Date.now() + 300000,
        });
        registerWithOptions({
            acquireToken: acquireMock,
            httpClient: {
                get: jest.fn().mockImplementation(async () => {
                    calls++;
                    return calls === 1
                        ? { status: 401, data: {} }
                        : { status: 200, data: { success: true, files: [] } };
                }),
                put: jest.fn(), del: jest.fn(), post: jest.fn(),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const parsed = JSON.parse((await handler({ action: 'list' })).content[0].text);

        expect(parsed.success).toBe(true);
        expect(acquireMock).toHaveBeenCalled();
    });

    test('description warns restore is destructive', () => {
        registerWithOptions({ httpClient: { get: jest.fn(), put: jest.fn(), del: jest.fn(), post: jest.fn() } });
        const { readRegistration } = require('./helpers/mockRegistration');
        const { description } = readRegistration(server);
        expect(description).toMatch(/OVERWRITES/);
        expect(description).toContain('confirm');
        // Backups run by hand whatever the schedule setting is.
        expect(description).not.toContain('BACKUP_ENABLED');
    });

    describe('locked backups', () => {
        const LOCKED = '1761955200000.zip.age';
        const ok = () => jest.fn().mockResolvedValue({ status: 200, data: { success: true } });

        // Signed out, so any path that reaches the sign-in calls acquireToken.
        function setup() {
            const http = { get: ok(), put: ok(), del: ok(), post: ok() };
            const acquireToken = jest.fn().mockResolvedValue({
                access_token: 'new-token', refresh_token: 'ref', expires_at: Date.now() + 300000,
            });
            registerWithOptions({ httpClient: http, acquireToken, _tokenStateModule: createIsolatedTokenState() });
            const { readRegistration } = require('./helpers/mockRegistration');
            return { http, acquireToken, ...readRegistration(server) };
        }

        test('restore of a locked backup → sent to the dashboard, no sign-in, no request', async () => {
            const { handler, http, acquireToken } = setup();
            const result = await handler({ action: 'restore', file: LOCKED });

            expect(result.isError).toBe(true);
            expect(JSON.parse(result.content[0].text)).toEqual({
                success: false,
                error: "This backup is locked with the owner's recovery key. Restore it in the Relayer's dashboard: Configure, Backup tab, Restore on its row. The key is entered there; don't ask for it here.",
            });
            expect(acquireToken).not.toHaveBeenCalled();
            for (const method of Object.values(http)) expect(method).not.toHaveBeenCalled();
        });

        test('delete of a locked backup and restore of an unlocked one are sent', async () => {
            const { handler, http } = setup();
            const deleted = await handler({ action: 'delete', file: LOCKED });
            const restored = await handler({ action: 'restore', file: '1761955200000.zip' });

            expect(deleted.isError).toBeUndefined();
            expect(http.del.mock.calls).toEqual([[
                'http://localhost:8888/api/v1/backup/remove',
                { headers: { keycloaktoken: 'new-token' }, data: { file: LOCKED } },
            ]]);
            expect(restored.isError).toBeUndefined();
            expect(http.put.mock.calls).toEqual([[
                'http://localhost:8888/api/v1/backup/restore',
                { file: '1761955200000.zip' },
                { headers: { keycloaktoken: 'new-token' } },
            ]]);
        });

        test('the tool has no field for a key', () => {
            expect(Object.keys(setup().schema)).toEqual(['action', 'file', 'components']);
        });
    });

    describe('what a failure says', () => {
        const DISABLED = 'Backups are disabled. Enable them with update_settings {"BACKUP_ENABLED": true} first.';
        const DELETE_BUSY = 'A backup is running, so nothing was deleted. Try again when it finishes.';
        const RESTORE_BUSY = 'The backups here are being locked. Nothing was changed. Try again when that ends.';
        const OTHER_OWNER = 'This Relayer belongs to another account.';
        const NOT_LOCKED = 'The backup could not be locked, so none was made. Try again.';
        const seeLog = (action) => `Backup ${action} failed. See server log for detail.`;

        test.each([
            ['delete, 409', { action: 'delete', file: 'a.zip' }, 409,
                { success: false, reason: 'backup-in-progress', message: DELETE_BUSY }, DELETE_BUSY],
            ['restore, 409', { action: 'restore', file: 'a.zip' }, 409,
                { success: false, reason: 'locking-in-progress', message: RESTORE_BUSY }, RESTORE_BUSY],
            ['start, 200 with an error text', { action: 'start' }, 200, { success: false, error: NOT_LOCKED }, NOT_LOCKED],
            ['disabled', { action: 'start' }, 200,
                { success: false, disabled: true, message: 'Backups currently disabled' }, DISABLED],
            ['500 with a message', { action: 'delete', file: 'a.zip' }, 500,
                { success: false, message: 'The backup could not be deleted.' }, seeLog('delete')],
            ['restore, 409 for a restore that runs', { action: 'restore', file: 'a.zip' }, 409,
                { success: false, reason: 'restore-in-progress', message: "A restore is already running, so this one didn't start. Try again when it finishes." },
                "A restore is already running, so this one didn't start. If it is the one you asked for, don't send it again."],
            ['403 for a person who does not own the Relayer', { action: 'start' }, 403, { error: OTHER_OWNER }, OTHER_OWNER],
            ['delete of a file that is not there', { action: 'delete', file: 'a.zip' }, 200, { success: false },
                'The backup was not deleted. List the backups again: it may be gone, or locked since, which adds .age to its name.'],
            ['a program\'s output, from an older Relayer', { action: 'restore', file: 'a.zip' }, 200,
                { success: false, error: 'Command failed: pg_restore\npg_restore: error: /work/a.dump' }, seeLog('restore')],
            ['200 without a text', { action: 'start' }, 200, { success: false, error: true }, seeLog('start')],
        ])('%s', async (_name, input, status, data, expected) => {
            const answer = jest.fn().mockResolvedValue({ status, data });
            registerWithOptions({ httpClient: { get: answer, put: answer, del: answer, post: answer } });
            const { readRegistration } = require('./helpers/mockRegistration');
            const result = await readRegistration(server).handler(input);

            expect(result.isError).toBe(true);
            expect(JSON.parse(result.content[0].text)).toEqual({ success: false, action: input.action, error: expected });
        });
    });

    // manageBackups.overHttp.test.js has a start and a restore whose answer is lost.
    describe('a request that gets no answer', () => {
        const failure = (code) => Object.assign(new Error(code), { code, request: { writableFinished: code === 'ECONNABORTED' } });

        async function call(input, opts = {}, code = 'ECONNABORTED') {
            const send = jest.fn().mockRejectedValue(failure(code));
            registerWithOptions({ httpClient: { get: send, put: send, del: send, post: send }, ...opts });
            const { readRegistration } = require('./helpers/mockRegistration');
            const result = await readRegistration(server).handler(input);
            return { send, result, parsed: JSON.parse(result.content[0].text) };
        }

        test.each([
            ['delete that times out', { action: 'delete', file: 'a.zip' }, {}, 'ECONNABORTED', 1],
            ['start that is refused', { action: 'start' }, {}, 'ECONNREFUSED', 1],
            ['a sign-in before start that times out', { action: 'start' }, {
                _tokenStateModule: createIsolatedTokenState(),
                acquireToken: jest.fn().mockRejectedValue(failure('ECONNABORTED')),
            }, 'ECONNABORTED', 0],
        ])('%s is a failure', async (_name, input, opts, code, sent) => {
            const { send, result, parsed } = await call(input, opts, code);

            expect(result.isError).toBe(true);
            expect(parsed).toEqual({ success: false, error: `Backup ${input.action} failed. See server log for detail.` });
            expect(send).toHaveBeenCalledTimes(sent);
        });
    });

    describe('what a Relayer says beside success', () => {
        async function message(action, data) {
            const answer = jest.fn().mockResolvedValue({ status: 200, data: { success: true, ...data } });
            server.registerTool.mockClear();
            registerWithOptions({ httpClient: { get: answer, put: answer } });
            const { readRegistration } = require('./helpers/mockRegistration');
            const result = await readRegistration(server).handler({ action, file: 'a.zip' });
            expect(result).not.toHaveProperty('isError');
            return JSON.parse(result.content[0].text).message;
        }

        test('the list names a restore that did not finish', async () => {
            const files = [{ name: 'a.zip' }];
            expect(await message('list', { files, restoreUnfinished: { at: Date.UTC(2026, 0, 1), file: 'a.zip', parts: ['db', 'conf'] } }))
                .toContain('The restore of a.zip on 2026-01-01T00:00:00.000Z did not finish. To finish it, restore a.zip again with these components: db, conf.');
            expect(await message('list', { files, restoreUnfinished: { at: Date.UTC(2026, 0, 1), file: null, parts: ['db', 'conf'] } }))
                .toContain('The restore of a backup on 2026-01-01T00:00:00.000Z did not finish. That backup is gone, so to finish it, restore another one with every component.');
            expect(await message('list', { files, restoreUnfinished: null })).not.toContain('did not finish');
        });

        test('a restore names the cost center of its backup when the Relayer is under another', async () => {
            expect(await message('restore', { otherCostCenter: 'cc-1' })).toContain('under the cost center cc-1');
            expect(await message('restore', {})).not.toContain('cost center');
        });
    });
});
