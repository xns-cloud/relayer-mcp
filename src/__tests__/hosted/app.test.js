'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createApp } = require('../../hosted/app');
const { createMessageSource, DEFAULT_FILE } = require('../../hosted/messages');
const { createTokenVerifier } = require('../../hosted/tokenVerifier');
const { createSigner, testConfig, ISSUER, RESOURCE, CLIENT_ID } = require('./helpers');
const { wire } = require('./fakeDemoServer');
const pkg = require('../../../package.json');

const EXPECTED_TOOLS = ['demo_get_object', 'demo_list_objects', 'demo_put_object', 'diagnose_relayer_endpoint', 'estimate_storage_cost', 'get_account_status', 'get_relayer_setup_bundle', 'list_my_relayers', 'set_up_xns_account', 'welcome_to_xns'];
const SIGN_IN_TOOLS = ['set_up_xns_account', 'get_account_status', 'list_my_relayers', 'diagnose_relayer_endpoint'];
const INITIALIZE = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } };
const PRICING = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'hosted', 'data', 'pricing.json'), 'utf8'));

// fetch cannot send a body with GET, so this goes through http.request.
function getWithBody(url, body) {
    return new Promise((resolve, reject) => {
        const req = http.request(url, { method: 'GET', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { text += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, text }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

function rpc(method, params, id = 1) {
    return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

describe('hosted app', () => {
    let signer;
    let server;
    let baseUrl;
    let logLines;
    let consoleCalls;
    let consoleRequests;
    let consoleAnswers;

    // The account service stand-in answers by path and by which bearer token called.
    async function fakeConsole(url, init) {
        const token = init.headers.Authorization.replace('Bearer ', '');
        const route = new URL(url).pathname;
        consoleCalls.push({ route, token, redirect: init.redirect });
        consoleRequests.push({ method: init.method, contentType: init.headers['Content-Type'], body: init.body });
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
        consoleRequests = [];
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
                resource_name: 'XNS Cloud Storage',
                resource_documentation: 'https://docs.example.test/readme',
            });
        }
    });

    test('a sign-in tool called with no token gets 401 with the resource_metadata pointer', async () => {
        for (const name of SIGN_IN_TOOLS) {
            const res = await post(rpc('tools/call', { name, arguments: {} }));
            expect(res.status).toBe(401);
            const header = res.headers.get('www-authenticate');
            expect(header).toMatch(/^Bearer error="invalid_token"/);
            expect(header).toContain('resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"');
        }
        expect(consoleCalls).toEqual([]);
    });

    test('with no token: a session starts, the ten tools are listed and the open tools answer', async () => {
        expect((await post(rpc('initialize', INITIALIZE))).status).toBe(200);
        expect((await post(rpc('ping', {}))).status).toBe(200);
        const openReads = [
            ['resources/list', {}, (r) => expect(r.resources.map((x) => x.uri)).toEqual([expect.stringMatching(/^ui:\/\/xns\/concierge-[0-9a-f]{12}\.html$/)])],
            ['resources/templates/list', {}, (r) => expect(r.resourceTemplates).toEqual([])],
            ['resources/read', { uri: require('../../hosted/concierge').PAGE_URI }, (r) => expect(r.contents[0].mimeType).toBe('text/html;profile=mcp-app')],
            ['prompts/list', {}, (r) => expect(r.prompts.map((x) => x.name)).toEqual(['get_started'])],
            ['prompts/get', { name: 'get_started' }, (r) => expect(r.messages).toHaveLength(1)],
        ];
        for (const [method, params, check] of openReads) {
            const res = await post(rpc(method, params));
            expect(res.status).toBe(200);
            const reply = await res.json();
            expect(reply.error).toBeUndefined();
            check(reply.result);
        }
        const listed = await post(rpc('tools/list', {}));
        expect(listed.status).toBe(200);
        expect((await listed.json()).result.tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOLS);
        const calls = [['welcome_to_xns', {}], ['estimate_storage_cost', { terabytes: 5 }], ['get_relayer_setup_bundle', { target: 'local' }], ['demo_list_objects', {}], ['demo_get_object', { name: 'a.txt' }]];
        for (const [name, args] of calls) {
            const result = await callTool(name, args);
            expect(result.isError).toBeFalsy();
        }
        expect(consoleCalls).toEqual([]);
    });

    test('with no token everything else is refused: other methods, unknown tools, batches, odd shapes', async () => {
        const open = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
        const bodies = [
            rpc('logging/setLevel', { level: 'info' }),
            rpc('completion/complete', {}),
            rpc('tools/call', { name: 'no_such_tool', arguments: {} }),
            rpc('tools/call', { name: ['estimate_storage_cost'], arguments: { terabytes: 5 } }),
            rpc('tools/call', { arguments: {} }),
            rpc('tools/call', null),
            JSON.stringify([open]),
            JSON.stringify([open, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_account_status', arguments: {} } }]),
            JSON.stringify({ jsonrpc: '2.0', id: 1 }),
        ];
        for (const body of bodies) expect((await post(body)).status).toBe(401);
        expect(consoleCalls).toEqual([]);
    });

    // Clients open a GET stream right after starting a session. A 401 there would start sign-in
    // at connect, so it gets the same 405 a signed-in client gets, and nothing is served.
    test('a GET or DELETE gets 405 with no sign-in challenge, whatever it carries and with any token or none', async () => {
        const tokens = [undefined, signer.sign(), signer.sign({}, { expiresInSeconds: -60 }), 'garbage'];
        for (const method of ['GET', 'DELETE']) {
            for (const token of tokens) {
                const res = await fetch(`${baseUrl}/mcp`, { method, headers: { Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
                expect(res.status).toBe(405);
                expect(res.headers.get('allow')).toBe('POST');
                expect(res.headers.get('www-authenticate')).toBeNull();
            }
        }
        for (const body of [rpc('tools/list', {}), rpc('tools/call', { name: 'get_account_status', arguments: {} })]) {
            const answer = await getWithBody(`${baseUrl}/mcp`, body);
            expect(answer.status).toBe(405);
            expect(JSON.parse(answer.text)).toEqual({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
        }
        expect(consoleCalls).toEqual([]);
    });

    // Claude Code sends this before initialize. A 401 here made it mark the whole connector as
    // needing sign-in and hide every tool, so it must reach the MCP server like initialize does.
    test('with no token the server/discover probe is not answered with a sign-in challenge', async () => {
        const probe = JSON.stringify({ jsonrpc: '2.0', id: 'server-discover-probe-1', method: 'server/discover', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } });
        const res = await post(probe);
        expect(res.status).not.toBe(401);
        expect(res.headers.get('www-authenticate')).toBeNull();
        expect((await res.json()).error.code).toBe(-32601);
        // A bad token does not change that.
        const withBadToken = await post(probe, 'garbage');
        expect(withBadToken.status).not.toBe(401);
        expect(withBadToken.headers.get('www-authenticate')).toBeNull();
    });

    test('requests without sign-in share a budget; past it they get 429 and signed-in calls still pass', async () => {
        let clock = 1000;
        const config = testConfig();
        const verifier = createTokenVerifier({
            issuer: ISSUER, jwksUrl: config.jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID, fetchImpl: signer.fetchImpl,
        });
        const limited = createApp({ config, verifier, logWrite: () => {}, fetchImpl: fakeConsole, anonymousBudget: { burst: 2, perSecond: 1, now: () => clock } });
        const listener = await new Promise((resolve) => { const l = limited.listen(0, '127.0.0.1', () => resolve(l)); });
        const url = `http://127.0.0.1:${listener.address().port}/mcp`;
        const send = (body, token) => fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body,
        });
        try {
            expect((await send(rpc('tools/list', {}))).status).toBe(200);
            expect((await send(rpc('tools/list', {}))).status).toBe(200);
            const refused = await send(rpc('tools/list', {}));
            expect(refused.status).toBe(429);
            expect(refused.headers.get('retry-after')).toBe('1');
            // A sign-in tool without a token still gets the 401, and a signed-in call is not counted.
            expect((await send(rpc('tools/call', { name: 'get_account_status', arguments: {} }))).status).toBe(401);
            expect((await send(rpc('tools/list', {}), await signer.sign())).status).toBe(200);
            clock += 1000;
            expect((await send(rpc('tools/list', {}))).status).toBe(200);
            expect((await send(rpc('tools/list', {}))).status).toBe(429);
        } finally {
            await new Promise((resolve) => listener.close(resolve));
        }
    });

    test('a bad token does not stop an open tool, and is refused on an account tool', async () => {
        const wrongClient = await signer.sign({ azp: 'another-client' });
        for (const token of [wrongClient, 'garbage']) {
            expect((await callTool('estimate_storage_cost', { terabytes: 5 }, token)).isError).toBeFalsy();
            expect((await post(rpc('initialize', INITIALIZE), token)).status).toBe(200);
            expect((await post(rpc('tools/call', { name: 'get_account_status', arguments: {} }), token)).status).toBe(401);
        }
        expect(consoleCalls).toEqual([]);
    });

    /** A second app on its own port, for a test that needs its own budget, keys or fetch. */
    async function withApp(options, run) {
        const config = testConfig();
        const verifier = options.verifier ?? createTokenVerifier({
            issuer: ISSUER, jwksUrl: config.jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID, fetchImpl: signer.fetchImpl,
        });
        const own = createApp({ config, logWrite: () => {}, diagnosticWrite: () => {}, fetchImpl: fakeConsole, ...options, verifier });
        const listener = await new Promise((resolve) => { const l = own.listen(0, '127.0.0.1', () => resolve(l)); });
        const address = `http://127.0.0.1:${listener.address().port}/mcp`;
        const send = (body, token) => fetch(address, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body,
        });
        try {
            await run(send, address);
        } finally {
            await new Promise((resolve) => listener.close(resolve));
        }
    }

    test('ten people connecting at the same moment all fit the shared budget, which ends at 240 requests and refills at 60 a second', async () => {
        let clock = 1000;
        await withApp({ anonymousBudget: { now: () => clock } }, async (send) => {
            const person = () => Promise.all(Array.from({ length: 11 }, () => send(rpc('tools/list', {}))));
            const people = await Promise.all(Array.from({ length: 10 }, person));
            expect(people.flat().map((res) => res.status)).toEqual(Array(110).fill(200));
            const rest = await Promise.all(Array.from({ length: 130 }, () => send(rpc('ping', {}))));
            expect(rest.map((res) => res.status)).toEqual(Array(130).fill(200));
            const over = await send(rpc('tools/list', {}));
            expect(over.status).toBe(429);
            expect(await over.json()).toEqual({ jsonrpc: '2.0', error: { code: -32000, message: 'Too many requests without sign-in. Try again shortly.' }, id: null });
            clock += 1000;
            const next = [];
            for (let i = 0; i < 61; i += 1) next.push((await send(rpc('ping', {}))).status);
            expect(next).toEqual([...Array(60).fill(200), 429]);
        });
    }, 30000);

    test('a token that has expired, is garbage or can\'t be checked counts as none on an open request only', async () => {
        const keysNotReachable = () => createTokenVerifier({
            issuer: ISSUER, jwksUrl: testConfig().jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID,
            fetchImpl: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); },
        });
        const { response } = wire.exchanges.firstSave;
        const fakeDemo = async () => new Response(JSON.stringify(response.body), { status: response.status });
        const cases = [
            [await signer.sign({}, { expiresInSeconds: -60 }), undefined, 401],
            ['garbage', undefined, 401],
            [await signer.sign(), keysNotReachable(), 500],
        ];
        for (const [token, verifier, refusal] of cases) {
            await withApp({ verifier, fetchImpl: fakeDemo, anonymousBudget: { burst: 3, now: () => 1000 } }, async (send) => {
                expect((await send(rpc('initialize', INITIALIZE), token)).status).toBe(200);
                expect((await send(rpc('tools/list', {}), token)).status).toBe(200);
                const saved = await send(rpc('tools/call', { name: 'demo_put_object', arguments: { name: 'notes/plan.md', content: '# Plan\n' } }), token);
                expect(JSON.parse((await saved.json()).result.content[0].text).saved).toBe(true);
                // The three took the whole budget, so they were counted as requests without sign-in.
                expect((await send(rpc('tools/list', {}), token)).status).toBe(429);
                const account = await send(rpc('tools/call', { name: 'set_up_xns_account', arguments: {} }), token);
                expect(account.status).toBe(refusal);
                if (refusal === 401) expect(account.headers.get('www-authenticate')).toMatch(/^Bearer error="invalid_token"/);
                else expect(account.headers.get('www-authenticate')).toBeNull();
            });
        }
    });

    test('a client that still holds an expired sign-in connects and saves a file, and no sign-in page opens', async () => {
        const { response } = wire.exchanges.firstSave;
        const fakeDemo = async () => new Response(JSON.stringify(response.body), { status: response.status });
        await withApp({ fetchImpl: fakeDemo }, async (_send, address) => {
            const answers = [];
            const signInPages = [];
            // The client's own network: the connector's public name leads to the app here, and the
            // identity provider's to its metadata, so a client that wants sign-in can start it.
            const fetchHere = async (input, init) => {
                const url = new URL(input);
                if (url.origin === new URL(RESOURCE).origin) {
                    const res = await fetch(new URL(url.pathname, address), init);
                    if (url.pathname === '/mcp') answers.push(`${init.method} ${res.status}`);
                    return res;
                }
                if (!url.pathname.includes('.well-known')) return new Response(null, { status: 404 });
                return Response.json({
                    issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`,
                    response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
                });
            };
            const authProvider = {
                redirectUrl: 'http://localhost:1234/callback',
                clientMetadata: { redirect_uris: ['http://localhost:1234/callback'] },
                clientInformation: () => ({ client_id: CLIENT_ID }),
                tokens: () => ({ access_token: signer.sign({}, { expiresInSeconds: -60 }), token_type: 'Bearer' }),
                saveTokens: () => {},
                saveCodeVerifier: () => {},
                codeVerifier: () => 'v',
                redirectToAuthorization: (url) => { signInPages.push(url.pathname); },
            };
            const client = new Client({ name: 't', version: '1' });
            try {
                await client.connect(new StreamableHTTPClientTransport(new URL(RESOURCE), { authProvider, fetch: fetchHere }));
                const saved = await client.callTool({ name: 'demo_put_object', arguments: { name: 'notes/plan.md', content: '# Plan\n' } });
                expect(JSON.parse(saved.content[0].text).saved).toBe(true);
                // The client opens its GET stream on its own, right after connecting.
                while (!answers.some((answer) => answer.startsWith('GET'))) await new Promise((resolve) => { setTimeout(resolve, 20); });
                await new Promise((resolve) => { setTimeout(resolve, 200); });
                expect({ answers: answers.filter((answer) => answer.startsWith('GET')), signInPages }).toEqual({ answers: ['GET 405'], signInPages: [] });
            } finally {
                await client.close();
            }
        });
    });

    const SETUP_ACCOUNT = { id: 'a1', name: 'Primary Account', plan: { id: 'D2-PG-UNL', kind: 'twelve', usdPerTb: 12, secret: 'x' }, chargesThisMonthUsd: 0, suspended: false, freeTier: { consumedAt: null, enforcedAt: null }, apiKey: 'k' };

    test('set_up_xns_account creates the account on the chosen plan and returns it with the steps', async () => {
        consoleAnswers = () => ({ body: { created: true, totalThisMonthUsd: null, accounts: [SETUP_ACCOUNT], internal: 'x' } });
        const token = await signer.sign();
        const result = await callTool('set_up_xns_account', { plan: 'twelve', relayerLocation: 'new_cloud_server' }, token);
        expect(result.isError).toBeFalsy();
        expect(consoleCalls).toEqual([{ route: '/api/mcp/account-setup', token, redirect: 'manual' }]);
        expect(consoleRequests).toEqual([{ method: 'POST', contentType: 'application/json', body: JSON.stringify({ plan: 'twelve' }) }]);

        const report = JSON.parse(result.content[0].text);
        expect(Object.keys(report)).toEqual(['account', 'messages', 'plans', 'unit', 'pricingVersion', 'steps', 'later']);
        expect(report.account.created).toBe(true);
        expect(report.account.summary).toMatch(/^A new XNS storage account was created/);
        expect(report.account.accounts).toEqual([{ id: 'a1', name: 'Primary Account', plan: { id: 'D2-PG-UNL', kind: 'twelve', usdPerTb: 12 }, chargesThisMonthUsd: 0, suspended: false, freeTier: { consumedAt: null, enforcedAt: null } }]);
        expect(report.account.manage).toBe('Billing and payment details are in the XNS console, which https://xns.tech/pricing links to. To change plan, open a support ticket in the console.');
        expect(report.messages).toEqual(createMessageSource({ file: DEFAULT_FILE }).current({ newAccount: true }));
        expect(report.plans.map((plan) => plan.id)).toEqual(['twelve', 'six']);
        expect(report.plans.map((plan) => plan.name)).toEqual(['XNS Flow', 'XNS Hold']);
        expect(report.plans.map((plan) => plan.price)).toEqual(['$12.00 per TB per month', '$6.00 per TB per month']);
        // How the free storage is counted is said once, in the list, in the console's own words.
        expect(report.plans[1].terms).toEqual([...PRICING.six_dollar_plan.terms, 'The free 100 GB is counted as network storage (your data plus redundancy)']);
        expect(report.plans[1].fairUse).toBeUndefined();
        expect(report.plans[0].fairUse).toBe(PRICING.twelve_dollar_plan.fair_use);
        expect(report.pricingVersion).toBe(PRICING.version);
        expect(report.unit).toBe('1 TB = 1024 GB.');
        expect(report.steps.map((step) => step.step)).toEqual([1, 2, 3]);
        expect(report.steps[0].link).toBe('https://xns.tech/demo');
        expect(report.steps[1].options).toEqual([expect.objectContaining({ id: 'new_cloud_server', setupTarget: 'cloud' })]);
        expect(report.steps[2].cli.guide).toBe('https://xns.tech/setup-guide');
        expect(report.steps[2].cli.signIn).toContain('secret key');
        expect(report.steps[2].cli.signIn).toContain('your https address with a domain');
        expect(report.steps[2].address).toContain(':9000');
    });

    test('set_up_xns_account leaves an existing account as it is and says so', async () => {
        consoleAnswers = () => ({ body: { created: false, accounts: [SETUP_ACCOUNT] } });
        const result = await callTool('set_up_xns_account', {}, await signer.sign());
        expect(consoleRequests).toEqual([{ method: 'POST', contentType: 'application/json', body: '{}' }]);
        const report = JSON.parse(result.content[0].text);
        expect(report.account.created).toBe(false);
        expect(report.account.summary).toMatch(/already had an XNS storage account/);
        expect(report.steps[1].options.map((option) => option.id)).toEqual(['new_cloud_server', 'existing_server', 'this_computer']);
    });

    test('set_up_xns_account reports created only for a true answer', async () => {
        for (const created of [undefined, 'true', 1, null]) {
            consoleAnswers = () => ({ body: { created, accounts: [SETUP_ACCOUNT] } });
            const result = await callTool('set_up_xns_account', {}, await signer.sign());
            expect(JSON.parse(result.content[0].text).account.created).toBe(false);
        }
    });

    test('set_up_xns_account says so when the new account could not be read back yet', async () => {
        consoleAnswers = () => ({ body: { created: true, accounts: [], totalThisMonthUsd: null } });
        const result = await callTool('set_up_xns_account', { plan: 'six' }, await signer.sign());
        expect(result.isError).toBeFalsy();
        const report = JSON.parse(result.content[0].text);
        expect(report.account.created).toBe(true);
        expect(report.account.accounts).toEqual([]);
        expect(report.account.summary).toMatch(/was created.*could not be read yet; get_account_status/);
        expect(report.steps).toHaveLength(3);
    });

    test('set_up_xns_account refuses a plan it does not know before the account service is called', async () => {
        const refused = await callTool('set_up_xns_account', { plan: 'free' }, await signer.sign());
        expect(refused.isError).toBe(true);
        expect(consoleCalls).toEqual([]);
    });

    test('set_up_xns_account turns a failed or unreadable setup into a plain tool error', async () => {
        const token = await signer.sign();
        consoleAnswers = () => ({ status: 502, body: { error: 'Account setup unavailable' } });
        const failed = await callTool('set_up_xns_account', {}, token);
        expect(failed.isError).toBe(true);
        expect(failed.content[0].text).toMatch(/status 502/);
        const oddBodies = [
            null, [], {}, { created: true }, { created: true, accounts: 'none' },
            { created: true, accounts: [null] }, { created: true, accounts: [SETUP_ACCOUNT, 'x'] }, { created: true, accounts: [[]] },
            { created: false, accounts: [] }, { accounts: [] },
        ];
        for (const body of oddBodies) {
            consoleAnswers = () => ({ body });
            const odd = await callTool('set_up_xns_account', {}, token);
            expect(odd.isError).toBe(true);
            expect(odd.content[0].text).toMatch(/unexpected form/);
        }
    });

    test('set_up_xns_account adds the notices from the messages file, by audience, and picks up an edit', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xns-messages-'));
        const file = path.join(dir, 'messages.json');
        const write = (messages, mtime) => {
            fs.writeFileSync(file, JSON.stringify({ messages }));
            fs.utimesSync(file, mtime, mtime);
        };
        write([
            { title: 'For everyone', text: 'Shown to every caller.', link: 'https://xns.tech/demo' },
            { title: 'Welcome', text: 'Shown to a new account only.', audience: 'new_accounts' },
        ], 1000);
        const config = testConfig({ messagesFile: file });
        const verifier = createTokenVerifier({
            issuer: ISSUER, jwksUrl: config.jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID, fetchImpl: signer.fetchImpl,
        });
        const withMessages = createApp({ config, verifier, logWrite: () => {}, diagnosticWrite: () => {}, fetchImpl: fakeConsole });
        const listener = await new Promise((resolve) => { const l = withMessages.listen(0, '127.0.0.1', () => resolve(l)); });
        const token = await signer.sign();
        const messagesFor = async (created) => {
            consoleAnswers = () => ({ body: { created, accounts: [SETUP_ACCOUNT] } });
            const res = await fetch(`http://127.0.0.1:${listener.address().port}/mcp`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
                body: rpc('tools/call', { name: 'set_up_xns_account', arguments: {} }),
            });
            return JSON.parse((await res.json()).result.content[0].text).messages;
        };
        try {
            expect(await messagesFor(true)).toEqual([
                { title: 'For everyone', text: 'Shown to every caller.', link: 'https://xns.tech/demo' },
                { title: 'Welcome', text: 'Shown to a new account only.' },
            ]);
            expect((await messagesFor(false)).map((message) => message.title)).toEqual(['For everyone']);
            write([{ title: 'Changed', text: 'Edited while the server runs.' }], 2000);
            expect(await messagesFor(false)).toEqual([{ title: 'Changed', text: 'Edited while the server runs.' }]);
        } finally {
            await new Promise((resolve) => listener.close(resolve));
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('a messages file that cannot be used stops the server at start-up', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xns-messages-'));
        const file = path.join(dir, 'messages.json');
        fs.writeFileSync(file, JSON.stringify({ messages: [{ title: 'No text' }] }));
        try {
            expect(() => createApp({ config: testConfig({ messagesFile: file }), verifier: {}, logWrite: () => {} })).toThrow(/message 1: text/);
            expect(() => createApp({ config: testConfig({ messagesFile: path.join(dir, 'missing.json') }), verifier: {}, logWrite: () => {} })).toThrow();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('a token from another client lists the tools as no token does, and gets 401 on an account tool', async () => {
        for (const token of [await signer.sign({ azp: 'another-client' }), 'garbage']) {
            expect((await post(rpc('tools/list', {}), token)).status).toBe(200);
            expect((await post(rpc('tools/call', { name: 'list_my_relayers', arguments: {} }), token)).status).toBe(401);
        }
        expect(consoleCalls).toEqual([]);
    });

    test('tools/list after sign-in lists the ten tools with hints', async () => {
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
            // Two tools write, and neither removes or replaces anything.
            expect(tool.annotations.readOnlyHint).toBe(!['set_up_xns_account', 'demo_put_object'].includes(tool.name));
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
        expect(report.accounts).toEqual([{ id: 'a1', name: 'Main', plan: { id: 'six', kind: null, usdPerTb: 6 }, chargesThisMonthUsd: 1.5, suspended: false, freeTier: { consumedAt: null, enforcedAt: null } }]);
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
        consoleAnswers = () => ({ body: { accounts: [SETUP_ACCOUNT] } });
        const token = await signer.sign({ sub: 'sub-that-must-not-appear' });
        await callTool('get_account_status', {}, token);
        await callTool('estimate_storage_cost', { terabytes: 123.456 }, token);
        await callTool('get_relayer_setup_bundle', { target: 'local' }, token);
        await callTool('diagnose_relayer_endpoint', { url: 'https://10.0.0.1/secret-object-name?sig=abc' }, token);
        await post(rpc('tools/call', { name: 'get_account_status', arguments: {} }));
        await callTool('set_up_xns_account', { plan: 'twelve' }, token);
        expect(logLines).toHaveLength(6);
        const all = logLines.join('\n');
        for (const forbidden of [token, 'sub-that-must-not-appear', '123.456', 'secret-object-name', 'sig=abc', '10.0.0.1', 'Bearer']) {
            expect(all).not.toContain(forbidden);
        }
        const entries = logLines.map((line) => JSON.parse(line));
        expect(entries.map((entry) => entry.tool)).toEqual(['get_account_status', 'estimate_storage_cost', 'get_relayer_setup_bundle', 'diagnose_relayer_endpoint', 'tools/call', 'set_up_xns_account']);
        expect(entries.map((entry) => entry.outcome)).toEqual(['ok', 'ok', 'ok', 'tool_error', 'http_401', 'ok']);
        for (const entry of entries) {
            expect(Object.keys(entry).sort()).toEqual(['ms', 'outcome', 'sub', 'time', 'tool']);
            expect(typeof entry.ms).toBe('number');
        }
        expect(entries[0].sub).toMatch(/^[0-9a-f]{12}$/);
        expect(entries[4].sub).toBe('-');
        expect(entries[5].sub).toBe(entries[0].sub);
    });

    test('an unreadable body gets a plain 400-class answer and is logged', async () => {
        const res = await post('{not json', await signer.sign());
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(await res.text()).not.toMatch(/at .*\.js/);
        expect(logLines.map((line) => JSON.parse(line).outcome)).toEqual([`http_${res.status}`]);
    });

    test('an oversized body gets 413 and is logged', async () => {
        const res = await post(JSON.stringify({ pad: 'x'.repeat(1.1 * 1024 * 1024) }), await signer.sign());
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
                body: rpc('tools/call', { name: 'get_account_status', arguments: {} }),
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
