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
        const PLAN_NOTE = 'The $12 plan has no free tier. If the account has no payment method, the claim page shows "Payment method required" and an "Add a payment method" button; the user adds a card, returns to the claim page and finishes there. check_claim_status polls until the claim completes, fails or its timeout runs out; its default timeout is 10 minutes, shorter than the claim, so pass timeout_ms that reaches expires_at.';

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

        test('no plan returns the bare claim URL and no payment note', async () => {
            const parsed = bodyOf(await claimAt(CLAIM_URL)({}));

            expect(parsed.claim_url).toBe(CLAIM_URL);
            expect(parsed).not.toHaveProperty('plan_note');
        });

        test('plan twelve joins a query the claim URL already has', async () => {
            const parsed = bodyOf(await claimAt(`${CLAIM_URL}?x=1`)({ plan: 'twelve' }));

            expect(parsed.claim_url).toBe('https://console.xns.tech/claim/abc?x=1&plan=twelve');
        });

        test('plan twelve on a claim URL that does not parse is an error with no URL', async () => {
            const result = await claimAt('not a url')({ plan: 'twelve' });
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

        test('plan twelve leaves the network-error reply as it is', async () => {
            const handler = registerWithHttp({
                post: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
                get: jest.fn(),
            });

            const result = await handler({ plan: 'twelve' });
            const parsed = bodyOf(result);

            expect(result.isError).toBe(true);
            expect(parsed).toEqual({ success: false, error: 'Claim initiation failed: ECONNREFUSED' });
        });
    });
});
