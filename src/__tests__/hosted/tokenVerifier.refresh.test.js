'use strict';

const { createTokenVerifier } = require('../../hosted/tokenVerifier');
const { createSigner, signRaw, rsaKeyPair, ISSUER, RESOURCE, CLIENT_ID } = require('./helpers');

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

describe('hosted token verifier: key refresh rules', () => {
    const signer = createSigner();
    const TEN_MINUTES = 10 * 60 * 1000;
    const tokenAt = (clock) => signer.sign({ exp: Math.floor(clock / 1000) + 3600, iat: Math.floor(clock / 1000) });

    test('an expired cache is refetched at most once per cooldown while the provider is down', async () => {
        let clock = 1000000;
        let up = true;
        let fetches = 0;
        const verifier = makeVerifier(signer, {
            now: () => clock,
            fetchImpl: async () => { fetches += 1; if (!up) throw new Error('down'); return { status: 200, text: async () => signer.jwksBody }; },
        });
        await verifier.verifyAccessToken(tokenAt(clock));
        up = false;
        clock += TEN_MINUTES + 1000;
        fetches = 0;
        for (let i = 0; i < 10; i += 1) {
            await expect(verifier.verifyAccessToken(tokenAt(clock))).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
            clock += 100;
        }
        expect(fetches).toBe(1);
    });

    test('concurrent callers share one key download', async () => {
        let fetches = 0;
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const verifier = makeVerifier(signer, {
            fetchImpl: async () => { fetches += 1; await gate; return { status: 200, text: async () => signer.jwksBody }; },
        });
        const pending = Array.from({ length: 8 }, () => verifier.verifyAccessToken(signer.sign()));
        release();
        await Promise.all(pending);
        expect(fetches).toBe(1);
    });

    test('after a failed first load, requests inside the cooldown still get a server error, not a 401', async () => {
        let clock = 1000000;
        const verifier = makeVerifier(signer, { now: () => clock, fetchImpl: async () => { throw new Error('down'); } });
        const first = await verifier.verifyAccessToken(signer.sign()).catch((err) => err);
        clock += 1000;
        const second = await verifier.verifyAccessToken(signer.sign()).catch((err) => err);
        expect(first.errorCode).toBe('server_error');
        expect(second.errorCode).toBe('server_error');
    });

    test.each([
        ['an empty list', '{"keys":[]}'],
        ['only encryption keys', JSON.stringify({ keys: [{ kty: 'RSA', kid: 'k', use: 'enc', n: 'AQAB', e: 'AQAB' }] })],
        ['only unparseable keys', JSON.stringify({ keys: [{ kty: 'RSA', kid: 'k' }] })],
    ])('a key set with %s is a server error and never replaces a good cache', async (_label, badBody) => {
        let clock = 1000000;
        let body = signer.jwksBody;
        const verifier = makeVerifier(signer, { now: () => clock, fetchImpl: async () => ({ status: 200, text: async () => body }) });
        await verifier.verifyAccessToken(tokenAt(clock));
        body = badBody;
        clock += TEN_MINUTES + 1000;
        await expect(verifier.verifyAccessToken(tokenAt(clock))).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
        clock += 31000;
        await expect(verifier.verifyAccessToken(tokenAt(clock))).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
        const cold = makeVerifier(signer, { fetchImpl: async () => ({ status: 200, text: async () => badBody }) });
        const error = await cold.verifyAccessToken(signer.sign()).catch((err) => err);
        expect(error.errorCode).toBe('server_error');
    });

    const keyShape = (changes) => {
        const pair = rsaKeyPair();
        const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', ...changes };
        const verifier = makeVerifier(signer, { fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ keys: [jwk] }) }) });
        const now = Math.floor(Date.now() / 1000);
        const claims = { iss: ISSUER, aud: RESOURCE, azp: CLIENT_ID, typ: 'Bearer', sub: 'u', iat: now, exp: now + 600 };
        return { verifier, token: signRaw({ alg: 'RS256', kid: 'k1' }, claims, pair.privateKey) };
    };

    test.each([
        ['alg RS256', { alg: 'RS256' }, true],
        ['no alg', { alg: undefined }, true],
        ['alg RS512', { alg: 'RS512' }, false],
        ['use enc', { use: 'enc' }, false],
        ['use absent', { use: undefined }, true],
        ['a non-RSA kty', { kty: 'EC' }, false],
    ])('a published key with %s', async (_label, changes, accepted) => {
        const { verifier, token } = keyShape(changes);
        if (accepted) await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({ clientId: CLIENT_ID, extra: { sub: expect.any(String) } });
        else await expect(verifier.verifyAccessToken(token)).rejects.toThrow();
    });

    test('the key set is read as a stream and cut off at the byte cap', async () => {
        let pulls = 0;
        const body = new ReadableStream({
            pull(controller) { pulls += 1; controller.enqueue(Buffer.alloc(64 * 1024, 'a')); },
        });
        const verifier = makeVerifier(signer, { fetchImpl: async () => ({ status: 200, headers: new Headers(), body }) });
        const error = await verifier.verifyAccessToken(signer.sign()).catch((err) => err);
        expect(error.errorCode).toBe('server_error');
        expect(pulls).toBeLessThan(10);
    });

    describe('the byte cap counts bytes, not characters', () => {
        const padded = (characters) => JSON.stringify({ ...JSON.parse(signer.jwksBody), pad: '€'.repeat(characters) });

        test('a valid key set padded past the cap in bytes, under it in characters, is refused', async () => {
            const text = padded(100000); // about 300 KB of bytes, 100 K characters
            expect(text.length).toBeLessThan(256 * 1024);
            expect(Buffer.byteLength(text)).toBeGreaterThan(256 * 1024);
            const verifier = makeVerifier(signer, { fetchImpl: async () => ({ status: 200, text: async () => text }) });
            const error = await verifier.verifyAccessToken(signer.sign()).catch((err) => err);
            expect(error.errorCode).toBe('server_error');
        });

        test('the same valid key set with smaller padding is accepted', async () => {
            const text = padded(1000);
            const verifier = makeVerifier(signer, { fetchImpl: async () => ({ status: 200, text: async () => text }) });
            await expect(verifier.verifyAccessToken(signer.sign())).resolves.toMatchObject({ clientId: CLIENT_ID });
        });
    });
});
