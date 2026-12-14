'use strict';

const { createRemoteJWKSet, jwtVerify } = require('jose');
const { InvalidTokenError, ServerError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');

const ALLOWED_ALGORITHMS = ['RS256'];
const CLOCK_TOLERANCE_SECONDS = 5;
const JWKS_TIMEOUT_MS = 5000;
const JWKS_COOLDOWN_MS = 30000;
const JWKS_CACHE_MAX_AGE_MS = 10 * 60 * 1000;

// Failures of the key fetch itself, not of the token: the caller sees a 500, not a sign-in prompt.
const KEY_FETCH_ERROR_CODES = new Set(['ERR_JWKS_TIMEOUT', 'ERR_JOSE_GENERIC']);

/**
 * Checks a Keycloak access token: RS256 signature against the realm's published keys, issuer,
 * an audience that includes this resource, authorized party equal to the configured client,
 * expiry and a subject. The keys are fetched on first use and cached.
 *
 * @param {object} options
 * @param {string} options.issuer
 * @param {string} options.jwksUrl
 * @param {string} options.resourceUrl   must appear in the token's aud
 * @param {string} options.clientId      must equal the token's azp
 * @param {Function} [options.keyResolver]  injected jose key resolver (tests)
 * @returns {{verifyAccessToken: (token:string) => Promise<object>}}
 */
function createTokenVerifier(options) {
    const { issuer, jwksUrl, resourceUrl, clientId } = options;
    const keyResolver = options.keyResolver || createRemoteJWKSet(new URL(jwksUrl), {
        timeoutDuration: JWKS_TIMEOUT_MS,
        cooldownDuration: JWKS_COOLDOWN_MS,
        cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
    });

    async function verifyAccessToken(token) {
        let payload;
        try {
            ({ payload } = await jwtVerify(token, keyResolver, {
                issuer,
                audience: resourceUrl,
                algorithms: ALLOWED_ALGORITHMS,
                clockTolerance: CLOCK_TOLERANCE_SECONDS,
                requiredClaims: ['exp', 'sub'],
            }));
        } catch (err) {
            if (KEY_FETCH_ERROR_CODES.has(err && err.code)) {
                throw new ServerError('Could not load the sign-in keys');
            }
            throw new InvalidTokenError('Token not accepted');
        }
        if (payload.azp !== clientId) throw new InvalidTokenError('Token not accepted');
        if (typeof payload.sub !== 'string' || payload.sub === '') throw new InvalidTokenError('Token not accepted');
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
