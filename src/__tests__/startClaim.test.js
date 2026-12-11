'use strict';

describe('start_claim', () => {
    let server;

    beforeEach(() => {
        server = { registerTool: jest.fn() };
    });

    function registerWithHttp(httpMock) {
        const { readRegistration } = require('./helpers/mockRegistration');
        const register = require('../tools/startClaim');
        register(server, { httpClient: httpMock });
        return readRegistration(server).handler;
    }

    // AC-14: success → claim_url + expires_at
    test('success → returns claim_url and expires_at', async () => {
        const handler = registerWithHttp({
            post: jest.fn().mockResolvedValue({
                status: 200,
                data: {
                    claim_id: 'claim-abc',
                    claim_url: 'https://console.xns.tech/claim/abc',
                    expires_at: '2026-05-26T12:00:00Z',
                },
            }),
            get: jest.fn(),
        });

        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(true);
        expect(parsed.claim_id).toBe('claim-abc');
        expect(parsed.claim_url).toContain('claim/abc');
        expect(parsed.expires_at).toBe('2026-05-26T12:00:00Z');
        expect(parsed.message).toContain('expires');
    });

    // AC-15a: 402 → continue_polling:false, specific message
    test('402 → continue_polling:false + payment message', async () => {
        const handler = registerWithHttp({
            post: jest.fn().mockResolvedValue({
                status: 402,
                data: { success: false, message: 'Payment required' },
            }),
            get: jest.fn(),
        });

        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(parsed.continue_polling).toBe(false);
        expect(parsed.message).toContain('payment method');
    });

    // 502 → upstream error
    test('502 → upstream error message', async () => {
        const handler = registerWithHttp({
            post: jest.fn().mockResolvedValue({
                status: 502,
                data: { success: false, error: 'Failed to initiate claim' },
            }),
            get: jest.fn(),
        });

        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(result.isError).toBe(true);
    });

    test.each([404, 429])('%i with no plan → error result and no claim_url', async (status) => {
        const handler = registerWithHttp({
            post: jest.fn().mockResolvedValue({
                status,
                data: { claim_url: 'https://console.xns.tech/claim/abc' },
            }),
            get: jest.fn(),
        });

        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(result.isError).toBe(true);
        expect(parsed).not.toHaveProperty('claim_url');
    });

    // Network error
    test('network error → error result', async () => {
        const handler = registerWithHttp({
            post: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
            get: jest.fn(),
        });

        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(false);
        expect(result.isError).toBe(true);
    });

    describe('with the plan input', () => {
        const CLAIM_URL = 'https://console.xns.tech/claim/abc';
        const CARD_NOTE = 'Adding a card to a free-tier account changes its plan, so tell the user that before they add one. If the claim page shows "Payment method required", the user clicks "Add a payment method", adds a card, returns to the claim page and finishes there. check_claim_status polls for 10 minutes by default; pass a timeout_ms that ends just before expires_at. If expires_at passes first, call start_claim again for a new link.';
        const PLAN_NOTE = 'Tell the user: a new account starts on the $12 plan, $12.00 per TB per month (1 TB = 1024 GB), which has no free tier. This does not change an existing account\'s plan. ' + CARD_NOTE;

        const answering = (status, data) => registerWithHttp({
            post: jest.fn().mockResolvedValue({ status, data }),
            get: jest.fn(),
        });
        const claimAt = (claimUrl) => answering(200, { claim_id: 'abc', claim_url: claimUrl, expires_at: '2026-05-26T12:00:00Z' });
        const bodyOf = (result) => JSON.parse(result.content[0].text);

        test('plan twelve puts plan=twelve on the claim URL and adds the payment note', async () => {
            const parsed = bodyOf(await claimAt(CLAIM_URL)({ plan: 'twelve' }));

            expect(parsed.success).toBe(true);
            expect(parsed.claim_url).toBe('https://console.xns.tech/claim/abc?plan=twelve');
            expect(parsed.plan_note).toBe(PLAN_NOTE);
        });

        test('plan six returns the bare claim URL and names the $6 plan', async () => {
            const parsed = bodyOf(await claimAt(CLAIM_URL)({ plan: 'six' }));

            expect(parsed.claim_url).toBe(CLAIM_URL);
            expect(parsed.plan_note).toContain('the $6 plan, $6.00 per TB per month (1 TB = 1024 GB), with a 100 GB free tier');
            expect(parsed.plan_note).toContain(CARD_NOTE);
        });

        test('no plan returns the bare claim URL and tells the assistant to ask', async () => {
            const parsed = bodyOf(await claimAt(CLAIM_URL)({}));

            expect(parsed.claim_url).toBe(CLAIM_URL);
            expect(parsed.plan_note).toContain('No plan was passed');
            expect(parsed.plan_note).toContain('explain the $6 plan and the $12 plan and ask which one they want');
            expect(parsed.plan_note).toContain('An existing account keeps its plan: give the user the URL.');
            expect(parsed.plan_note).toContain(CARD_NOTE);
        });

        test('plan twelve joins a query the claim URL already has', async () => {
            const parsed = bodyOf(await claimAt(`${CLAIM_URL}?x=1`)({ plan: 'twelve' }));

            expect(parsed.claim_url).toBe('https://console.xns.tech/claim/abc?x=1&plan=twelve');
        });

        test.each([
            ['plan twelve', 'not a url', { plan: 'twelve' }],
            ['plan twelve', undefined, { plan: 'twelve' }],
            ['plan six', 'not a url', { plan: 'six' }],
            ['plan six', undefined, { plan: 'six' }],
            ['no plan', undefined, {}],
        ])('%s with the claim URL %s is an error with no URL', async (_name, claimUrl, args) => {
            const result = await claimAt(claimUrl)(args);
            const parsed = bodyOf(result);

            expect(parsed.success).toBe(false);
            expect(result.isError).toBe(true);
            expect(parsed).not.toHaveProperty('claim_url');
        });

        // Each refusal carries a claim URL the reply must not pass on.
        test('plan twelve leaves the 402 reply as it is', async () => {
            const result = await answering(402, { success: false, message: 'Payment required', claim_url: CLAIM_URL })({ plan: 'twelve' });
            const parsed = bodyOf(result);

            expect(parsed.success).toBe(false);
            expect(parsed.continue_polling).toBe(false);
            expect(parsed.message).toContain('payment method');
            expect(parsed).not.toHaveProperty('claim_url');
            expect(parsed).not.toHaveProperty('plan_note');
        });

        test('plan twelve leaves the 502 reply as it is', async () => {
            const result = await answering(502, { success: false, error: 'Failed to initiate claim', claim_url: CLAIM_URL })({ plan: 'twelve' });
            const parsed = bodyOf(result);

            expect(result.isError).toBe(true);
            expect(parsed).toEqual({ success: false, error: 'Failed to initiate claim' });
        });

        test('a network error reply names the next step and not the cause', async () => {
            const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
            const handler = registerWithHttp({
                post: jest.fn().mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:8888')),
                get: jest.fn(),
            });

            const result = await handler({ plan: 'twelve' });
            const parsed = bodyOf(result);

            expect(result.isError).toBe(true);
            expect(parsed).toEqual({
                success: false,
                error: 'Claim initiation failed. Run check_relayer_health to see whether the Relayer is running, then try again.',
            });
            // The cause is logged, not sent to the client.
            expect(logged).toHaveBeenCalledWith('[start_claim] ECONNREFUSED 127.0.0.1:8888');
            logged.mockRestore();
        });
    });
});
