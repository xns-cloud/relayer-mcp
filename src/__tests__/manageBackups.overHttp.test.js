'use strict';

/**
 * manage_backups against a real socket: what it says when the answer is late, lost or not the
 * Relayer's, and when nothing was ever sent.
 */
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const { readRegistration } = require('./helpers/mockRegistration');

const ACTIONS = ['start', 'restore', 'delete', 'list'];
const cleanups = [];
let log;
beforeEach(() => { log = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(async () => {
    log.mockRestore();
    for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Calls the tool against a port, as src/index.js sets it up. */
async function call(port, input, extra = {}) {
    const state = { access_token: 't', refresh_token: 'r', expires_at: Date.now() + 300000 };
    const server = { registerTool: jest.fn() };
    require('../tools/manageBackups')(server, {
        relayerUiBase: `http://127.0.0.1:${port}`,
        maxRedirects: 0,
        _tokenStateModule: { get: () => state, set: () => {}, clear: () => {} },
        ...extra,
    });
    const result = await readRegistration(server).handler({ file: 'a.zip', ...input });
    return { isError: result.isError === true, ...JSON.parse(result.content[0].text) };
}

/** A server that gives every whole request to `answer`. */
async function listen(answer) {
    const seen = [];
    const server = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => { seen.push(req.url); answer(req, res); });
    });
    await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
    cleanups.push(() => new Promise((done) => { server.close(done); server.closeAllConnections(); }));
    return { port: server.address().port, seen };
}

const page = (status, headers = {}) => (req, res) => {
    res.writeHead(status, { 'content-type': 'text/html', ...headers });
    res.end('<html>not the Relayer</html>');
};

describe.each([
    ['a late answer', () => {}, { timeout: 300 }],
    ['a connection that is cut', (req) => { req.socket.destroy(); }, {}],
    ['a proxy that got no reply (502)', page(502), {}],
    ['a proxy that stopped waiting (504)', page(504), {}],
])('%s', (_, answer, options) => {
    test.each(['start', 'restore'])('%s may have worked, may be running or may have failed, and is sent once', async (action) => {
        const relayer = await listen(answer);
        const said = await call(relayer.port, { action }, options);

        expect(said).toEqual({ isError: false, action, message: expect.any(String) });
        expect(said.message).toMatch(/may still be/);
        expect(said.message).toMatch(/may have failed/);
        expect(said.message).toMatch(/the Relayer's log says/);
        expect(relayer.seen).toEqual([`/api/v1/backup/${action}`]);
        expect(log).toHaveBeenCalledWith(expect.stringContaining(`${action}: no answer from the Relayer`));
    });
});

// A listener that takes nobody in and whose queue is full, like a machine that is off or behind a
// firewall that drops packets: the time runs out before a connection is made.
const FULL = `
const s = require('net').createServer();
s.listen({ port: 0, host: '127.0.0.1', backlog: 1 }, () => {
    require('fs').writeSync(1, String(s.address().port));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});`;

test('a Relayer that was never reached is a failure: nothing was sent', async () => {
    const child = spawn(process.execPath, ['-e', FULL]);
    cleanups.push(() => { child.kill('SIGKILL'); });
    const port = await new Promise((done) => { child.stdout.once('data', (data) => done(Number(data))); });
    const waiting = Array.from({ length: 8 }, () => net.connect(port, '127.0.0.1').on('error', () => {}));
    cleanups.push(() => waiting.forEach((socket) => socket.destroy()));
    await new Promise((done) => { setTimeout(done, 300); });
    expect(waiting.at(-1).connecting).toBe(true);

    for (const action of ['start', 'restore']) {
        expect(await call(port, { action }, { timeout: 300 }))
            .toEqual({ isError: true, success: false, error: `Backup ${action} failed. See server log for detail.` });
    }
});

test.each([
    ['a redirect', page(301, { location: 'https://relayer.lan/' })],
    ['a web page', page(200)],
])('%s is not the Relayer, so no action is reported as done', async (_, answer) => {
    const { port } = await listen(answer);
    for (const action of ACTIONS) {
        expect(await call(port, { action })).toEqual({
            isError: true, success: false, action,
            error: `Backup ${action} failed: that address did not answer as a Relayer. Check XNS_RELAYER_URL, http or https included.`,
        });
    }
});
