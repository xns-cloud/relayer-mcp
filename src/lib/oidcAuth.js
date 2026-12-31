'use strict';

const crypto = require('crypto');
const http = require('http');
const { createHttpClient } = require('./httpClient');
const { hostSystem } = require('./hostSystem');

const DEFAULT_KEYCLOAK_URL = 'https://auth.xns.tech/auth';
const DEFAULT_REALM = 'scprime';
const DEFAULT_CLIENT_ID = 'relayer-native';
const DEFAULT_SIGNIN_TIMEOUT_MS = 1800000; // 30 minutes
const WINDOWS_LINK_AFTER_MS = 120000; // 2 minutes

/**
 * OIDC Authorization Code + PKCE (S256) token acquisition.
 *
 * Performs a browser-based OIDC sign-in flow:
 * 1. Generate PKCE verifier + S256 challenge
 * 2. Start a 127.0.0.1 loopback HTTP listener on an ephemeral port
 * 3. Build the authorize URL and open the browser (or return the URL)
 * 4. Capture the authorization code on the redirect
 * 5. Exchange code for access_token + refresh_token
 *
 * Interface is kept clean for future extraction to @xns-cloud/relayer-auth (CLI reuse).
 *
 * @param {object} opts
 * @param {string} [opts.clientId] - Keycloak public client ID
 * @param {string} [opts.realm] - Keycloak realm
 * @param {string} [opts.keycloakUrl] - Base Keycloak URL
 * @param {string[]} [opts.scopes] - OIDC scopes
 * @param {object} [opts.httpClient] - Injected HTTP client (testing)
 * @param {function} [opts.openBrowser] - Injected browser opener (testing)
 * @param {function} [opts.createServer] - Injected http.createServer (testing)
 * @param {function} [opts.onBrowserOpenFailed] - Called with the authorize URL when the
 *   browser cannot be opened; the loopback listener keeps waiting for the callback.
 *   Windows doesn't say whether a browser opened, so there it is also called after two
 *   minutes without a sign-in, with { mayHaveOpened: true } as the second argument
 * @param {string} [opts.platform] - The system to answer for (testing)
 * @returns {Promise<{access_token: string, expires_at: number, refresh_token: string}>}
 */
async function acquireToken(opts = {}) {
    const clientId = opts.clientId || DEFAULT_CLIENT_ID;
    const realm = opts.realm || DEFAULT_REALM;
    const keycloakUrl = opts.keycloakUrl || DEFAULT_KEYCLOAK_URL;
    const scopes = opts.scopes || ['openid'];
    const httpClient = opts.httpClient || createHttpClient({ timeout: 15000 });
    const openBrowser = opts.openBrowser || defaultOpenBrowser;
    const _createServer = opts.createServer || http.createServer.bind(http);

    // 1. PKCE verifier + S256 challenge
    const verifier = generateVerifier();
    const challenge = generateChallenge(verifier);

    // 2. Loopback listener on ephemeral port (R7: platform-agnostic bind)
    const { code, redirectUri } = await captureAuthCode({
        clientId,
        realm,
        keycloakUrl,
        scopes,
        verifier,
        challenge,
        openBrowser,
        createServer: _createServer,
        timeoutMs: opts.timeoutMs,
        onBrowserOpenFailed: opts.onBrowserOpenFailed,
        platform: opts.platform,
    });

    // 5. Exchange code for tokens
    const tokenUrl = `${keycloakUrl}/realms/${realm}/protocol/openid-connect/token`;
    const body = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
    }).toString();

    const { status, data } = await httpClient.post(tokenUrl, body, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });

    if (status !== 200) {
        throw new Error(`Token exchange failed (HTTP ${status}): ${JSON.stringify(data)}`);
    }

    return {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Date.now() + (data.expires_in * 1000),
    };
}

/**
 * Refresh an access token using a refresh_token.
 *
 * @param {object} opts
 * @param {string} opts.refreshToken
 * @param {string} [opts.clientId]
 * @param {string} [opts.realm]
 * @param {string} [opts.keycloakUrl]
 * @param {object} [opts.httpClient]
 * @returns {Promise<{access_token: string, expires_at: number, refresh_token: string}>}
 */
async function refreshToken(opts = {}) {
    const clientId = opts.clientId || DEFAULT_CLIENT_ID;
    const realm = opts.realm || DEFAULT_REALM;
    const keycloakUrl = opts.keycloakUrl || DEFAULT_KEYCLOAK_URL;
    const httpClient = opts.httpClient || createHttpClient({ timeout: 15000 });

    const tokenUrl = `${keycloakUrl}/realms/${realm}/protocol/openid-connect/token`;
    const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: opts.refreshToken,
    }).toString();

    const { status, data } = await httpClient.post(tokenUrl, body, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });

    if (status !== 200) {
        throw new Error(`Token refresh failed (HTTP ${status}): ${JSON.stringify(data)}`);
    }

    return {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Date.now() + (data.expires_in * 1000),
    };
}

/**
 * Generate a PKCE code verifier (43-128 chars, URL-safe base64).
 * @returns {string}
 */
function generateVerifier() {
    return crypto.randomBytes(32).toString('base64url');
}

/**
 * Generate a PKCE S256 challenge from a verifier.
 * @param {string} verifier
 * @returns {string}
 */
function generateChallenge(verifier) {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
}

/**
 * Start a loopback HTTP server, open the browser to the authorize URL,
 * and wait for the authorization code redirect.
 *
 * @param {object} opts
 * @returns {Promise<{code: string, redirectUri: string}>}
 */
function captureAuthCode(opts) {
    const { clientId, realm, keycloakUrl, scopes, verifier, challenge, openBrowser, createServer } = opts;

    return new Promise((resolve, reject) => {
        let timeoutHandle;
        let linkHandle;
        let capturedPort;
        let expectedState;

        const srv = createServer((req, res) => {
            const url = new URL(req.url, `http://127.0.0.1`);

            // Validate the OIDC state first (CSRF). Any local process or web page can
            // reach this port, so a request with a missing or wrong state is answered
            // with 400 and ignored; it must not end the shared sign-in.
            const returnedState = url.searchParams.get('state');
            if (!returnedState || returnedState !== expectedState) {
                res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end('<html><body><h1>Invalid state parameter</h1><p>This request does not belong to the current sign-in.</p></body></html>');
                return; // Keep waiting for the real redirect
            }

            const error = url.searchParams.get('error');
            if (error) {
                res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end('<html><body><h1>Authentication failed</h1><p>You can close this window.</p></body></html>');
                clearTimeout(timeoutHandle);
                clearTimeout(linkHandle);
                srv.close();
                // Only the error code reaches the caller; error_description is free text.
                const errorCode = /^[a-z_]{1,64}$/.test(error) ? error : 'unknown';
                return reject(new Error(`OIDC error: ${errorCode}`));
            }

            const code = url.searchParams.get('code');
            if (!code) {
                res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end('<html><body><h1>Missing authorization code</h1></body></html>');
                return; // Don't close server — wait for the real redirect
            }

            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<html><body><h1>Authentication successful</h1><p>You can close this window and return to the agent.</p></body></html>');
            clearTimeout(timeoutHandle);
            clearTimeout(linkHandle);

            // Capture redirect URI from the port stored in listen callback
            // BEFORE calling srv.close() — after close, srv.address() may return null
            const redirectUri = `http://127.0.0.1:${capturedPort}/callback`;
            srv.close();
            resolve({ code, redirectUri });
        });

        // Bind to 127.0.0.1:0 (ephemeral port) — R7 platform-agnostic
        srv.listen(0, '127.0.0.1', () => {
            capturedPort = srv.address().port;
            const redirectUri = `http://127.0.0.1:${capturedPort}/callback`;
            expectedState = crypto.randomBytes(16).toString('hex');

            const params = new URLSearchParams({
                response_type: 'code',
                client_id: clientId,
                redirect_uri: redirectUri,
                scope: scopes.join(' '),
                code_challenge: challenge,
                code_challenge_method: 'S256',
                state: expectedState,
            });

            const authorizeUrl = `${keycloakUrl}/realms/${realm}/protocol/openid-connect/auth?${params}`;

            // Arm the timeout BEFORE opening the browser — a synchronous
            // openBrowser can resolve the flow first, and a timer created
            // after that would never be cleared, pinning the process open.
            // 5 minutes proved too short for a human who gets interrupted
            // (FT-1, 2026-08-14); invalid overrides fall back to the default.
            // Node clamps timer values above 2^31-1 to ~1ms and truncates
            // fractions — accept only positive safe integers in timer range.
            const timeoutMs = (Number.isInteger(opts.timeoutMs) && opts.timeoutMs > 0 && opts.timeoutMs <= 0x7fffffff)
                ? opts.timeoutMs
                : DEFAULT_SIGNIN_TIMEOUT_MS;
            timeoutHandle = setTimeout(() => {
                clearTimeout(linkHandle);
                srv.close();
                reject(new Error(`OIDC sign-in timed out after ${Math.round(timeoutMs / 60000)} minutes. Please try again.`));
            }, timeoutMs);

            // Open the browser. When that fails (no desktop, SSH, WSL) the person
            // can still sign in by hand, so hand the URL to the caller and keep
            // the listener waiting for the callback.
            const giveLink = (about) => {
                clearTimeout(linkHandle);
                if (typeof opts.onBrowserOpenFailed === 'function') opts.onBrowserOpenFailed(authorizeUrl, about);
            };
            if (hostSystem(opts).platform === 'win32') {
                linkHandle = setTimeout(giveLink, WINDOWS_LINK_AFTER_MS, { mayHaveOpened: true });
                linkHandle.unref();
            }
            try {
                Promise.resolve(openBrowser(authorizeUrl)).catch(() => giveLink());
            } catch {
                giveLink();
            }
        });
    });
}

/**
 * Default browser opener — platform-aware.
 * Uses execFile (not exec) to avoid shell interpolation of the URL.
 * @param {string} url
 * @param {object} [options] - { platform, execFile } for tests
 * @returns {Promise<void>}
 */
function defaultOpenBrowser(url, options = {}) {
    const execFile = options.execFile || require('child_process').execFile;
    return new Promise((resolve, reject) => {
        const { platform } = hostSystem(options);
        let cmd, args;
        if (platform === 'darwin') {
            cmd = 'open';
            args = [url];
        } else if (platform === 'win32') {
            // Not `cmd /c start`: cmd ends the command at the first & in the address.
            cmd = 'rundll32';
            args = ['url.dll,FileProtocolHandler', url];
        } else {
            cmd = 'xdg-open';
            args = [url];
        }

        execFile(cmd, args, (err) => {
            if (err) return reject(err);
            resolve();
        });
    });
}

module.exports = { acquireToken, refreshToken, defaultOpenBrowser, generateVerifier, generateChallenge, DEFAULT_KEYCLOAK_URL, DEFAULT_REALM, DEFAULT_CLIENT_ID };
