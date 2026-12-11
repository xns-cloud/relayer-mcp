'use strict';

describe('start_registration', () => {
    let server;

    beforeEach(() => {
        server = { registerTool: jest.fn() };
    });

    function registerWithOptions(opts = {}) {
        const { readRegistration } = require('./helpers/mockRegistration');
        const register = require('../tools/startRegistration');
        register(server, opts);
        return readRegistration(server).handler;
    }

    test('registers tool with name start_registration', () => {
        const { readRegistration } = require('./helpers/mockRegistration');
        require('../tools/startRegistration')(server);
        expect(server.registerTool).toHaveBeenCalledTimes(1);
        expect(readRegistration(server).name).toBe('start_registration');
    });

    test('returns registration_url with correct Keycloak host', async () => {
        const handler = registerWithOptions();
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.success).toBe(true);
        expect(parsed.registration_url).toContain('auth.xns.tech');
    });

    test('registration URL targets the scprime realm', async () => {
        const handler = registerWithOptions();
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.registration_url).toContain('/realms/scprime/');
    });

    test('registration URL uses relayer-native client ID', async () => {
        const handler = registerWithOptions();
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.registration_url).toContain('client_id=relayer-native');
    });

    test('registration URL points at the openid-connect/registrations endpoint', async () => {
        const handler = registerWithOptions();
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.registration_url).toContain('/protocol/openid-connect/registrations');
    });

    test('returns a message mentioning check_email_verified', async () => {
        const handler = registerWithOptions();
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.message).toContain('check_email_verified');
    });

    test('tool schema accepts only the plan', () => {
        const { readRegistration } = require('./helpers/mockRegistration');
        registerWithOptions();
        const { schema } = readRegistration(server);
        expect(Object.keys(schema)).toEqual(['plan']);
    });

    test('tool schema does not accept a password', () => {
        const { readRegistration } = require('./helpers/mockRegistration');
        registerWithOptions();
        const { schema } = readRegistration(server);
        expect(Object.keys(schema)).not.toContain('password');
    });

    test('tool description does not mention password handling', () => {
        const { readRegistration } = require('./helpers/mockRegistration');
        registerWithOptions();
        const { description } = readRegistration(server);
        expect(description.toLowerCase()).not.toContain('password');
    });

    test('registration URL includes ported loopback redirect_uri', async () => {
        const handler = registerWithOptions();
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);
        const url = new URL(parsed.registration_url);

        const redirectUri = url.searchParams.get('redirect_uri');
        expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    });

    test('registration URL includes code_challenge with method S256', async () => {
        const handler = registerWithOptions();
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);
        const url = new URL(parsed.registration_url);

        expect(url.searchParams.get('code_challenge')).toBeTruthy();
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    });

    test('two calls produce different code_challenge values', async () => {
        const handler = registerWithOptions();
        const result1 = await handler({});
        const result2 = await handler({});
        const url1 = new URL(JSON.parse(result1.content[0].text).registration_url);
        const url2 = new URL(JSON.parse(result2.content[0].text).registration_url);

        expect(url1.searchParams.get('code_challenge')).not.toBe(url2.searchParams.get('code_challenge'));
    });

    test('custom Keycloak options are respected', async () => {
        const handler = registerWithOptions({
            keycloakUrl: 'https://custom-auth.example.com/auth',
            realm: 'custom-realm',
            clientId: 'custom-client',
        });
        const result = await handler({});
        const parsed = JSON.parse(result.content[0].text);

        expect(parsed.registration_url).toContain('custom-auth.example.com');
        expect(parsed.registration_url).toContain('/realms/custom-realm/');
        expect(parsed.registration_url).toContain('client_id=custom-client');
    });

    describe('the registration URL, with a fixed code challenge', () => {
        const URL_WITHOUT_PLAN = 'https://auth.xns.tech/auth/realms/scprime/protocol/openid-connect/registrations?client_id=relayer-native&response_type=code&scope=openid&redirect_uri=http%3A%2F%2F127.0.0.1%3A41337%2Fcallback&code_challenge=CH&code_challenge_method=S256';

        async function registrationUrl(args) {
            let handler;
            jest.isolateModules(() => {
                jest.doMock('../lib/oidcAuth', () => ({
                    ...jest.requireActual('../lib/oidcAuth'),
                    generateChallenge: () => 'CH',
                }));
                handler = registerWithOptions();
            });
            const result = await handler(args);
            return JSON.parse(result.content[0].text).registration_url;
        }

        afterEach(() => jest.dontMock('../lib/oidcAuth'));

        test('plan twelve is added last and changes nothing else', async () => {
            expect(await registrationUrl({ plan: 'twelve' })).toBe(`${URL_WITHOUT_PLAN}&plan=twelve`);
        });

        test('plan six leaves the URL as it was', async () => {
            expect(await registrationUrl({ plan: 'six' })).toBe(URL_WITHOUT_PLAN);
        });

        test('no plan leaves the URL as it was', async () => {
            expect(await registrationUrl({})).toBe(URL_WITHOUT_PLAN);
        });
    });

    describe('the plan note', () => {
        const PLAN_NOTE = 'Tell the user before they open the URL: the new account starts on the $12 plan, $12.00 per TB per month (1 TB = 1024 GB), which has no free tier.';

        async function replyFor(args) {
            const result = await registerWithOptions()(args);
            return JSON.parse(result.content[0].text);
        }

        test('plan twelve adds the plan note to the reply', async () => {
            expect((await replyFor({ plan: 'twelve' })).plan_note).toBe(PLAN_NOTE);
        });

        test('plan six says the account starts on the $6 plan with its free tier', async () => {
            const { plan_note: note } = await replyFor({ plan: 'six' });
            expect(note).toContain('the $6 plan, $6.00 per TB per month (1 TB = 1024 GB), with a 100 GB free tier');
            expect(note).not.toContain('$12');
        });

        test('no plan tells the assistant to ask, naming both plans', async () => {
            const { plan_note: note } = await replyFor({});
            expect(note).toContain('No plan was passed');
            expect(note).toContain('explain the $6 plan and the $12 plan and ask which one they want');
        });
    });
});
