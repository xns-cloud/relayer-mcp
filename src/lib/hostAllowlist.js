'use strict';

/**
 * Shared host allowlist for tools that send credentials to a caller-supplied URL.
 *
 * Several tools accept a Relayer base URL as a parameter and then attach a Muse/Keycloak
 * token to the request. Without a check, a caller can name any host and receive that
 * token. This module is the one place that decides which hosts are acceptable.
 *
 * Extracted from verifyStorage.js, which had the only copy — see MR !33 (CodeRabbit
 * flagged setup_cli_credentials forwarding a token to an unvalidated URL while a sibling
 * tool in the same repo already guarded the identical parameter).
 */

/**
 * Validate that a URL points to a loopback, RFC-1918 private, or .local host.
 * Rejects public/internet-routable hosts to prevent token forwarding.
 *
 * @param {string} urlString - A fully qualified URL
 * @param {object} [options]
 * @param {boolean} [options.allowContainerHost] - Also accept host.docker.internal (the
 *   host as seen from inside a container). Off by default: only callers that send a
 *   request to a Relayer opt in; anything that runs what it downloads must not.
 * @returns {{ allowed: boolean, reason?: string }}
 */
function validateHostAllowlist(urlString, options = {}) {
    let parsed;
    try {
        parsed = new URL(urlString);
    } catch {
        return { allowed: false, reason: 'URL is malformed' };
    }

    const hostname = parsed.hostname.toLowerCase();
    const containerNote = options.allowContainerHost === true ? ', host.docker.internal' : '';

    if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') {
        return { allowed: true };
    }

    // The host machine as seen from inside a container. Exact name only:
    // 'host.docker.internal.example.com' and 'evilhost.docker.internal' stay refused.
    if (options.allowContainerHost === true && hostname === 'host.docker.internal') {
        return { allowed: true };
    }

    if (hostname.endsWith('.local')) {
        return { allowed: true };
    }

    const ipv4Match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4Match) {
        const octets = ipv4Match.slice(1).map(Number);
        if (octets[0] === 127) return { allowed: true };
        if (octets[0] === 10) return { allowed: true };
        if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return { allowed: true };
        if (octets[0] === 192 && octets[1] === 168) return { allowed: true };
        return { allowed: false, reason: `Host ${hostname} is not a loopback or private-network address. Allowed: localhost, 127.0.0.0/8, ::1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, *.local${containerNote}` };
    }

    return { allowed: false, reason: `Host '${hostname}' is not a loopback, private-network, or .local address. Allowed: localhost, 127.0.0.0/8, ::1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, *.local${containerNote}` };
}

/**
 * Validate a Relayer address the operator configured on purpose (XNS_RELAYER_URL,
 * XNS_S3_ENDPOINT, or the endpoint saved in their XNS profile). Unlike
 * validateHostAllowlist, a public host is acceptable here because the operator named it,
 * never the model or a tool argument. A host that is not loopback, RFC 1918 private or
 * `.local` is reachable over the internet, so it must use https: sign-in tokens and S3
 * traffic would otherwise cross the internet in clear text.
 *
 * @param {string} urlString - A fully qualified URL
 * @returns {{ allowed: boolean, reason?: string }}
 */
function validateConfiguredRelayerUrl(urlString) {
    let parsed;
    try {
        parsed = new URL(urlString);
    } catch {
        return { allowed: false, reason: 'URL is malformed' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { allowed: false, reason: `Scheme '${parsed.protocol}' is not supported. Use http:// for a local or private-network Relayer, https:// otherwise` };
    }
    if (parsed.username || parsed.password) {
        return { allowed: false, reason: 'The URL must not carry a user name or password' };
    }
    // Paths are appended to a configured base, so a query or fragment would swallow them.
    if (parsed.search || parsed.hash || /[?#]/.test(urlString)) {
        return { allowed: false, reason: 'The URL must not carry a query string or fragment. Use an origin, or an origin with a path prefix' };
    }
    if (validateHostAllowlist(urlString).allowed) return { allowed: true };
    if (parsed.protocol !== 'https:') {
        return { allowed: false, reason: `Host '${parsed.hostname}' is reachable over the internet, so it must use https://. Plain http is accepted only for localhost, 127.0.0.0/8, ::1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 and *.local` };
    }
    return { allowed: true };
}

// A redirect on a token-bearing request would hand the token to the redirect target,
// defeating the allowlist above. Never follow one.
const NO_REDIRECT_TOKEN_CONFIG = { maxRedirects: 0 };

module.exports = { validateHostAllowlist, validateConfiguredRelayerUrl, NO_REDIRECT_TOKEN_CONFIG };
