'use strict';

const { generateKeyPair, exportJWK, SignJWT, createLocalJWKSet } = require('jose');

const ISSUER = 'https://auth.example.test/realms/demo';
const RESOURCE = 'https://mcp.example.test/mcp';
const CLIENT_ID = 'xns-mcp';

async function createSigner() {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
    const keyResolver = createLocalJWKSet({ keys: [jwk] });

    async function sign(claims = {}, { key = privateKey, expiresIn = '10m' } = {}) {
        const payload = { azp: CLIENT_ID, sub: 'user-1', ...claims };
        const jwt = new SignJWT(payload)
            .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
            .setIssuer(ISSUER)
            .setAudience(RESOURCE)
            .setIssuedAt();
        if (expiresIn !== null) jwt.setExpirationTime(expiresIn);
        return jwt.sign(key);
    }
    return { sign, keyResolver, privateKey };
}

function testConfig(overrides = {}) {
    return {
        port: 0,
        resourceUrl: RESOURCE,
        issuer: ISSUER,
        jwksUrl: `${ISSUER}/protocol/openid-connect/certs`,
        clientId: CLIENT_ID,
        consoleBaseUrl: 'https://console.example.test',
        docsUrl: 'https://docs.example.test/readme',
        ...overrides,
    };
}

module.exports = { createSigner, testConfig, ISSUER, RESOURCE, CLIENT_ID };
