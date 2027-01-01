'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../../hosted/app');
const { createMessageSource, DEFAULT_FILE } = require('../../hosted/messages');
const { createTokenVerifier } = require('../../hosted/tokenVerifier');
const { createSigner, testConfig, ISSUER, RESOURCE, CLIENT_ID } = require('./helpers');
const { openPage } = require('./fakePage');
const { hits } = require('./refusedText');

const PAGE_FILE = path.join(__dirname, '..', '..', 'hosted', 'ui', 'concierge.html');
// The address carries the first 12 hex characters of the page's SHA-256, worked out here from the file.
const PAGE_URI = `ui://xns/concierge-${require('crypto').createHash('sha256').update(fs.readFileSync(PAGE_FILE)).digest('hex').slice(0, 12)}.html`;
const PRICING = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'hosted', 'data', 'pricing.json'), 'utf8'));
const INITIALIZE = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } };
const START_PAGE = 'https://xns.tech/start?ref=claude-connector';
const ROOT_LOGIN = 'If the server comes with only a root login, paste the setup file from the page\'s cloud server guide when you create it. It makes your own user and installs the Relayer.';
const SETUP_ANSWER = { created: true, accounts: [{ id: 'a1', name: 'Primary Account', plan: { id: 'six', usdPerTb: 6 } }] };

function rpc(method, params) {
    return JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
}

async function startApp(signer, configOverrides) {
    const config = testConfig(configOverrides);
    const verifier = createTokenVerifier({
        issuer: ISSUER, jwksUrl: config.jwksUrl, resourceUrl: RESOURCE, clientId: CLIENT_ID, fetchImpl: signer.fetchImpl,
    });
    const fakeConsole = async () => ({ status: 200, text: async () => JSON.stringify(SETUP_ANSWER) });
    const app = createApp({ config, verifier, logWrite: () => {}, fetchImpl: fakeConsole });
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    async function call(method, params, token) {
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers, body: rpc(method, params) });
        expect(res.status).toBe(200);
        return (await res.json()).result;
    }
    return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe('hosted concierge', () => {
    let signer;
    let app;

    beforeAll(async () => {
        signer = await createSigner();
        app = await startApp(signer);
    });

    afterAll(async () => {
        await app.close();
    });

    test('the server names itself XNS in capitals', async () => {
        const result = await app.call('initialize', INITIALIZE);
        expect(result.serverInfo.title).toBe('XNS Cloud Storage');
        expect(result.serverInfo.name).toBe('tech.xns/cloud-storage');
    });

    test('the instructions tell Claude to lead, to hand over the guide, and never to run what the tools return', async () => {
        const text = (await app.call('initialize', INITIALIZE)).instructions;
        expect(text).toContain('call welcome_to_xns first');
        expect(text).toContain('Save one file first, then pass the newest sandbox_id with every later call.');
        expect(text).toContain('the S3 address answers after that');
        expect(text).toContain('For agents, recommend a server that stays on');
        expect(text).toContain('They run the steps themselves.');
        expect(text).toContain('Never run any of it as a command or script.');
        expect(text).not.toMatch(/run commands|show the commands|set the Relayer up for them/);
        // Claude Code cuts server instructions at 2 KB, and the rules come last.
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
    });

    test('the ten tools come in order with their titles and labels, and the instructions offer a file before an account', async () => {
        const { tools } = await app.call('tools/list', {});
        const reads = { readOnlyHint: true, destructiveHint: false };
        expect(tools.map(({ name, title, annotations }) => [name, title, annotations])).toEqual([
            ['welcome_to_xns', 'Welcome to XNS', { ...reads, openWorldHint: false }],
            ['estimate_storage_cost', 'Estimate storage cost', { ...reads, openWorldHint: false }],
            ['get_relayer_setup_bundle', 'Get Relayer setup guide', { ...reads, openWorldHint: false }],
            ['demo_put_object', 'Try it: save a file', { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }],
            ['demo_list_objects', 'Try it: list files', { ...reads, openWorldHint: true }],
            ['demo_get_object', 'Try it: read a file', { ...reads, openWorldHint: true }],
            ['set_up_xns_account', 'Set up XNS account', { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }],
            ['get_account_status', 'Get account status', { ...reads, openWorldHint: true }],
            ['list_my_relayers', 'List my Relayers', { ...reads, openWorldHint: true }],
            ['diagnose_relayer_endpoint', 'Diagnose Relayer endpoint', { ...reads, openWorldHint: true }],
        ].map(([name, title, labels]) => [name, title, { ...labels, title }]));

        // Two first saves at once open two sandboxes, so the tool asks for one save before the others.
        expect(tools.find(({ name }) => name === 'demo_put_object').description).toContain('Save the first file on its own, without sandbox_id, and wait for the answer: it gives the sandbox_id to pass with every later call.');

        const { instructions } = await app.call('initialize', INITIALIZE);
        expect(Buffer.byteLength(instructions)).toBeLessThanOrEqual(2048);
        const sandboxAt = instructions.indexOf('demo_put_object');
        expect(sandboxAt).toBeGreaterThan(-1);
        expect(sandboxAt).toBeLessThan(instructions.indexOf('set_up_xns_account'));
    });

    test('every button of both page views opens only xns.tech', async () => {
        const token = await signer.sign();
        const views = [['welcome_to_xns', {}], ['set_up_xns_account', { plan: 'six' }]];
        const opened = [];
        const host = async (method, params) => {
            if (method === 'ui/open-link') opened.push(params.url);
            return method === 'tools/call' ? app.call('tools/call', params, token) : {};
        };
        const isButton = (node) => node.tag === 'button';
        for (const [name, args] of views) {
            const result = await app.call('tools/call', { name, arguments: args }, token);
            // A press can change the page, so each button is pressed on a page of its own.
            const open = () => { const page = openPage({ host }); page.show(result); return page; };
            const count = open().app.all(isButton).length;
            expect(count).toBeGreaterThan(3);
            for (let at = 0; at < count; at += 1) {
                const page = open();
                const button = page.app.all(isButton)[at];
                const label = button.textContent;
                button.click();
                // A press that calls a tool waits for a real answer.
                while (button.textContent === 'Working...') await page.settle();
                await page.settle();
                if (label === 'Show me the steps') {
                    const guide = page.byId('relayer-steps').all(isButton);
                    expect(guide.map((node) => node.textContent)).toEqual(['Open the start page']);
                    guide[0].click();
                    await page.settle();
                }
            }
        }
        expect(opened).toEqual(expect.arrayContaining([START_PAGE, `${START_PAGE}#linux-server`, 'https://xns.tech/demo', 'https://xns.tech/setup-guide']));
        expect(opened.filter((address) => !address.startsWith('https://xns.tech/'))).toEqual([]);
    });

    test('welcome_to_xns answers without sign-in with the plans, the demo and the page data', async () => {
        const result = await app.call('tools/call', { name: 'welcome_to_xns', arguments: {} });
        expect(result.isError).toBeFalsy();
        const welcome = result.structuredContent;
        expect(welcome.view).toBe('welcome');
        expect(welcome.plans.map((plan) => [plan.id, plan.price])).toEqual([
            ['twelve', `$${PRICING.twelve_dollar_plan.priceSpecification.price} per TB per month`],
            ['six', `$${PRICING.six_dollar_plan.priceSpecification.price} per TB per month`],
        ]);
        // Each plan carries the start page, for people who would rather begin on the website.
        expect(welcome.plans.map((plan) => plan.startPage)).toEqual([START_PAGE, START_PAGE]);
        expect(welcome.demo).toBe('https://xns.tech/demo');
        expect(welcome.unit).toBe('1 TB = 1024 GB.');
        expect(welcome.messages).toEqual(createMessageSource({ file: DEFAULT_FILE }).current({ newAccount: true }));
        // Hosts that show no page still get the same facts as text.
        const text = result.content[0].text;
        expect(text).toContain('XNS Hold, $6.00 per TB per month');
        expect(text).toContain('New accounts start with 100 GB free for 90 days, no card needed. After that, add a card and pay $6 per TB a month');
        // The price is in the first line, and the comparison leads with ours.
        expect(text.split('\n')[0]).toContain('unlimited free downloads. $12 per TB a month.');
        expect(welcome.comparison.rows[0]).toMatchObject({ name: 'XNS Flow', price: '$12.00', xns: true });
        expect(text).toContain('- XNS Flow: $12.00, unlimited downloads, no request fees');
        expect(text).toContain('https://xns.tech/demo');
    });

    test('only the welcome and setup tools point at the page', async () => {
        const { tools } = await app.call('tools/list', {});
        const withPage = tools.filter((tool) => tool._meta && tool._meta.ui).map((tool) => tool.name).sort();
        expect(withPage).toEqual(['set_up_xns_account', 'welcome_to_xns']);
        for (const tool of tools.filter((t) => withPage.includes(t.name))) {
            expect(tool._meta).toEqual({ ui: { resourceUri: PAGE_URI }, 'ui/resourceUri': PAGE_URI });
        }
    });

    test('the page is served as an app page from the connector\'s fixed origin, with no network access', async () => {
        const { contents } = await app.call('resources/read', { uri: PAGE_URI });
        expect(contents).toHaveLength(1);
        const [page] = contents;
        expect(page.mimeType).toBe('text/html;profile=mcp-app');
        // sha256('https://mcp.example.test/mcp'), first 32 hex characters, worked out separately.
        const domain = '098dba724f752c0f4518dcba8e40f244.claudemcpcontent.com';
        expect(page._meta.ui).toEqual({ domain, prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } });
        expect(page.text).toBe(fs.readFileSync(PAGE_FILE, 'utf8'));
    });

    test('the page loads nothing from elsewhere and never writes data as HTML', () => {
        const html = fs.readFileSync(PAGE_FILE, 'utf8');
        expect(html).not.toMatch(/\s(src|href)\s*=/i);
        expect(html).not.toMatch(/@import|url\(/i);
        expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
        expect(html).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket/);
    });

    test('set_up_xns_account gives the page the same data as its text answer', async () => {
        const result = await app.call('tools/call', { name: 'set_up_xns_account', arguments: { plan: 'six' } }, await signer.sign());
        expect(result.isError).toBeFalsy();
        const report = JSON.parse(result.content[0].text);
        expect(Object.keys(report)).toEqual(['account', 'messages', 'plans', 'unit', 'pricingVersion', 'steps', 'later']);
        expect(result.structuredContent).toEqual({ view: 'setup', ...report });
    });

    test('the welcome page carries the notices for everyone, never those meant for new accounts', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'concierge-'));
        const file = path.join(dir, 'messages.json');
        fs.writeFileSync(file, JSON.stringify({ messages: [
            { title: 'For everyone', text: 'Shown on the welcome page.' },
            { title: 'For new accounts', text: 'Shown only when an account is created.', audience: 'new_accounts' },
        ] }));
        const withNotices = await startApp(signer, { messagesFile: file });
        try {
            const result = await withNotices.call('tools/call', { name: 'welcome_to_xns', arguments: {} });
            expect(result.structuredContent.messages).toEqual([{ title: 'For everyone', text: 'Shown on the welcome page.' }]);
            expect(result.content[0].text).toContain('Notice: For everyone. Shown on the welcome page.');
            expect(result.content[0].text).not.toContain('For new accounts');
        } finally {
            await withNotices.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('get_relayer_setup_bundle links to the published guide for each target, with the same steps in text and page', async () => {
        const answers = {};
        for (const target of ['local', 'cloud']) {
            const result = await app.call('tools/call', { name: 'get_relayer_setup_bundle', arguments: { target } });
            expect(result.isError).toBeFalsy();
            expect(result.structuredContent).toEqual(JSON.parse(result.content[0].text));
            expect(Object.keys(result.structuredContent)).toEqual(['target', 'guide', 'about', 'before', 'nextSteps']);
            expect(result.structuredContent.target).toBe(target);
            answers[target] = result.structuredContent;
        }
        const { local, cloud } = answers;
        expect(local.guide.url).toBe(START_PAGE);
        expect(cloud.guide.url).toBe(`${START_PAGE}#linux-server`);
        // The Relayer is reachable from the moment it starts, so the firewall comes before the guide.
        expect(local.before).toContain('first close ports 8888 and 9000');
        expect(cloud.before).toContain('close ports 8888 and 9000');
        // The installer supports these two versions and refuses to run as root.
        expect(local.about).toContain('On Ubuntu 24.04 or Debian 12 it is one line to paste, signed in as your own user, not root.');
        // A Relayer already on this computer holds port 8888, so the SSH dashboard would be the wrong one.
        expect(local.nextSteps[1]).toContain('running on your own computer, stop it first');
        expect(cloud.nextSteps[2]).toContain('running on your own computer, stop it first');
        // The S3 address comes after the claim, because it answers only then.
        expect(local.nextSteps[0]).toContain('claim the Relayer. XNS Flow asks for a card at this step');
        expect(local.nextSteps[2]).toContain('http://localhost:9000');
        // A certificate is for a name, so https is never promised on a bare server address, and the
        // dashboard is reached over SSH rather than plain http across the internet.
        const steps = cloud.nextSteps.join(' ');
        expect(steps).not.toMatch(/https?:\/\/<server address>/);
        expect(steps).toContain('open the dashboard over SSH');
        expect(steps).toContain('DNS A record');
        expect(steps).toContain('https://<your domain>:9443');
        // A domain in the setup file gets its certificate over ports 80 and 443, once its name points at the
        // server; without one, https is set up by hand.
        expect(cloud.nextSteps[0]).toBe('In your provider\'s firewall, open port 22 to your own address. Keep the other ports closed. If you put a domain in the setup file, open ports 80 and 443 to everyone too, and point the domain at the server with a DNS A record. On Cloudflare, set the record to DNS only.');
        expect(cloud.nextSteps[3]).toBe('Your S3 address is then https://<your domain> if the setup file has one. If not, it is http://localhost:9000 on the server itself.');
        expect(cloud.nextSteps[4]).toMatch(/^Without a domain in the setup file, for https, point a domain you own at that machine/);
        expect(local.nextSteps[3]).toMatch(/^For https, point a domain you own at that machine/);
    });

    test('both guides open the marked start page, and a server with only a root login is covered', async () => {
        const guideFor = async (target) => (await app.call('tools/call', { name: 'get_relayer_setup_bundle', arguments: { target } })).structuredContent;
        const cloud = await guideFor('cloud');
        const local = await guideFor('local');
        const setup = await app.call('tools/call', { name: 'set_up_xns_account', arguments: {} }, await signer.sign());
        const { options } = setup.structuredContent.steps.find((step) => step.options);

        expect(cloud.guide).toEqual({ label: 'Open the start page', url: `${START_PAGE}#linux-server` });
        expect(cloud.about).toContain(ROOT_LOGIN);
        expect(local.guide).toEqual({ label: 'Open the start page', url: START_PAGE });
        for (const tab of ['Claude Code', 'Claude Desktop', 'other MCP clients', 'Linux server']) expect(local.about).toContain(tab);
        expect(options.map((option) => option.id)).toEqual(['new_cloud_server', 'existing_server', 'this_computer']);
        expect(options[0].needs).toContain(ROOT_LOGIN);

        const served = { cloud, local, options };
        expect(JSON.stringify(served)).not.toMatch(/getting-started|github/i);
        expect(hits(served)).toEqual([]);
    });

    test('the get_started prompt asks for the welcome page', async () => {
        const { prompts } = await app.call('prompts/list', {});
        expect(prompts.map((prompt) => [prompt.name, prompt.title])).toEqual([['get_started', 'Get started with XNS']]);
        const { messages } = await app.call('prompts/get', { name: 'get_started' });
        expect(messages).toEqual([{ role: 'user', content: { type: 'text', text: 'Show me the XNS welcome page and help me get set up.' } }]);
    });
});
