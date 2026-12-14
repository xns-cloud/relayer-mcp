'use strict';

/**
 * setup_cli_credentials against a Relayer on a cloud server: the configured URL and S3
 * endpoint are used, a public host needs https, and a refused host gets no request at all.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { z } = require('zod');
const { mockRelayer } = require('./helpers/mockRelayer');
const { createHttpClient } = require('../lib/httpClient');

let home;
let credsPath;

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'xns-cloud-'));
    credsPath = path.join(home, '.xns', 'credentials');
    jest.spyOn(os, 'homedir').mockReturnValue(home);
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
});

async function run({ options = {}, input = {} } = {}) {
    const relayer = mockRelayer({ keys: { access_key: 'AK-cloud', secret_key: 'SK-cloud' } });
    const acquireToken = jest.fn(async () => ({ access_token: 'T', refresh_token: 'r', expires_at: Date.now() + 3600000 }));
    let state = null;
    let tool;
    require('../tools/setupCliCredentials')(
        { registerTool: (name, config, handler) => { tool = { config, handler }; } },
        {
            acquireToken,
            _tokenStateModule: { get: () => state, set: (s) => { state = s; }, clear: () => { state = null; } },
            httpClient: relayer.httpClient,
            ...options,
        }
    );
    const args = z.object(tool.config.inputSchema).parse({ installation_id: 'cc-1', ...input });
    const reply = JSON.parse((await tool.handler(args)).content[0].text);
    return { relayer, acquireToken, reply };
}

const savedProfile = () => JSON.parse(fs.readFileSync(credsPath, 'utf8')).profiles.default;

describe('a configured cloud Relayer', () => {
    test('sends every request to the configured https URL with its own port, and saves the configured S3 endpoint', async () => {
        const { relayer, reply } = await run({ options: { relayerUiBase: 'https://relayer.example.com', s3Endpoint: 'https://s3.example.com:9443' } });

        expect(reply).toMatchObject({ success: true, s3_endpoint: 'https://s3.example.com:9443' });
        expect(relayer.calls.length).toBeGreaterThan(0);
        for (const call of relayer.calls) {
            expect(call.url.startsWith('https://relayer.example.com/api/v1/mc/')).toBe(true);
            expect(call.config.maxRedirects).toBe(0);
        }
        expect(savedProfile().endpoint).toBe('https://s3.example.com:9443');
    });

    test('with no configured S3 endpoint the saved endpoint is the Relayer host on s3_port', async () => {
        const { reply } = await run({ options: { relayerUiBase: 'https://relayer.example.com:8443' }, input: { s3_port: 9443 } });
        expect(reply.s3_endpoint).toBe('https://relayer.example.com:9443');
    });

    test('ui_port replaces the port of the configured URL', async () => {
        const { relayer } = await run({ options: { relayerUiBase: 'https://relayer.example.com' }, input: { ui_port: 8443 } });
        expect(relayer.calls[0].url).toBe('https://relayer.example.com:8443/api/v1/mc/user');
    });

    test('the default is still localhost:8888 and localhost:9000', async () => {
        const { relayer, reply } = await run();
        expect(relayer.calls[0].url).toBe('http://localhost:8888/api/v1/mc/user');
        expect(reply.s3_endpoint).toBe('http://localhost:9000');
    });

    test('a private-network Relayer over plain http is accepted', async () => {
        const { reply } = await run({ options: { relayerUiBase: 'http://192.168.1.50:8888' } });
        expect(reply.success).toBe(true);
    });
});

describe('a Relayer URL that is refused', () => {
    test.each([
        'http://relayer.example.com',
        'http://203.0.113.9:8888',
        'ftp://relayer.example.com',
        'https://user:pw@relayer.example.com',
    ])('%s: no sign-in, no request, nothing saved', async (relayerUiBase) => {
        const { relayer, acquireToken, reply } = await run({ options: { relayerUiBase } });

        expect(reply.success).toBe(false);
        expect(reply.error).toContain('Relayer URL rejected');
        expect(acquireToken).not.toHaveBeenCalled();
        expect(relayer.calls).toEqual([]);
        expect(fs.existsSync(credsPath)).toBe(false);
    });

    test('a ui_port cannot turn a refused URL into an accepted one, nor the reverse', async () => {
        const { relayer, reply } = await run({ options: { relayerUiBase: 'http://relayer.example.com:8888' }, input: { ui_port: 443 } });
        expect(reply.success).toBe(false);
        expect(relayer.calls).toEqual([]);
    });
});

describe('redirects on token-bearing requests', () => {
    test('the shared HTTP client takes maxRedirects and passes it to axios', () => {
        const axios = { create: jest.fn(() => ({})) };
        jest.isolateModules(() => {
            jest.doMock('axios', () => axios);
            require('../lib/httpClient').createHttpClient({ maxRedirects: 0 });
        });
        expect(axios.create.mock.calls[0][0].maxRedirects).toBe(0);
    });

    test('maxRedirects is left to axios when not given', () => {
        const axios = { create: jest.fn(() => ({})) };
        jest.isolateModules(() => {
            jest.doMock('axios', () => axios);
            require('../lib/httpClient').createHttpClient({});
        });
        expect(axios.create.mock.calls[0][0]).not.toHaveProperty('maxRedirects');
    });

    test('a real client built with maxRedirects 0 does not follow a redirect to another host', async () => {
        const http = require('http');
        const target = http.createServer((req, res) => { res.end(JSON.stringify({ tokenSeen: req.headers.keycloaktoken || null })); });
        await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
        const redirector = http.createServer((req, res) => {
            res.writeHead(302, { Location: `http://127.0.0.1:${target.address().port}/` });
            res.end();
        });
        await new Promise((resolve) => redirector.listen(0, '127.0.0.1', resolve));
        try {
            const client = createHttpClient({ maxRedirects: 0 });
            const reply = await client.get(`http://127.0.0.1:${redirector.address().port}/`, { headers: { keycloaktoken: 'T' } });
            expect(reply.status).toBe(302);
            expect(reply.data).not.toHaveProperty('tokenSeen');
        } finally {
            redirector.close();
            target.close();
        }
    });
});
