'use strict';

const { createTokenVerifier } = require('../../hosted/tokenVerifier');
const { createSigner, signRaw, rsaKeyPair, ISSUER, RESOURCE, CLIENT_ID, KID } = require('./helpers');

function makeVerifier(signer, extra = {}) {
    return createTokenVerifier({
        issuer: ISSUER,
        jwksUrl: `${ISSUER}/protocol/openid-connect/certs`,
        resourceUrl: RESOURCE,
        clientId: CLIENT_ID,
        fetchImpl: signer.fetchImpl,
        ...extra,
    });
}

describe('hosted token verifier', () => {
    let signer;
    let verifier;

    beforeAll(() => {
        signer = createSigner();
        verifier = makeVerifier(signer);
    });

    test('accepts a good token and returns the subject and expiry', async () => {
        const token = signer.sign({ scope: 'openid profile' });
        const info = await verifier.verifyAccessToken(token);
        expect(info.extra.sub).toBe('user-1');
        expect(info.clientId).toBe(CLIENT_ID);
        expect(info.scopes).toEqual(['openid', 'profile']);
        expect(info.expiresAt).toBeGreaterThan(Date.now() / 1000);
        expect(info.token).toBe(token);
    });

    test('accepts a token whose aud lists the resource among others', async () => {
        await expect(verifier.verifyAccessToken(signer.sign({ aud: ['account', RESOURCE] }))).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
    });

    const refusals = [
        ['the wrong issuer', { iss: 'https://elsewhere.example.test/realms/demo' }],
        ['no audience', { aud: undefined }],
        ['an audience without the resource', { aud: 'https://mcp.example.test/other' }],
        ['another client (azp)', { azp: 'another-client' }],
        ['no azp', { azp: undefined }],
        ['an ID token (typ ID)', { typ: 'ID' }],
        ['a refresh token (typ Refresh)', { typ: 'Refresh' }],
        ['no typ', { typ: undefined }],
        ['no subject', { sub: undefined }],
        ['an empty subject', { sub: '' }],
        ['no expiry', { exp: undefined }],
        ['an expired token', { exp: Math.floor(Date.now() / 1000) - 3600 }],
        ['a token not yet valid', { nbf: Math.floor(Date.now() / 1000) + 3600 }],
    ];
    test.each(refusals)('refuses %s', async (_label, claims) => {
        await expect(verifier.verifyAccessToken(signer.sign(claims))).rejects.toThrow('Token not accepted');
    });

    test('refuses a token signed by another key', async () => {
        const other = rsaKeyPair();
        await expect(verifier.verifyAccessToken(signer.sign({}, { key: other.privateKey }))).rejects.toThrow('Token not accepted');
    });

    test('refuses an unknown key id', async () => {
        const payload = { iss: ISSUER, aud: RESOURCE, azp: CLIENT_ID, typ: 'Bearer', sub: 'u', exp: Math.floor(Date.now() / 1000) + 60 };
        const token = signRaw({ alg: 'RS256', kid: 'not-published' }, payload, signer.privateKey);
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    // Each of these carries a genuine RS256 signature over its own header and payload, so only
    // the check named in the test can refuse it.
    const validClaims = () => ({ iss: ISSUER, aud: RESOURCE, azp: CLIENT_ID, typ: 'Bearer', sub: 'u', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 });

    test.each(['none', 'HS256', 'RS512', 'ES256', undefined])('refuses header alg %s even with a valid signature', async (alg) => {
        const token = signRaw({ alg, kid: KID }, validClaims(), signer.privateKey);
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('the same token with alg RS256 is accepted, so the cases above fail only on alg', async () => {
        await expect(verifier.verifyAccessToken(signRaw({ alg: 'RS256', kid: KID }, validClaims(), signer.privateKey))).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
    });

    test('refuses a header with crit', async () => {
        const token = signRaw({ alg: 'RS256', kid: KID, crit: ['foo'], foo: 1 }, validClaims(), signer.privateKey);
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test.each([['a string', 'x'], ['far in the future', 9999999999], ['null', null]])('refuses an iat that is %s', async (_label, iat) => {
        await expect(verifier.verifyAccessToken(signer.sign({ iat }))).rejects.toThrow('Token not accepted');
    });

    test('refuses a token with no iat', async () => {
        await expect(verifier.verifyAccessToken(signer.sign({ iat: undefined }))).rejects.toThrow('Token not accepted');
    });

    test('refuses garbage and non-string tokens', async () => {
        for (const bad of ['not-a-token', 'a.b.c', '', 12345, undefined, null, {}]) {
            await expect(verifier.verifyAccessToken(bad)).rejects.toThrow('Token not accepted');
        }
    });

    describe('strict base64url', () => {
        const parts = () => signer.sign().split('.');
        const standard = (segment) => Buffer.from(segment, 'base64url').toString('base64');

        test('the unmodified token is accepted', async () => {
            await expect(verifier.verifyAccessToken(parts().join('.'))).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
        });

        test.each([
            ['padding on the signature', ([h, p, s]) => `${h}.${p}.${s}=`],
            ['stray characters on the signature', ([h, p, s]) => `${h}.${p}.${s}!!`],
            ['the standard alphabet on the signature', ([h, p, s]) => `${h}.${p}.${standard(s)}`],
            ['a plus sign in the payload', ([h, p, s]) => `${h}.${p.slice(0, 4)}+${p.slice(5)}.${s}`],
            ['padding on the header', ([h, p, s]) => `${h}=.${p}.${s}`],
            ['a newline inside the payload', ([h, p, s]) => `${h}.${p.slice(0, 4)}\n${p.slice(4)}.${s}`],
        ])('refuses %s', async (_label, build) => {
            await expect(verifier.verifyAccessToken(build(parts()))).rejects.toThrow('Token not accepted');
        });

        test('refuses a signature spelled with non-canonical trailing bits', async () => {
            const [h, p, s] = parts();
            const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
            // 256 bytes encode to 342 characters; the last carries 4 unused bits that must be zero.
            const last = alphabet.indexOf(s[s.length - 1]);
            const altered = alphabet[last ^ 1];
            expect(Buffer.from(s.slice(0, -1) + altered, 'base64url').equals(Buffer.from(s, 'base64url'))).toBe(true);
            await expect(verifier.verifyAccessToken(`${h}.${p}.${s.slice(0, -1)}${altered}`)).rejects.toThrow('Token not accepted');
        });
    });
});

describe('hosted token verifier: key loading', () => {
    const signer = createSigner();

    function failing(error) {
        return makeVerifier(signer, { fetchImpl: async () => { throw error; } });
    }
    function withCode(code) {
        return Object.assign(new Error('boom'), { code });
    }

    const keyFailures = [
        ['a refused connection', () => failing(withCode('ECONNREFUSED'))],
        ['a name that does not resolve', () => failing(withCode('ENOTFOUND'))],
        ['a TLS failure', () => failing(withCode('CERT_HAS_EXPIRED'))],
        ['a timeout', () => failing(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))],
        ['a non-200 answer', () => makeVerifier(signer, { fetchImpl: async () => ({ status: 503, text: async () => '' }) })],
        ['an answer that is not JSON', () => makeVerifier(signer, { fetchImpl: async () => ({ status: 200, text: async () => '<html>' }) })],
        ['a key set with no keys list', () => makeVerifier(signer, { fetchImpl: async () => ({ status: 200, text: async () => '{"nothing":1}' }) })],
    ];
    test.each(keyFailures)('%s is a server error, never a sign-in rejection', async (_label, build) => {
        const verifier = build();
        const error = await verifier.verifyAccessToken(signer.sign()).catch((err) => err);
        expect(error.errorCode).toBe('server_error');
        expect(error.message).toBe('Could not load the sign-in keys');
    });

    test('a real connection to a closed port is a server error', async () => {
        const verifier = createTokenVerifier({
            issuer: ISSUER, jwksUrl: 'http://127.0.0.1:1/certs', resourceUrl: RESOURCE, clientId: CLIENT_ID,
        });
        const error = await verifier.verifyAccessToken(signer.sign()).catch((err) => err);
        expect(error.errorCode).toBe('server_error');
    });

    test('keys are fetched once and reused, and an unknown key id does not refetch within the cooldown', async () => {
        let fetches = 0;
        let clock = 1000000;
        const verifier = makeVerifier(signer, {
            now: () => clock,
            fetchImpl: async () => { fetches += 1; return { status: 200, text: async () => signer.jwksBody }; },
        });
        const token = () => signer.sign({ exp: Math.floor(clock / 1000) + 600, iat: Math.floor(clock / 1000) });
        await verifier.verifyAccessToken(token());
        await verifier.verifyAccessToken(token());
        expect(fetches).toBe(1);
        const unknown = signRaw({ alg: 'RS256', kid: 'other' }, {}, signer.privateKey);
        await expect(verifier.verifyAccessToken(unknown)).rejects.toThrow('Token not accepted');
        expect(fetches).toBe(1);
        clock += 31000;
        await expect(verifier.verifyAccessToken(unknown)).rejects.toThrow('Token not accepted');
        expect(fetches).toBe(2);
    });

    test('a known key still verifies when a refresh fails after the cache has expired', async () => {
        let clock = 1000000;
        let healthy = true;
        const verifier = makeVerifier(signer, {
            now: () => clock,
            fetchImpl: async () => {
                if (!healthy) throw withCode('ECONNREFUSED');
                return { status: 200, text: async () => signer.jwksBody };
            },
        });
        const token = () => signer.sign({ exp: Math.floor(clock / 1000) + 600, iat: Math.floor(clock / 1000) });
        await verifier.verifyAccessToken(token());
        healthy = false;
        clock += 11 * 60 * 1000;
        await expect(verifier.verifyAccessToken(token())).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
    });
});
