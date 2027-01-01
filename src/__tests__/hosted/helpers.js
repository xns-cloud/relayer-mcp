'use strict';

const crypto = require('crypto');

const ISSUER = 'https://auth.example.test/realms/demo';
const RESOURCE = 'https://mcp.example.test/mcp';
const CLIENT_ID = 'xns-mcp';
const KID = 'test-key';

function encode(value) {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function rsaKeyPair() {
    return crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
}

/** Signs an arbitrary header and payload; the building block for odd tokens. */
function signRaw(header, payload, privateKey) {
    const input = `${encode(header)}.${encode(payload)}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
    return `${input}.${signature}`;
}

function createSigner() {
    const { publicKey, privateKey } = rsaKeyPair();
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
    const jwksBody = JSON.stringify({ keys: [jwk] });
    const fetchImpl = async () => ({ status: 200, text: async () => jwksBody });

    // Claims set to undefined are dropped from the token, which is how a test removes one.
    function sign(claims = {}, { key = privateKey, expiresInSeconds = 600 } = {}) {
        const issuedAt = Math.floor(Date.now() / 1000);
        const payload = {
            iss: ISSUER, aud: RESOURCE, azp: CLIENT_ID, typ: 'Bearer', sub: 'user-1',
            iat: issuedAt, exp: issuedAt + expiresInSeconds, ...claims,
        };
        return signRaw({ alg: 'RS256', typ: 'JWT', kid: KID }, payload, key);
    }
    return { sign, fetchImpl, privateKey, jwksBody };
}

function testConfig(overrides = {}) {
    return {
        port: 0,
        resourceUrl: RESOURCE,
        issuer: ISSUER,
        jwksUrl: `${ISSUER}/protocol/openid-connect/certs`,
        clientId: CLIENT_ID,
        consoleBaseUrl: 'https://console.example.test',
        demoAppUrl: 'https://demo.example.test',
        demoChatSecret: crypto.randomBytes(24).toString('base64url'),
        docsUrl: 'https://docs.example.test/readme',
        ...overrides,
    };
}

module.exports = { createSigner, signRaw, rsaKeyPair, testConfig, ISSUER, RESOURCE, CLIENT_ID, KID };
