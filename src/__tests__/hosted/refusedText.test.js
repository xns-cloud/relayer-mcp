'use strict';

// Nothing the connector serves is a command or a script, and every link in it opens xns.tech. The
// rule is refused-text.json; it is run here over what a client can read from a server with its
// default settings. No request leaves this machine: the account service, the demo server, the
// name lookup and the endpoint are stand-ins.

const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { createApp } = require('../../hosted/app');
const { loadConfig } = require('../../hosted/config');
const { parseMessages, DEFAULT_FILE } = require('../../hosted/messages');
const { wire } = require('./fakeDemoServer');
const { rules, commandHits, addressHits, hits } = require('./refusedText');

const RULE_FILE = 'refused-text.json';
const { connector } = rules.addresses;

describe('the rule itself', () => {
    test.each(rules.commands.map((rule) => [rule.id, rule]))('%s finds what it refuses and passes what it allows', (_id, rule) => {
        for (const sample of rule.refuse) expect({ sample, hits: commandHits(sample, [rule]) }).toEqual({ sample, hits: [expect.any(String)] });
        for (const sample of rule.allow) expect({ sample, hits: commandHits(sample, [rule]) }).toEqual({ sample, hits: [] });
    });

    test('an address is refused or allowed as its samples say', () => {
        for (const sample of connector.refuse) expect({ sample, refused: addressHits(sample).length > 0 }).toEqual({ sample, refused: true });
        for (const sample of connector.allow) expect({ sample, hits: addressHits(sample) }).toEqual({ sample, hits: [] });
    });
});

describe('what the connector serves', () => {
    const ACCOUNT = { id: 'a1', name: 'Primary Account', plan: { id: 'six', kind: 'six', usdPerTb: 6 }, chargesThisMonthUsd: 1.5, suspended: false, freeTier: { consumedAt: null, enforcedAt: null } };
    const RELAYER = { id: 7, label: 'office', created_at: '2026-12-01T00:00:00Z', last_used_at: null, revoked_at: null, installation: { installation_state: 'active' } };
    const INITIALIZE = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } };
    const config = { ...loadConfig({}), demoChatSecret: crypto.randomBytes(24).toString('base64url') };
    const { A } = wire.sandboxId;

    let server;
    let baseUrl;
    // What the stand-ins answer next.
    let consoleAnswer;
    let demoAnswer;
    let endpoint;

    async function fakeFetch(url) {
        const { origin } = new URL(url);
        if (origin === config.consoleBaseUrl) return consoleAnswer();
        if (origin === config.demoAppUrl) return new Response(JSON.stringify(demoAnswer.body), { status: demoAnswer.status });
        throw new Error('no other server is called');
    }

    function fakeRequest(_options, onResponse) {
        const request = new EventEmitter();
        request.destroy = () => {};
        request.end = () => {
            const answer = endpoint.answers.shift();
            if (answer.code) return request.emit('error', Object.assign(new Error('failed'), { code: answer.code }));
            const response = Object.assign(new EventEmitter(), { statusCode: answer.status, headers: { 'content-type': 'application/xml' }, destroy: () => {} });
            response.socket = { authorized: true, getProtocol: () => 'TLSv1.3', getPeerCertificate: () => ({ subject: { CN: 'relayer.example.com' }, issuer: { O: 'Test CA' }, valid_to: 'Jan  1 00:00:00 2099 GMT' }) };
            onResponse(response);
            response.emit('data', Buffer.from(answer.body ?? ''));
            return answer.cutOff ? response.emit('error', new Error('cut off')) : response.emit('end');
        };
        return request;
    }

    beforeAll(async () => {
        const verifier = { verifyAccessToken: async (token) => ({ token, clientId: config.clientId, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 600, extra: { sub: 'user-1' } }) };
        const app = createApp({
            config, verifier, logWrite: () => {}, diagnosticWrite: () => {}, fetchImpl: fakeFetch,
            toolOptions: { lookup: async () => endpoint.addresses(), request: fakeRequest, logError: () => {} },
        });
        server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(() => new Promise((resolve) => server.close(resolve)));

    const post = (method, params, token) => fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const read = async (method, params) => (await post(method, params)).json();
    const call = async (name, args, token = 'signed-in') => (await (await post('tools/call', { name, arguments: args }, token)).json()).result;

    test('the instructions, the lists, the prompt and the page for developers', async () => {
        const served = {
            initialize: await read('initialize', INITIALIZE),
            tools: await read('tools/list', {}),
            prompts: await read('prompts/list', {}),
            prompt: await read('prompts/get', { name: 'get_started' }),
            resources: await read('resources/list', {}),
            metadata: await (await fetch(`${baseUrl}/.well-known/oauth-protected-resource`)).json(),
        };
        expect(served.tools.result.tools).toHaveLength(10);
        expect(hits(served)).toEqual([]);
    });

    test('the answers that come before any tool: no sign-in, and a request that is too large', async () => {
        const noSignIn = await post('tools/call', { name: 'get_account_status', arguments: {} });
        const tooLarge = await post('tools/call', { name: 'demo_put_object', arguments: { name: 'a.txt', content: 'x'.repeat(1.1 * 1024 * 1024) } });
        expect([noSignIn.status, tooLarge.status]).toEqual([401, 413]);
        expect(hits({ noSignIn: await noSignIn.json(), tooLarge: await tooLarge.json() })).toEqual([]);
    });

    test('the welcome, the prices and the guides', async () => {
        const served = {
            welcome: await call('welcome_to_xns', {}),
            cost: await call('estimate_storage_cost', { terabytes: 5 }),
            heavyDownloads: await call('estimate_storage_cost', { terabytes: 1, downloads_terabytes_per_month: 50 }),
            badCost: await call('estimate_storage_cost', { terabytes: 0 }),
            local: await call('get_relayer_setup_bundle', { target: 'local' }),
            cloud: await call('get_relayer_setup_bundle', { target: 'cloud' }),
            badTarget: await call('get_relayer_setup_bundle', { target: 'moon' }),
        };
        expect(hits(served)).toEqual([]);
    });

    test('the account tools, whatever the account service does', async () => {
        const json = (body, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
        const served = {};
        const tools = [
            ['set_up_xns_account', { plan: 'six' }, { created: true, accounts: [ACCOUNT] }],
            ['get_account_status', {}, { totalThisMonthUsd: 1.5, accounts: [ACCOUNT] }],
            ['list_my_relayers', {}, [RELAYER]],
        ];
        for (const [name, args, answer] of tools) {
            const answers = {
                good: json(answer), refused: json({}, 401), failing: json({}, 502), notReadable: json('<html>'), odd: json('7'),
                tooLarge: json('x'.repeat(1024 * 1024 + 1)), noAnswer: async () => { throw new Error('refused'); }, unexpected: async () => undefined,
            };
            for (const [what, respond] of Object.entries(answers)) {
                consoleAnswer = respond;
                served[`${name} ${what}`] = await call(name, args);
                expect({ name, what, isError: served[`${name} ${what}`].isError === true }).toEqual({ name, what, isError: what !== 'good' });
            }
        }
        for (const body of [{ created: true, accounts: [] }, { created: false, accounts: [ACCOUNT] }]) {
            consoleAnswer = json(body);
            served[`set_up_xns_account ${body.created}`] = await call('set_up_xns_account', {});
        }
        for (const relayerLocation of ['new_cloud_server', 'existing_server', 'this_computer']) {
            consoleAnswer = json({ created: false, accounts: [ACCOUNT] });
            served[`set_up_xns_account ${relayerLocation}`] = await call('set_up_xns_account', { relayerLocation });
        }
        served.badPlan = await call('set_up_xns_account', { plan: 'free' });
        expect(hits(served)).toEqual([]);
    });

    test('the endpoint check, whatever it finds', async () => {
        const ok = { status: 403, body: '<Error><Code>AccessDenied</Code></Error>' };
        const addresses = () => [{ address: '93.184.216.34', family: 4 }];
        const own = 'https://relayer.example.com:9443';
        const found = [
            [own, { addresses, answers: [ok, { status: 400, body: '<ErrorResponse><Code>MissingParameter</Code></ErrorResponse>' }] }],
            [own, { addresses, answers: [{ status: 302 }, { code: 'ECONNRESET' }] }],
            [own, { addresses, answers: [{ status: 200, cutOff: true }, { status: 200, cutOff: true }] }],
            ...['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'EPROTO', 'OTHER'].map((code) => [own, { addresses, answers: [{ code }] }]),
            [own, { addresses: () => [], answers: [] }],
            [own, { addresses: () => { throw new Error('not found'); }, answers: [] }],
            [own, { addresses: () => [{ address: '10.0.0.1', family: 4 }], answers: [] }],
            ...['http://relayer.example.com', 'https://user:word@relayer.example.com', 'not an address', 'x'.repeat(600)].map((url) => [url, { addresses, answers: [] }]),
        ];
        const served = [];
        for (const [url, next] of found) {
            endpoint = next;
            served.push(await call('diagnose_relayer_endpoint', { url }));
        }
        expect(JSON.parse(served[0].content[0].text).s3Gateway.answersAsS3).toBe(true);
        expect(hits(served)).toEqual([]);
    });

    test('the sandbox tools, whatever the demo server answers and whatever is asked', async () => {
        const served = {};
        const file = { name: 'notes/plan.md', content: '# Plan\n' };
        const calls = [['demo_put_object', file], ['demo_list_objects', {}], ['demo_get_object', { name: file.name }]];
        for (const [what, { response }] of Object.entries(wire.exchanges)) {
            demoAnswer = response;
            for (const [name, args] of calls) served[`${name} ${what}`] = await call(name, { ...args, sandbox_id: A }, null);
        }
        const text = 'x'.repeat(140000);
        demoAnswer = { status: 200, body: { ...wire.exchanges.read.response.body, size: text.length, content_base64: Buffer.from(text).toString('base64') } };
        served.tooLong = await call('demo_get_object', { name: file.name, sandbox_id: A }, null);
        served.noList = await call('demo_list_objects', {}, null);
        served.noRead = await call('demo_get_object', { name: file.name }, null);
        const refused = { badName: { name: '' }, badType: { content_type: 'text' }, badContent: { content: 'abc$', encoding: 'base64' }, tooLarge: { content: 'x'.repeat(262145) }, badEncoding: { encoding: 'hex' } };
        for (const [what, args] of Object.entries(refused)) served[what] = await call('demo_put_object', { ...file, ...args }, null);
        expect(hits(served)).toEqual([]);
    });

    test('every notice in the connector\'s own file, whatever its dates', () => {
        expect(hits(parseMessages(fs.readFileSync(DEFAULT_FILE, 'utf8')))).toEqual([]);
    });

    test('the in-chat page', async () => {
        const { result: { resources } } = await read('resources/list', {});
        expect(resources).toHaveLength(1);
        const { result: { contents: [page] } } = await read('resources/read', { uri: resources[0].uri });
        const words = page.text.replace(/<(style|script)>[^]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ');
        const links = [...page.text.matchAll(/href\s*=\s*["']([^"']*)/gi)].map(([, address]) => address);
        expect([
            ...commandHits(page.text, rules.commands.filter((rule) => rule.pageSource)),
            ...addressHits(page.text),
            ...[words, ...links].flatMap((text) => [...commandHits(text), ...addressHits(text)]),
            ...hits({ _meta: page._meta }),
        ]).toEqual([]);
    });

    test('the sample data the other tests load', () => {
        const files = fs.readdirSync(__dirname).filter((name) => name.endsWith('.json') && name !== RULE_FILE);
        expect(files).toContain('chat-sandbox-wire.json');
        expect(files.flatMap((name) => hits({ [name]: JSON.parse(fs.readFileSync(path.join(__dirname, name), 'utf8')) }))).toEqual([]);
    });
});
