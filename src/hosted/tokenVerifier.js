'use strict';

const crypto = require('crypto');
const { InvalidTokenError, ServerError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');
const { readBodyCapped } = require('./boundedBody');

const REQUIRED_ALGORITHM = 'RS256';
const REQUIRED_TOKEN_TYPE = 'Bearer'; // Keycloak access tokens carry typ "Bearer"; ID and refresh tokens do not.
const CLOCK_TOLERANCE_SECONDS = 5;
const JWKS_TIMEOUT_MS = 5000;
const JWKS_COOLDOWN_MS = 30000;
const JWKS_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
const JWKS_MAX_BYTES = 256 * 1024;
const REJECTED = 'Token not accepted';
const BASE64URL = /^[A-Za-z0-9_-]+$/;

class KeyLoadError extends Error {}

// One spelling per value: only the URL-safe alphabet, no padding, and no stray bits in the last
// character (decoding and encoding again must give the same text).
function decodeBase64url(segment) {
    if (!BASE64URL.test(segment)) throw new Error('not base64url');
    const bytes = Buffer.from(segment, 'base64url');
    if (bytes.toString('base64url') !== segment) throw new Error('not canonical');
    return bytes;
}

function parseToken(token) {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3) throw new InvalidTokenError(REJECTED);
    try {
        const header = JSON.parse(decodeBase64url(parts[0]).toString('utf8'));
        const payload = JSON.parse(decodeBase64url(parts[1]).toString('utf8'));
        const signature = decodeBase64url(parts[2]);
        const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
        if (!isObject(header) || !isObject(payload)) throw new Error('shape');
        return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature };
    } catch {
        throw new InvalidTokenError(REJECTED);
    }
}

function audienceIncludes(aud, resource) {
    if (typeof aud === 'string') return aud === resource;
    return Array.isArray(aud) && aud.includes(resource);
}

// A key is usable for this service only when it is an RSA signature key, and says nothing
// that contradicts RS256 (RFC 8725 section 3.1).
function isUsableJwk(jwk) {
    if (!jwk || jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') return false;
    if (jwk.use !== undefined && jwk.use !== 'sig') return false;
    if (jwk.alg !== undefined && jwk.alg !== REQUIRED_ALGORITHM) return false;
    return true;
}

/**
 * Checks a Keycloak access token: RS256 signature against the realm's published keys, type
 * Bearer, issuer, an audience that includes this resource, authorized party equal to the
 * configured client, expiry and a subject. Keys are fetched on first use and cached.
 *
 * A token that fails a check is an InvalidTokenError (401). A failure to obtain the keys
 * (network, TLS, a bad or empty answer, a timeout) is a ServerError (500): the user's sign-in
 * is fine and signing in again cannot help. A bad answer never replaces keys already held.
 *
 * @param {object} options
 * @param {string} options.issuer
 * @param {string} options.jwksUrl
 * @param {string} options.resourceUrl   must appear in the token's aud
 * @param {string} options.clientId      must equal the token's azp
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(event:string, err:Error) => void} [options.logFailure]  server-side details of a failed key download
 * @param {() => number} [options.now]   milliseconds, injected for tests
 */
function createTokenVerifier(options) {
    const { issuer, jwksUrl, resourceUrl, clientId } = options;
    const fetchImpl = options.fetchImpl || fetch;
    const now = options.now || Date.now;
    const logFailure = options.logFailure || (() => {});
    let keys = new Map();
    let fetchedAt = 0;
    let attemptedAt = -Infinity;
    let lastAttemptFailed = false;
    let inFlight = null;

    async function downloadKeys() {
        let response;
        try {
            response = await fetchImpl(jwksUrl, { redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
        } catch (err) {
            throw new KeyLoadError('fetch failed', { cause: err });
        }
        if (response.status !== 200) throw new KeyLoadError('bad status');
        let set;
        try {
            set = JSON.parse(await readBodyCapped(response, JWKS_MAX_BYTES));
        } catch (err) {
            throw new KeyLoadError('unreadable', { cause: err });
        }
        if (!set || !Array.isArray(set.keys)) throw new KeyLoadError('invalid key set');
        const loaded = new Map();
        const skipped = [];
        for (const jwk of set.keys) {
            if (!isUsableJwk(jwk)) continue;
            try {
                loaded.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
            } catch (err) {
                skipped.push(err);
            }
        }
        if (loaded.size === 0) throw new KeyLoadError('no usable keys', { cause: skipped[0] });
        return loaded;
    }

    function refreshKeys() {
        attemptedAt = now();
        inFlight = downloadKeys().then((loaded) => {
            keys = loaded;
            fetchedAt = now();
            lastAttemptFailed = false;
        }, (err) => {
            lastAttemptFailed = true;
            logFailure('jwks_load_failed', err);
            throw err;
        }).finally(() => { inFlight = null; });
        return inFlight;
    }

    // Downloads happen one at a time and at most once per cooldown, whether the cache has
    // expired or the key id is unknown, so neither an outage nor made-up key ids can make this
    // service hammer the identity provider. Callers that arrive during a download share it.
    async function keyFor(kid) {
        const known = keys.get(kid);
        const cacheExpired = fetchedAt === 0 || now() - fetchedAt >= JWKS_CACHE_MAX_AGE_MS;
        if (known && !cacheExpired) return known;

        const downloadAllowed = inFlight !== null || now() - attemptedAt >= JWKS_COOLDOWN_MS;
        if (downloadAllowed) {
            try {
                await (inFlight || refreshKeys());
            } catch (err) {
                if (!(err instanceof KeyLoadError)) throw err;
            }
        }
        const current = keys.get(kid);
        if (current) return current; // an old copy of a known key still verifies
        if (lastAttemptFailed || fetchedAt === 0) throw new ServerError('Could not load the sign-in keys');
        return null;
    }

    async function verifyAccessToken(token) {
        const { header, payload, signingInput, signature } = parseToken(token);
        if (header.alg !== REQUIRED_ALGORITHM || header.crit !== undefined || typeof header.kid !== 'string') {
            throw new InvalidTokenError(REJECTED);
        }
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
            typeof payload.iat === 'number' && payload.iat - CLOCK_TOLERANCE_SECONDS <= nowSeconds,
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
