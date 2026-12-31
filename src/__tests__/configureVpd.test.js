'use strict';

function createIsolatedTokenState(initial = null) {
    let state = initial;
    return { get: () => state, set: (s) => { state = s; }, clear: () => { state = null; } };
}

/** GET /api/v1/config as relayer-ui answers it, cut to the two keys read here. */
function configBody(saved, shipped = saved) {
    return {
        current: { HostIO: { HOSTIO_DATA_NUM: saved[0], HOSTIO_PARITY_NUM: saved[1] } },
        defaults: { HostIO: { HOSTIO_DATA_NUM: { default: shipped[0] }, HOSTIO_PARITY_NUM: { default: shipped[1] } } },
    };
}

function configGet(dataMin, parityMin) {
    return jest.fn().mockResolvedValue({ status: 200, data: configBody([dataMin, parityMin]) });
}

/** HOSTIO's EvaluateResponse for two lists of host keys. */
function evaluated(dataHosts, parityHosts) {
    return {
        data: { matched: dataHosts, count: dataHosts.length },
        parity: { matched: parityHosts, count: parityHosts.length },
    };
}

/** A Relayer that evaluates to `answer` and accepts every apply, as HOSTIO does when each list is long enough. */
function relayerPost(answer) {
    return jest.fn().mockImplementation(async (url) => (url.endsWith('/evaluate')
        ? { status: 200, data: answer }
        : { status: 200, data: {} }));
}

function applied(post) {
    return post.mock.calls.filter(([url]) => url.endsWith('/setexpressions'));
}

/** n host keys starting at `from`, so two lists can overlap by a known amount. */
function hosts(n, from = 0) {
    return Array.from({ length: n }, (_, i) => `pk${from + i}`);
}

describe('configure_vpd', () => {
    let server;

    beforeEach(() => {
        server = { registerTool: jest.fn() };
    });

    function registerWithOptions(opts) {
        const register = require('../tools/configureVpd');
        const defaultToken = opts._tokenState !== undefined ? opts._tokenState : {
            access_token: 'valid-token',
            refresh_token: 'ref-token',
            expires_at: Date.now() + 300000,
        };
        const tokenStateMod = createIsolatedTokenState(defaultToken);
        return register(server, {
            _tokenStateModule: tokenStateMod,
            acquireToken: jest.fn().mockResolvedValue({
                access_token: 'new-token',
                refresh_token: 'ref',
                expires_at: Date.now() + 300000,
            }),
            refreshToken: jest.fn(),
            ...opts,
        });
    }

    // AC-19: defaults → "true","true"
    test('defaults → success with data_expression and parity_expression', async () => {
        registerWithOptions({
            httpClient: {
                post: jest.fn().mockResolvedValue({ status: 200, data: {} }),
                get: jest.fn(),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'true', parity_expression: 'true' });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(true);
        expect(parsed.data_expression).toBe('true');
        expect(parsed.parity_expression).toBe('true');
    });

    // Two different settings, so a number typed into the tool fails one of them.
    test.each([[80, 40, 120], [7, 3, 10]])('400 too-few-hosts → names the minimum the Relayer is set to (%i/%i)', async (dataMin, parityMin, total) => {
        registerWithOptions({
            httpClient: {
                post: jest.fn().mockResolvedValue({
                    status: 400,
                    data: { message: 'too few hosts match the expression' },
                }),
                get: configGet(dataMin, parityMin),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({
            data_expression: '"region" == "antarctica"',
            parity_expression: '"region" == "antarctica"',
        });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(parsed.too_few_hosts).toBe(true);
        expect(parsed.min_data_hosts).toBe(dataMin);
        expect(parsed.min_parity_hosts).toBe(parityMin);
        expect(parsed.min_different_hosts).toBe(total);
        expect(parsed.message).toContain(`${dataMin} data hosts`);
        expect(parsed.message).toContain(`${parityMin} parity hosts`);
        expect(parsed.message).toContain(`${total} different hosts`);
    });

    // No number is better than a wrong one.
    test.each([
        ['settings refused', jest.fn().mockResolvedValue({ status: 403, data: {} })],
        ['settings without the two keys', jest.fn().mockResolvedValue({ status: 200, data: { current: { HostIO: {} } } })],
        ['settings without the shipped values', jest.fn().mockResolvedValue({ status: 200, data: { current: configBody([80, 40]).current } })],
        ['a value that is not a count', jest.fn().mockResolvedValue({ status: 200, data: configBody(['', 40]) })],
        ['a web page instead of settings', jest.fn().mockResolvedValue({ status: 200, data: '<html></html>' })],
        // An upgrade keeps the saved split, so an old file can hold one no longer in use.
        ['a saved split the installed version does not ship', jest.fn().mockResolvedValue({ status: 200, data: configBody([48, 48], [80, 40]) })],
        ['settings request fails', jest.fn().mockRejectedValue(new Error('socket hang up'))],
    ])('too few hosts, %s → says the minimum could not be confirmed, gives no number', async (_name, get) => {
        registerWithOptions({
            httpClient: {
                post: jest.fn().mockResolvedValue({ status: 400, data: 'not enough hosts' }),
                get,
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'false', parity_expression: 'false' });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.too_few_hosts).toBe(true);
        expect(parsed.message).toContain('could not be confirmed');
        expect(parsed.message).not.toMatch(/\d/);
        expect(parsed).not.toHaveProperty('min_data_hosts');
        expect(parsed).not.toHaveProperty('min_parity_hosts');
        expect(parsed).not.toHaveProperty('min_different_hosts');
    });

    test('the description names no minimum of its own', () => {
        registerWithOptions({ httpClient: { post: jest.fn(), get: jest.fn() } });

        const { readRegistration } = require('./helpers/mockRegistration');
        expect(readRegistration(server).config.description).not.toMatch(/\d/);
    });

    // TP-25: invalid CEL → error
    test('400 invalid CEL → error mentioning syntax', async () => {
        registerWithOptions({
            httpClient: {
                post: jest.fn().mockResolvedValue({
                    status: 400,
                    data: { message: 'invalid CEL syntax' },
                }),
                get: jest.fn(),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({
            data_expression: 'bad syntax {{',
            parity_expression: 'true',
        });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(parsed.error).toContain('CEL');
        expect(result.isError).toBe(true);
    });

    // TP-23: 401 → re-auth (not silent failure)
    test('401 → triggers re-auth', async () => {
        let callCount = 0;
        const acquireMock = jest.fn().mockResolvedValue({
            access_token: 'fresh-token',
            refresh_token: 'ref',
            expires_at: Date.now() + 300000,
        });

        registerWithOptions({
            _tokenState: {
                access_token: 'expired-token',
                refresh_token: 'ref',
                expires_at: Date.now() + 300000,
            },
            acquireToken: acquireMock,
            httpClient: {
                post: jest.fn().mockImplementation(async () => {
                    callCount++;
                    if (callCount === 1) return { status: 401, data: {} };
                    return { status: 200, data: {} };
                }),
                get: jest.fn(),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'true', parity_expression: 'true' });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(true);
        expect(acquireMock).toHaveBeenCalled();
    });

    // TP-26: CEL expression shapes — wire keys are HOSTIO's {data, parity}
    // (hostio/types.go SetExpressionsRequest). The <=0.5.2 payload
    // {data_expression, parity_expression} decoded as ""/"" and HOSTIO's fix()
    // silently applied the all-hosts default. This test would pass with that
    // regression reverted ONLY if the keys drift back — keep it pinned.
    test('passes CEL expressions to the proxy endpoint with {data, parity} wire keys', async () => {
        const postMock = jest.fn().mockResolvedValue({ status: 200, data: {} });

        registerWithOptions({
            httpClient: { post: postMock, get: jest.fn() },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        await handler({
            data_expression: '"region" == "us-east"',
            parity_expression: '"region" == "eu-west"',
        });

        const [url, body] = postMock.mock.calls[0];
        expect(url).toContain('setexpressions');
        expect(body.data).toBe('"region" == "us-east"');
        expect(body.parity).toBe('"region" == "eu-west"');
        expect(body.data_expression).toBeUndefined();
        expect(body.parity_expression).toBeUndefined();
    });

    // Path contract: the proxy prepends /v1/hostio/ to the wildcard. The
    // <=0.5.2 URL carried the prefix itself → /v1/hostio/v1/hostio/... → 404.
    test('proxy URL carries no /v1/hostio/ double prefix', async () => {
        const postMock = jest.fn().mockResolvedValue({ status: 200, data: {} });

        registerWithOptions({
            httpClient: { post: postMock, get: jest.fn() },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        await handler({ data_expression: 'true', parity_expression: 'true' });

        const [url] = postMock.mock.calls[0];
        expect(url).toContain('/api/v1/proxy/hostio/setexpressions');
        expect(url).not.toContain('/proxy/hostio/v1/hostio/');
    });

    // Proxy failure wrap: HTTP 200 {success:false, state} must not read as success.
    test('proxy-wrapped failure → isError with guidance, never success', async () => {
        registerWithOptions({
            httpClient: {
                post: jest.fn().mockResolvedValue({
                    status: 200,
                    data: { success: false, state: 'upstream rejected the request' },
                }),
                get: configGet(80, 40),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'true', parity_expression: 'true' });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(result.isError).toBe(true);
        expect(parsed.message).toContain('80 data hosts and 40 parity hosts, 120 different hosts');
        expect(parsed.min_different_hosts).toBe(120);
    });

    // dry_run on a Relayer with the evaluate endpoint → counts, nothing applied
    test('dry_run → evaluate endpoint, returns matched counts', async () => {
        const postMock = jest.fn().mockResolvedValue({
            status: 200,
            data: {
                data: { matched: ['pk1', 'pk2', 'pk3'], count: 3 },
                parity: { matched: ['pk1', 'pk2'], count: 2 },
            },
        });

        registerWithOptions({
            httpClient: { post: postMock, get: jest.fn() },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({
            data_expression: '"region" == "us-east"',
            parity_expression: 'true',
            dry_run: true,
        });
        const parsed = JSON.parse(result.content[0].text);

        const [url] = postMock.mock.calls[0];
        expect(url).toContain('/api/v1/proxy/hostio/evaluate');
        expect(parsed.success).toBe(true);
        expect(parsed.preview).toBe(true);
        expect(parsed.matched_data_hosts).toBe(3);
        expect(parsed.matched_parity_hosts).toBe(2);
        // Counts only — matched pubkey arrays must not flood the context.
        expect(result.content[0].text).not.toContain('pk1');
    });

    test.each([
        ['30 hosts for both', hosts(30), hosts(30), 30, false],
        ['the same 119 hosts for both', hosts(119), hosts(119), 119, false],
        ['the same 120 hosts for both', hosts(120), hosts(120), 120, true],
        ['80 and 40 with no host in common', hosts(80), hosts(40, 80), 120, true],
        ['80 and 40 sharing one host', hosts(80), hosts(40, 79), 119, false],
        ['79 data hosts, plenty of parity hosts', hosts(79), hosts(200), 200, false],
        ['39 parity hosts, plenty of data hosts', hosts(200), hosts(39), 200, false],
    ])('dry_run with %s → counts different hosts and says whether it is enough', async (_name, dataHosts, parityHosts, different, enough) => {
        const get = configGet(80, 40);
        registerWithOptions({
            httpClient: {
                post: relayerPost(evaluated(dataHosts, parityHosts)),
                get,
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'a', parity_expression: 'b', dry_run: true });
        const parsed = JSON.parse(result.content[0].text);

        expect(get).toHaveBeenCalledWith(
            expect.stringMatching(/\/api\/v1\/config$/),
            { headers: { keycloaktoken: 'valid-token' } },
        );
        expect(parsed.success).toBe(true);
        expect(parsed.matched_different_hosts).toBe(different);
        expect(parsed.min_different_hosts).toBe(120);
        expect(parsed.meets_minimum).toBe(enough);
        expect(parsed.message).toContain('nothing was applied');
        expect(parsed.message).toContain(enough ? 'This selection meets it' : 'does not meet it');
    });

    test('dry_run when the minimum cannot be confirmed → counts still given, enough is not claimed', async () => {
        registerWithOptions({
            httpClient: {
                post: jest.fn().mockResolvedValue({
                    status: 200,
                    data: { data: { matched: hosts(300), count: 300 }, parity: { matched: hosts(300), count: 300 } },
                }),
                get: jest.fn().mockResolvedValue({ status: 500, data: {} }),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'true', parity_expression: 'true', dry_run: true });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(true);
        expect(parsed.matched_different_hosts).toBe(300);
        expect(parsed.meets_minimum).toBeNull();
        expect(parsed.message).toContain('is not known');
    });

    test('dry_run of the all-hosts default with too few hosts → does not ask for broader criteria', async () => {
        registerWithOptions({
            httpClient: { post: relayerPost(evaluated(hosts(100), hosts(100))), get: configGet(80, 40) },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'true', parity_expression: 'true', dry_run: true });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.meets_minimum).toBe(false);
        expect(parsed.message).not.toMatch(/broaden/i);
        expect(parsed.message).toContain('still be loading');
    });

    // HOSTIO checks the two counts separately and would accept these 100 hosts.
    test('apply with 100 hosts matching both, 120 needed → not sent, says uploads would fail', async () => {
        const post = relayerPost(evaluated(hosts(100), hosts(100)));
        registerWithOptions({ httpClient: { post, get: configGet(80, 40) } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'a', parity_expression: 'a' });
        const parsed = JSON.parse(result.content[0].text);

        expect(applied(post)).toHaveLength(0);
        expect(parsed.success).toBe(false);
        expect(parsed.too_few_hosts).toBe(true);
        expect(parsed.matched_different_hosts).toBe(100);
        expect(parsed.min_different_hosts).toBe(120);
        expect(parsed.message).toContain('Not applied');
        expect(parsed.message).toContain('uploads would fail');
    });

    test('apply with enough different hosts → sent once, success carries the counts', async () => {
        const post = relayerPost(evaluated(hosts(130), hosts(130)));
        registerWithOptions({ httpClient: { post, get: configGet(80, 40) } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'a', parity_expression: 'b' });
        const parsed = JSON.parse(result.content[0].text);

        expect(applied(post)).toHaveLength(1);
        expect(applied(post)[0][1]).toEqual({ data: 'a', parity: 'b' });
        expect(parsed.success).toBe(true);
        expect(parsed.meets_minimum).toBe(true);
        expect(parsed.matched_different_hosts).toBe(130);
        expect(parsed.message).not.toContain('not checked');
    });

    test.each([
        ['the minimum is not confirmed', relayerPost(evaluated(hosts(100), hosts(100))), jest.fn().mockResolvedValue({ status: 200, data: configBody([48, 48], [80, 40]) })],
        ['the Relayer has no evaluate endpoint', jest.fn().mockImplementation(async (url) => (url.endsWith('/evaluate')
            ? { status: 200, data: { success: false, state: 'upstream rejected the request' } }
            : { status: 200, data: {} })), configGet(80, 40)],
    ])('apply when %s → sent, and says the size was not checked', async (_name, post, get) => {
        registerWithOptions({ httpClient: { post, get } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'a', parity_expression: 'a' });
        const parsed = JSON.parse(result.content[0].text);

        expect(applied(post)).toHaveLength(1);
        expect(parsed.success).toBe(true);
        expect(parsed.message).toContain('was not checked');
        expect(parsed).not.toHaveProperty('meets_minimum', true);
    });

    test('apply when evaluating gets no answer → not sent', async () => {
        const post = jest.fn().mockImplementation(async (url) => {
            if (url.endsWith('/evaluate')) throw new Error('timeout of 15000ms exceeded');
            return { status: 200, data: {} };
        });
        registerWithOptions({ httpClient: { post, get: configGet(80, 40) } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'a', parity_expression: 'a' });

        expect(applied(post)).toHaveLength(0);
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('timeout of 15000ms exceeded');
    });

    test.each([
        ['preview', true],
        ['apply', undefined],
    ])('%s of a custom selection with no hosts → says the host list may still be loading', async (_name, dry_run) => {
        const post = relayerPost(evaluated([], []));
        registerWithOptions({ httpClient: { post, get: configGet(80, 40) } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'a', parity_expression: 'a', dry_run });

        expect(applied(post)).toHaveLength(0);
        expect(result.content[0].text).toContain('still be loading');
    });

    test.each([
        ['a wrapped refusal', { status: 200, data: { success: false, state: 'upstream rejected the request' } }],
        ['a 400 for too few hosts', { status: 400, data: 'too few hosts' }],
    ])('the all-hosts default refused with %s → is not told to broaden or use defaults', async (_name, answer) => {
        registerWithOptions({ httpClient: { post: jest.fn().mockResolvedValue(answer), get: configGet(80, 40) } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'true', parity_expression: 'true' });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(parsed.message).toContain('still be loading');
        expect(parsed.message).not.toMatch(/broaden|use defaults/i);
    });

    test.each(['true', '"region" == "us-east"'])('a refused token with no browser, apply of %s → gives the sign-in link', async (expression) => {
        const link = 'https://auth.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A5555%2Fcb';
        registerWithOptions({
            acquireToken: ({ onBrowserOpenFailed }) => { onBrowserOpenFailed(link); return new Promise(() => {}); },
            httpClient: {
                post: jest.fn().mockResolvedValue({ status: 401, data: {} }),
                get: jest.fn().mockResolvedValue({ status: 401, data: {} }),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: expression, parity_expression: expression });

        expect(result.content[0].text).toContain('https://auth.example/authorize');
    });

    // The default is the way back from a bad selection, so nothing may hold it.
    test.each([['true', 'true'], ['', ' true ']])('apply of the all-hosts default (%j, %j) → sent without evaluating, even when few hosts are known', async (data_expression, parity_expression) => {
        const post = relayerPost(evaluated(hosts(10), hosts(10)));
        registerWithOptions({ httpClient: { post, get: configGet(80, 40) } });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression, parity_expression });
        const parsed = JSON.parse(result.content[0].text);

        expect(post).toHaveBeenCalledTimes(1);
        expect(applied(post)).toHaveLength(1);
        expect(parsed.success).toBe(true);
        expect(parsed.message).not.toContain('not checked');
    });

    test('a token refused on every request → one sign-in, then the authentication error', async () => {
        const acquireToken = jest.fn().mockResolvedValue({ access_token: 'new', refresh_token: 'r', expires_at: Date.now() + 300000 });
        registerWithOptions({
            acquireToken,
            httpClient: {
                post: jest.fn().mockResolvedValue({ status: 401, data: {} }),
                get: jest.fn().mockResolvedValue({ status: 401, data: {} }),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({ data_expression: 'a', parity_expression: 'a' });

        expect(acquireToken).toHaveBeenCalledTimes(1);
        expect(result.isError).toBe(true);
        expect(JSON.parse(result.content[0].text).error).toContain('Authentication failed');
    });

    // dry_run against a pre-evaluate Relayer: proxy wraps HOSTIO 404 as
    // {success:false, state:'...404'} → graceful not-supported, NOT an error.
    test('dry_run on pre-evaluate Relayer → preview_supported false, no isError', async () => {
        registerWithOptions({
            httpClient: {
                post: jest.fn().mockResolvedValue({
                    status: 200,
                    data: { success: false, state: 'Request failed with status code 404' },
                }),
                get: configGet(80, 40),
            },
        });

        const { readRegistration } = require('./helpers/mockRegistration');
        const handler = readRegistration(server).handler;
        const result = await handler({
            data_expression: 'true',
            parity_expression: 'true',
            dry_run: true,
        });
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(parsed.preview_supported).toBe(false);
        expect(parsed.message).toContain('does not support VPD preview');
        expect(parsed.message).toContain('was not checked');
        expect(parsed.min_different_hosts).toBe(120);
        expect(result.isError).toBeUndefined();
    });
});
