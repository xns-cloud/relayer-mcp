'use strict';

const { generateKeyPair, SignJWT } = require('jose');
const { createTokenVerifier } = require('../../hosted/tokenVerifier');
const { createSigner, ISSUER, RESOURCE, CLIENT_ID } = require('./helpers');

describe('hosted token verifier', () => {
    let signer;
    let verifier;

    beforeAll(async () => {
        signer = await createSigner();
        verifier = createTokenVerifier({
            issuer: ISSUER,
            jwksUrl: `${ISSUER}/protocol/openid-connect/certs`,
            resourceUrl: RESOURCE,
            clientId: CLIENT_ID,
            keyResolver: signer.keyResolver,
        });
    });

    test('accepts a good token and returns the subject and expiry', async () => {
        const token = await signer.sign({ scope: 'openid profile' });
        const info = await verifier.verifyAccessToken(token);
        expect(info.extra.sub).toBe('user-1');
        expect(info.clientId).toBe(CLIENT_ID);
        expect(info.scopes).toEqual(['openid', 'profile']);
        expect(info.expiresAt).toBeGreaterThan(Date.now() / 1000);
        expect(info.token).toBe(token);
    });

    test('accepts a token whose aud lists the resource among others', async () => {
        const token = await new SignJWT({ azp: CLIENT_ID, sub: 'user-1' })
            .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
            .setIssuer(ISSUER)
            .setAudience(['account', RESOURCE])
            .setExpirationTime('10m')
            .sign(signer.privateKey);
        await expect(verifier.verifyAccessToken(token)).resolves.toBeDefined();
    });

    test('refuses a token signed by another key', async () => {
        const other = await generateKeyPair('RS256');
        const token = await signer.sign({}, { key: other.privateKey });
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses the wrong issuer', async () => {
        const token = await new SignJWT({ azp: CLIENT_ID, sub: 'user-1' })
            .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
            .setIssuer('https://elsewhere.example.test/realms/demo')
            .setAudience(RESOURCE)
            .setExpirationTime('10m')
            .sign(signer.privateKey);
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses a token with no audience', async () => {
        const token = await new SignJWT({ azp: CLIENT_ID, sub: 'user-1' })
            .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
            .setIssuer(ISSUER)
            .setExpirationTime('10m')
            .sign(signer.privateKey);
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses an audience that does not include the resource', async () => {
        const token = await new SignJWT({ azp: CLIENT_ID, sub: 'user-1' })
            .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
            .setIssuer(ISSUER)
            .setAudience('https://mcp.example.test/other')
            .setExpirationTime('10m')
            .sign(signer.privateKey);
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses another client (azp)', async () => {
        const token = await signer.sign({ azp: 'console2' });
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses a token with no azp', async () => {
        const token = await signer.sign({ azp: undefined });
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses an expired token', async () => {
        const token = await signer.sign({}, { expiresIn: Math.floor(Date.now() / 1000) - 3600 });
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses a token with no expiry', async () => {
        const token = await signer.sign({}, { expiresIn: null });
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses a token with no subject', async () => {
        const token = await signer.sign({ sub: undefined });
        await expect(verifier.verifyAccessToken(token)).rejects.toThrow('Token not accepted');
    });

    test('refuses an unsigned token and plain garbage', async () => {
        const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
        const body = Buffer.from(JSON.stringify({ iss: ISSUER, aud: RESOURCE, azp: CLIENT_ID, sub: 'x', exp: 9999999999 })).toString('base64url');
        await expect(verifier.verifyAccessToken(`${header}.${body}.`)).rejects.toThrow('Token not accepted');
        await expect(verifier.verifyAccessToken('not-a-token')).rejects.toThrow('Token not accepted');
    });

    test('a failure to load the keys is a server error, not a sign-in prompt', async () => {
        const failing = createTokenVerifier({
            issuer: ISSUER, jwksUrl: `${ISSUER}/certs`, resourceUrl: RESOURCE, clientId: CLIENT_ID,
            keyResolver: async () => { const e = new Error('down'); e.code = 'ERR_JWKS_TIMEOUT'; throw e; },
        });
        const token = await signer.sign();
        await expect(failing.verifyAccessToken(token)).rejects.toThrow('Could not load the sign-in keys');
    });
});
