'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { createApp } = require('../../hosted/app');
const { createTokenVerifier } = require('../../hosted/tokenVerifier');
const { createSigner, testConfig, ISSUER, RESOURCE, CLIENT_ID } = require('./helpers');
const pkg = require('../../../package.json');

const CLOUD_INIT = path.join(__dirname, '..', '..', 'hosted', 'data', 'cloud-init.yaml');
const EXPECTED_TOOLS = ['diagnose_relayer_endpoint', 'estimate_storage_cost', 'get_account_status', 'get_relayer_setup_bundle', 'list_my_relayers'];

function rpc(method, params, id = 1) {
    return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

describe('hosted app', () => {
    let signer;
    let server;
    let baseUrl;
    let logLines;
    let consoleCalls;
    let consoleAnswers;

    // The account service stand-in answers by path and by which bearer token called.
    async function fakeConsole(url, init) {
        const token = init.headers.Authorization.replace('Bearer ', '');
        const route = new URL(url).pathname;
        consoleCalls.push({ route, token, redirect: init.redirect });
        const answer = consoleAnswers(route, token);
        return { status: answer.status ?? 200, text: async () => JSON.stringify(answer.body) };
    }

    beforeAll(async () => {
        signer = await createSigner();
        const config = testConfig();
        const verifier = createTokenVerifier({
            issuer: ISSUER, jwksUrl: config.jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID, fetchImpl: signer.fetchImpl,
        });
        const app = createApp({ config, verifier, logWrite: (line) => logLines.push(line), fetchImpl: fakeConsole });
        await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(() => new Promise((resolve) => server.close(resolve)));

    beforeEach(() => {
        logLines = [];
        consoleCalls = [];
        consoleAnswers = () => ({ body: {} });
    });

    async function post(body, token) {
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
        if (token) headers.Authorization = `Bearer ${token}`;
        return fetch(`${baseUrl}/mcp`, { method: 'POST', headers, body });
    }

    async function callTool(name, args, token) {
        const res = await post(rpc('tools/call', { name, arguments: args }), token);
        expect(res.status).toBe(200);
        return (await res.json()).result;
    }

    test('/health answers without a token and returns the version', async () => {
        const res = await fetch(`${baseUrl}/health`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ status: 'ok', version: pkg.version });
    });

    test('protected-resource metadata is served on both paths', async () => {
        for (const route of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
            const res = await fetch(`${baseUrl}${route}`);
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({
                resource: RESOURCE,
                authorization_servers: [ISSUER],
                bearer_methods_supported: ['header'],
                scopes_supported: ['openid'],
                resource_name: 'XNS',
                resource_documentation: 'https://docs.example.test/readme',
            });
        }
    });

    test('no token gets 401 with the resource_metadata pointer', async () => {
        const res = await post(rpc('tools/list', {}));
        expect(res.status).toBe(401);
        const header = res.headers.get('www-authenticate');
        expect(header).toMatch(/^Bearer error="invalid_token"/);
        expect(header).toContain('resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"');
    });

    test('a token from another client or without the audience gets 401', async () => {
        const wrongClient = await signer.sign({ azp: 'another-client' });
        expect((await post(rpc('tools/list', {}), wrongClient)).status).toBe(401);
        expect((await post(rpc('tools/list', {}), 'garbage')).status).toBe(401);
    });

    test('initialize and tools/list sit behind auth and list the five tools with hints', async () => {
        expect((await post(rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }))).status).toBe(401);
        const token = await signer.sign();
        const res = await post(rpc('tools/list', {}), token);
        const { tools } = (await res.json()).result;
        expect(tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOLS);
        for (const tool of tools) {
            expect(tool.title).toBeTruthy();
            expect(tool.name.length).toBeLessThanOrEqual(64);
            expect(typeof tool.annotations.readOnlyHint).toBe('boolean');
            expect(typeof tool.annotations.destructiveHint).toBe('boolean');
            expect(typeof tool.annotations.openWorldHint).toBe('boolean');
            expect(tool.annotations.readOnlyHint).toBe(true);
            expect(tool.annotations.destructiveHint).toBe(false);
        }
    });

    test('GET on the MCP path is refused with 405 after sign-in', async () => {
        const token = await signer.sign();
        const res = await fetch(`${baseUrl}/mcp`, { headers: { Authorization: `Bearer ${token}` } });
        expect(res.status).toBe(405);
    });

    test('get_account_status passes the caller\'s token, no redirect, and keeps only known fields', async () => {
        consoleAnswers = () => ({
            body: { totalThisMonthUsd: 1.25, accounts: [{ id: 'a1', name: 'Main', plan: { id: 'six', usdPerTb: 6, secret: 'x' }, chargesThisMonthUsd: 1.5, suspended: false, freeTier: { consumedAt: null, enforcedAt: null }, apiKey: 'leak' }] },
        });
        const token = await signer.sign();
        const result = await callTool('get_account_status', {}, token);
        const report = JSON.parse(result.content[0].text);
        expect(report.totalThisMonthUsd).toBe(1.25);
        expect(report.accounts).toEqual([{ id: 'a1', name: 'Main', plan: { id: 'six', usdPerTb: 6 }, chargesThisMonthUsd: 1.5, suspended: false, freeTier: { consumedAt: null, enforcedAt: null } }]);
        expect(consoleCalls).toEqual([{ route: '/api/mcp/account-status', token, redirect: 'manual' }]);
    });

    test('get_account_status gives a null total when the service sends none or a non-number', async () => {
        const token = await signer.sign();
        for (const body of [{ accounts: [] }, { totalThisMonthUsd: null, accounts: [] }, { totalThisMonthUsd: '3', accounts: [] }]) {
            consoleAnswers = () => ({ body });
            const result = await callTool('get_account_status', {}, token);
            expect(JSON.parse(result.content[0].text).totalThisMonthUsd).toBeNull();
        }
    });

    test('list_my_relayers drops token-like fields', async () => {
        consoleAnswers = () => ({
            body: [{ id: 'c1', installation_id: 'i1', label: 'office', created_at: '2026-01-01', last_used_at: null, revoked_at: null, token: 'tok-secret', secret_key: 'sk', installation: { id: 'i1', installation_state: 'active', hostio_token: 'ht' } }],
        });
        const result = await callTool('list_my_relayers', {}, await signer.sign());
        const text = result.content[0].text;
        expect(text).not.toMatch(/tok-secret|"sk"|"ht"/);
        expect(JSON.parse(text).relayers).toEqual([{ id: 'c1', label: 'office', state: 'active', createdAt: '2026-01-01', lastUsedAt: null, revokedAt: null }]);
    });

    test('an account service refusal becomes a plain tool error', async () => {
        consoleAnswers = () => ({ status: 401, body: {} });
        const result = await callTool('list_my_relayers', {}, await signer.sign());
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/reconnect/);
    });

    test('get_relayer_setup_bundle returns the vendored cloud-init byte for byte', async () => {
        const result = await callTool('get_relayer_setup_bundle', { target: 'cloud' }, await signer.sign());
        expect(JSON.parse(result.content[0].text).userData).toBe(fs.readFileSync(CLOUD_INIT, 'utf8'));
    });

    test('two users calling at once never see each other\'s data', async () => {
        consoleAnswers = (_route, token) => {
            const owner = token === tokenA ? 'alice' : 'bob';
            return { body: [{ id: `${owner}-1`, label: `${owner}-box`, created_at: null, last_used_at: null, revoked_at: null }] };
        };
        const tokenA = await signer.sign({ sub: 'alice-sub' });
        const tokenB = await signer.sign({ sub: 'bob-sub' });
        const rounds = Array.from({ length: 20 }, (_, i) => callTool('list_my_relayers', {}, i % 2 === 0 ? tokenA : tokenB));
        const results = await Promise.all(rounds);
        results.forEach((result, i) => {
            const labels = JSON.parse(result.content[0].text).relayers.map((relayer) => relayer.label);
            expect(labels).toEqual([i % 2 === 0 ? 'alice-box' : 'bob-box']);
        });
        for (const call of consoleCalls) expect([tokenA, tokenB]).toContain(call.token);
    });

    test('the log has one line per request and holds no token, sub, argument or URL', async () => {
        consoleAnswers = () => ({ body: { accounts: [] } });
        const token = await signer.sign({ sub: 'sub-that-must-not-appear' });
        await callTool('get_account_status', {}, token);
        await callTool('estimate_storage_cost', { terabytes: 123.456 }, token);
        await callTool('get_relayer_setup_bundle', { target: 'local' }, token);
        await callTool('diagnose_relayer_endpoint', { url: 'https://10.0.0.1/secret-object-name?sig=abc' }, token);
        await post(rpc('tools/list', {}));
        expect(logLines).toHaveLength(5);
        const all = logLines.join('\n');
        for (const forbidden of [token, 'sub-that-must-not-appear', '123.456', 'secret-object-name', 'sig=abc', '10.0.0.1', 'Bearer']) {
            expect(all).not.toContain(forbidden);
        }
        const entries = logLines.map((line) => JSON.parse(line));
        expect(entries.map((entry) => entry.tool)).toEqual(['get_account_status', 'estimate_storage_cost', 'get_relayer_setup_bundle', 'diagnose_relayer_endpoint', 'tools/list']);
        expect(entries.map((entry) => entry.outcome)).toEqual(['ok', 'ok', 'ok', 'tool_error', 'http_401']);
        for (const entry of entries) {
            expect(Object.keys(entry).sort()).toEqual(['ms', 'outcome', 'sub', 'time', 'tool']);
            expect(typeof entry.ms).toBe('number');
        }
        expect(entries[0].sub).toMatch(/^[0-9a-f]{12}$/);
        expect(entries[4].sub).toBe('-');
    });

    test('an unreadable body gets a plain 400-class answer and is logged', async () => {
        const res = await post('{not json', await signer.sign());
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(await res.text()).not.toMatch(/at .*\.js/);
        expect(logLines.map((line) => JSON.parse(line).outcome)).toEqual([`http_${res.status}`]);
    });

    test('an oversized body gets 413 and is logged', async () => {
        const res = await post(JSON.stringify({ pad: 'x'.repeat(300 * 1024) }), await signer.sign());
        expect(res.status).toBe(413);
        expect(logLines.map((line) => JSON.parse(line).outcome)).toEqual(['http_413']);
    });

    test('a gzip-compressed body is refused before it is decompressed', async () => {
        const gzipped = require('zlib').gzipSync(rpc('tools/list', {}));
        const res = await fetch(`${baseUrl}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${await signer.sign()}` },
            body: gzipped,
        });
        expect(res.status).toBe(415);
        expect(logLines.map((line) => JSON.parse(line).outcome)).toEqual(['http_415']);
    });

    test('a client that disconnects mid-request is logged as aborted', async () => {
        const url = new URL(baseUrl);
        const token = await signer.sign();
        await new Promise((resolve) => {
            const req = http.request({ host: url.hostname, port: url.port, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 1000, Authorization: `Bearer ${token}` } });
            req.on('error', () => {});
            req.write('{"jsonrpc"');
            setTimeout(() => { req.destroy(); resolve(); }, 50);
        });
        for (let waited = 0; logLines.length === 0 && waited < 2000; waited += 20) await new Promise((r) => setTimeout(r, 20));
        expect(logLines).toHaveLength(1);
        expect(JSON.parse(logLines[0]).outcome).not.toBe('ok');
    });

    test('a failure to load the sign-in keys answers 500, not 401', async () => {
        const failing = createTokenVerifier({
            issuer: ISSUER, jwksUrl: testConfig().jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID,
            fetchImpl: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); },
        });
        const app = createApp({ config: testConfig(), verifier: failing, logWrite: () => {}, fetchImpl: fakeConsole });
        const local = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        try {
            const res = await fetch(`http://127.0.0.1:${local.address().port}/mcp`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await signer.sign()}` },
                body: rpc('tools/list', {}),
            });
            expect(res.status).toBe(500);
            expect(res.headers.get('www-authenticate')).toBeNull();
        } finally {
            await new Promise((resolve) => local.close(resolve));
        }
    });

    test('a null id stays null', async () => {
        consoleAnswers = () => ({ body: [{ id: null, label: 'x' }] });
        const relayers = JSON.parse((await callTool('list_my_relayers', {}, await signer.sign())).content[0].text).relayers;
        expect(relayers[0].id).toBeNull();
        consoleAnswers = () => ({ body: { accounts: [{ id: null }] } });
        const accounts = JSON.parse((await callTool('get_account_status', {}, await signer.sign())).content[0].text).accounts;
        expect(accounts[0].id).toBeNull();
    });
});
