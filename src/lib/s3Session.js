'use strict';

const { S3Client } = require('@aws-sdk/client-s3');
const { credentialsPath, loadProfile } = require('./xnsCredentials');
const { validateConfiguredRelayerUrl } = require('./hostAllowlist');
const { DEFAULT_S3_ENDPOINT, envValue } = require('./relayerConfig');

const DEFAULT_REGION = 'us-east-1';

const NO_KEYS_HINT = 'Run setup_cli_credentials to create S3 keys and save them in ~/.xns/credentials, or select another profile with XNS_PROFILE.';

/**
 * Shared by the S3 data tools: finds the keys and endpoint the user saved, and builds the
 * S3 client. Nothing is cached, so keys saved by setup_cli_credentials mid-session are used.
 *
 * Endpoint order: XNS_S3_ENDPOINT (options.s3Endpoint), then the endpoint saved in the
 * profile, then http://localhost:9000. Every one passes validateConfiguredRelayerUrl, so
 * signed requests never go to a public host over plain http.
 *
 * @param {object} [options]
 * @param {string} [options.s3Endpoint] - Configured S3 endpoint (XNS_S3_ENDPOINT)
 * @param {string} [options.profileName] - Profile to use (default: XNS_PROFILE, else the file's active profile)
 * @param {string} [options.credentialsPath] - Credentials file (default ~/.xns/credentials)
 * @param {object} [options.s3Client] - Injected S3 client (testing)
 * @param {Function} [options.presign] - Injected presigner (testing)
 * @param {object} [options.env] - Environment (default process.env)
 */
function createS3Session(options = {}) {
    const env = options.env || process.env;

    function resolve() {
        if (options.s3Client) {
            return { client: options.s3Client, endpoint: options.s3Endpoint || DEFAULT_S3_ENDPOINT };
        }
        let profile;
        try {
            profile = loadProfile(
                options.credentialsPath || credentialsPath(),
                options.profileName || envValue(env.XNS_PROFILE) || undefined
            );
        } catch (err) {
            if (err.code === 'NO_PROFILE') {
                throw Object.assign(new Error(`No S3 keys found for profile ${err.profileName}. ${NO_KEYS_HINT}`), { userSafe: true });
            }
            if (err.code === 'CREDS_UNREADABLE') {
                throw Object.assign(new Error('~/.xns/credentials could not be read as an XNS credentials file. Ask the user to fix it or move it aside.'), { userSafe: true });
            }
            throw err;
        }
        const endpoint = (options.s3Endpoint || profile.endpoint || DEFAULT_S3_ENDPOINT).replace(/\/+$/, '');
        const verdict = validateConfiguredRelayerUrl(endpoint);
        if (!verdict.allowed) {
            throw Object.assign(new Error(`S3 endpoint rejected: ${verdict.reason}. No request was sent.`), { userSafe: true });
        }
        const client = new S3Client({
            endpoint,
            region: DEFAULT_REGION,
            forcePathStyle: true,
            // Without these the SDK signs checksum parameters into presigned links, and the
            // gateway answers them 403 SignatureDoesNotMatch.
            requestChecksumCalculation: 'WHEN_REQUIRED',
            responseChecksumValidation: 'WHEN_REQUIRED',
            credentials: { accessKeyId: profile.accessKeyId, secretAccessKey: profile.secretAccessKey },
        });
        return { client, endpoint };
    }

    return {
        /** @returns {{ client: object, endpoint: string }} */
        resolve,
        presign: options.presign || null,
    };
}

function jsonResult(payload) {
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

/**
 * Failure reply. Messages this server wrote (userSafe) pass through. An S3 error shows its
 * name and message: the gateway's own words (NoSuchBucket, AccessDenied) are what the user
 * needs, and they carry no keys. Anything else stays in the server log.
 */
function failureResult(toolName, err) {
    if (err && err.userSafe) return jsonResult({ success: false, error: err.message });
    const status = err?.$metadata?.httpStatusCode;
    const name = typeof err?.name === 'string' ? err.name : '';
    if (status && name && name !== 'Error') {
        // The raw message can carry the endpoint host or a request URL: it goes to the server
        // log, never to the client.
        console.error(`[${toolName}] S3 returned ${status} ${name}: ${err.message}`);
        return jsonResult({ success: false, error: `S3 returned ${status} ${name}` });
    }
    console.error(`[${toolName}] ${err && err.message ? err.message : String(err)}`);
    return jsonResult({
        success: false,
        error: `${toolName} could not reach the S3 endpoint. See the server log for detail. Check XNS_S3_ENDPOINT or the endpoint in the XNS profile, and that the Relayer is running.`,
    });
}

module.exports = { createS3Session, jsonResult, failureResult };
