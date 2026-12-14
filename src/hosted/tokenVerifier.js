'use strict';

const crypto = require('crypto');
const { InvalidTokenError, ServerError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');

const REQUIRED_ALGORITHM = 'RS256';
const REQUIRED_TOKEN_TYPE = 'Bearer'; // Keycloak access tokens carry typ "Bearer"; ID and refresh tokens do not.
const CLOCK_TOLERANCE_SECONDS = 5;
const JWKS_TIMEOUT_MS = 5000;
const JWKS_COOLDOWN_MS = 30000;
const JWKS_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
const JWKS_MAX_BYTES = 256 * 1024;
const REJECTED = 'Token not accepted';

class KeyLoadError extends Error {}

function decodeSegment(segment) {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

function parseToken(token) {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3 || parts.some((part) => part === '')) throw new InvalidTokenError(REJECTED);
    try {
        const header = decodeSegment(parts[0]);
        const payload = decodeSegment(parts[1]);
        if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') throw new Error('shape');
        return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], 'base64url') };
    } catch {
        throw new InvalidTokenError(REJECTED);
    }
}

function audienceIncludes(aud, resource) {
    if (typeof aud === 'string') return aud === resource;
    return Array.isArray(aud) && aud.includes(resource);
}

/**
 * Checks a Keycloak access token: RS256 signature against the realm's published keys, type
 * Bearer, issuer, an audience that includes this resource, authorized party equal to the
 * configured client, expiry and a subject. Keys are fetched on first use and cached.
 *
 * A token that fails a check is an InvalidTokenError (401). A failure to obtain the keys
 * (network, TLS, a bad answer, a timeout) is a ServerError (500): the user's sign-in is fine
 * and signing in again cannot help.
 *
 * @param {object} options
 * @param {string} options.issuer
 * @param {string} options.jwksUrl
 * @param {string} options.resourceUrl   must appear in the token's aud
 * @param {string} options.clientId      must equal the token's azp
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]   milliseconds, injected for tests
 */
function createTokenVerifier(options) {
    const { issuer, jwksUrl, resourceUrl, clientId } = options;
    const fetchImpl = options.fetchImpl || fetch;
    const now = options.now || Date.now;
    let keys = new Map();
    let fetchedAt = 0;
    let attemptedAt = -Infinity;
    let inFlight = null;

    async function downloadKeys() {
        let response;
        try {
            response = await fetchImpl(jwksUrl, { redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
        } catch {
            throw new KeyLoadError('fetch failed');
        }
        if (response.status !== 200) throw new KeyLoadError('bad status');
        let set;
        try {
            const text = await response.text();
            if (text.length > JWKS_MAX_BYTES) throw new Error('too large');
            set = JSON.parse(text);
        } catch {
            throw new KeyLoadError('unreadable');
        }
        if (!set || !Array.isArray(set.keys)) throw new KeyLoadError('invalid key set');
        const loaded = new Map();
        for (const jwk of set.keys) {
            if (!jwk || jwk.kty !== 'RSA' || typeof jwk.kid !== 'string' || jwk.use === 'enc') continue;
            try {
                loaded.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
            } catch {
                continue;
            }
        }
        return loaded;
    }

    // One download at a time, at most one per cooldown, so unknown key ids cannot make this
    // service hammer the identity provider.
    function refreshKeys() {
        if (inFlight) return inFlight;
        attemptedAt = now();
        inFlight = downloadKeys().then((loaded) => {
            keys = loaded;
            fetchedAt = now();
        }).finally(() => { inFlight = null; });
        return inFlight;
    }

    async function keyFor(kid) {
        const fresh = fetchedAt > 0 && now() - fetchedAt < JWKS_CACHE_MAX_AGE_MS;
        if (fresh && keys.has(kid)) return keys.get(kid);
        const mayRefresh = !fresh || now() - attemptedAt >= JWKS_COOLDOWN_MS;
        if (mayRefresh) {
            try {
                await refreshKeys();
            } catch (err) {
                if (!(err instanceof KeyLoadError)) throw err;
                if (keys.has(kid)) return keys.get(kid); // an old copy of a known key still verifies
                throw new ServerError('Could not load the sign-in keys');
            }
        }
        return keys.get(kid) || null;
    }

    async function verifyAccessToken(token) {
        const { header, payload, signingInput, signature } = parseToken(token);
        if (header.alg !== REQUIRED_ALGORITHM || typeof header.kid !== 'string') throw new InvalidTokenError(REJECTED);
        const key = await keyFor(header.kid);
        if (!key) throw new InvalidTokenError(REJECTED);
        if (!crypto.verify('RSA-SHA256', Buffer.from(signingInput), key, signature)) throw new InvalidTokenError(REJECTED);

        const nowSeconds = now() / 1000;
        const checks = [
            payload.iss === issuer,
            audienceIncludes(payload.aud, resourceUrl),
            payload.azp === clientId,
            payload.typ === REQUIRED_TOKEN_TYPE,
            typeof payload.sub === 'string' && payload.sub !== '',
            typeof payload.exp === 'number' && payload.exp + CLOCK_TOLERANCE_SECONDS > nowSeconds,
            payload.nbf === undefined || (typeof payload.nbf === 'number' && payload.nbf - CLOCK_TOLERANCE_SECONDS <= nowSeconds),
        ];
        if (!checks.every(Boolean)) throw new InvalidTokenError(REJECTED);
        return {
            token,
            clientId: payload.azp,
            scopes: typeof payload.scope === 'string' ? payload.scope.split(' ').filter(Boolean) : [],
            expiresAt: payload.exp,
            resource: new URL(resourceUrl),
            extra: { sub: payload.sub },
        };
    }

    return { verifyAccessToken };
}

module.exports = { createTokenVerifier };
