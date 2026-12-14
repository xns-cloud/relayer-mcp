'use strict';

const { validateConfiguredRelayerUrl } = require('./hostAllowlist');

const DEFAULT_RELAYER_URL = 'http://localhost:8888';
const DEFAULT_S3_ENDPOINT = 'http://localhost:9000';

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
 * @returns {{ relayerUiBase: string, s3Endpoint: string|undefined }}
 */
function resolveRelayerConfig(env = process.env) {
    const relayerUiBase = (env.XNS_RELAYER_URL || '').trim().replace(/\/+$/, '') || DEFAULT_RELAYER_URL;
    const s3Endpoint = (env.XNS_S3_ENDPOINT || '').trim().replace(/\/+$/, '') || undefined;

    const checks = [['XNS_RELAYER_URL', relayerUiBase]];
    if (s3Endpoint) checks.push(['XNS_S3_ENDPOINT', s3Endpoint]);
    for (const [name, value] of checks) {
        const verdict = validateConfiguredRelayerUrl(value);
        if (!verdict.allowed) {
            throw new Error(`${name} rejected: ${verdict.reason}`);
        }
    }
    return { relayerUiBase, s3Endpoint };
}

module.exports = { resolveRelayerConfig, DEFAULT_RELAYER_URL, DEFAULT_S3_ENDPOINT };
