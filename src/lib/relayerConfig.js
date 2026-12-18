'use strict';

const { validateConfiguredRelayerUrl } = require('./hostAllowlist');

const DEFAULT_RELAYER_URL = 'http://localhost:8888';
const DEFAULT_S3_ENDPOINT = 'http://localhost:9000';

/** An env value, trimmed; blank or an unfilled ${user_config.*} placeholder counts as unset. */
function envValue(value) {
    const text = (value || '').trim();
    return /^\$\{.*\}$/.test(text) ? '' : text;
}

/**
 * Read the Relayer address the operator configured through the environment.
 *
 *   XNS_RELAYER_URL    Relayer UI base URL (default http://localhost:8888)
 *   XNS_S3_ENDPOINT    S3 endpoint (unset: the endpoint in the XNS profile, else http://localhost:9000)
 *
 * Both are checked with validateConfiguredRelayerUrl: a host that is not loopback, private or
 * .local must use https. A value that fails is a startup error, so a sign-in token is never
 * sent to an address the check refused.
 *
 * @param {object} [env] - Environment (default process.env)
 * @returns {{ relayerUiBase: string, relayerUrlSet: boolean, s3Endpoint: string|undefined }}
 */
function resolveRelayerConfig(env = process.env) {
    const relayerUrlSet = envValue(env.XNS_RELAYER_URL) !== '';
    const relayerUiBase = envValue(env.XNS_RELAYER_URL).replace(/\/+$/, '') || DEFAULT_RELAYER_URL;
    const s3Endpoint = envValue(env.XNS_S3_ENDPOINT).replace(/\/+$/, '') || undefined;

    const checks = [['XNS_RELAYER_URL', relayerUiBase]];
    if (s3Endpoint) checks.push(['XNS_S3_ENDPOINT', s3Endpoint]);
    for (const [name, value] of checks) {
        const verdict = validateConfiguredRelayerUrl(value);
        if (!verdict.allowed) {
            throw new Error(`${name} rejected: ${verdict.reason}`);
        }
    }
    return { relayerUiBase, relayerUrlSet, s3Endpoint };
}

module.exports = { resolveRelayerConfig, envValue, DEFAULT_RELAYER_URL, DEFAULT_S3_ENDPOINT };
