'use strict';

const { createDiagnosticLogger, redact } = require('../../hosted/logger');
const { createApp } = require('../../hosted/app');
const { createTokenVerifier } = require('../../hosted/tokenVerifier');
const { createSigner, testConfig, ISSUER, RESOURCE, CLIENT_ID } = require('./helpers');

const FAKE_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2lnbmF0dXJl';

describe('diagnostic logger', () => {
    test('keeps the error chain, causes and stack', () => {
        const lines = [];
        const log = createDiagnosticLogger((line) => lines.push(line));
        const root = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        log('something_failed', new Error('outer', { cause: root }));
        const entry = JSON.parse(lines[0]);
        expect(entry.event).toBe('something_failed');
        expect(entry.chain.map((link) => link.message)).toEqual(['outer', 'socket hang up']);
        expect(entry.chain[1].code).toBe('ECONNRESET');
        expect(entry.stack).toContain('outer');
    });

    test('removes bearer tokens, token-shaped strings and URL queries', () => {
        const lines = [];
        const log = createDiagnosticLogger((line) => lines.push(line));
        log('x', new Error(`bad Bearer ${FAKE_JWT} at https://console.example.test/path?secret=1 and ${FAKE_JWT}`));
        expect(lines[0]).not.toContain('eyJ');
        expect(lines[0]).not.toContain('secret=1');
        expect(lines[0]).toContain('https://console.example.test/path');
    });

    test('handles values that are not errors, and a failing writer', () => {
        const lines = [];
        createDiagnosticLogger((line) => lines.push(line))('x', 'plain text');
        expect(JSON.parse(lines[0]).chain).toHaveLength(1);
        expect(() => createDiagnosticLogger(() => { throw new Error('disk full'); })('x', new Error('y'))).not.toThrow();
        expect(redact('Bearer abc.def')).toBe('Bearer [redacted]');
    });
});

describe('hosted app failure diagnostics', () => {
    let signer;
    let server;
    let baseUrl;
    let diagnostics;

    beforeAll(async () => {
        signer = await createSigner();
        const config = testConfig();
        const verifier = createTokenVerifier({
            issuer: ISSUER, jwksUrl: config.jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID, fetchImpl: signer.fetchImpl,
        });
        const throwing = { getJson: async () => { throw new TypeError(`unexpected shape for Bearer ${FAKE_JWT}`); } };
        const app = createApp({
            config, verifier, logWrite: () => {}, diagnosticWrite: (line) => diagnostics.push(line), toolOptions: { consoleClient: throwing },
        });
        await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(() => new Promise((resolve) => server.close(resolve)));
    beforeEach(() => { diagnostics = []; });

    test('a tool that throws is logged with its cause and the client gets the generic answer', async () => {
        const token = await signer.sign();
        const res = await fetch(`${baseUrl}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_account_status', arguments: {} } }),
        });
        const body = await res.json();
        expect(body.result.isError).toBe(true);
        expect(body.result.content[0].text).toBe('The tool failed unexpectedly. Try again later.');
        expect(diagnostics).toHaveLength(1);
        const entry = JSON.parse(diagnostics[0]);
        expect(entry.event).toBe('tool_failed:get_account_status');
        expect(entry.chain[0].name).toBe('TypeError');
        expect(diagnostics[0]).not.toContain('eyJ');
        expect(diagnostics[0]).not.toContain(token);
    });
});

describe('token verifier diagnostics', () => {
    test('a failed key download is logged with its cause, and the token is not', async () => {
        const signer = await createSigner();
        const logged = [];
        const verifier = createTokenVerifier({
            issuer: ISSUER, jwksUrl: `${ISSUER}/certs`, resourceUrl: RESOURCE, clientId: CLIENT_ID,
            fetchImpl: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND auth.example.test'), { code: 'ENOTFOUND' }); },
            logFailure: (event, err) => logged.push({ event, err }),
        });
        const token = await signer.sign();
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Could not load the sign-in keys');
        expect(logged).toHaveLength(1);
        expect(logged[0].event).toBe('jwks_load_failed');
        expect(logged[0].err.cause.code).toBe('ENOTFOUND');
        expect(JSON.stringify(logged[0].err.cause.message)).not.toContain(token);
    });
});
