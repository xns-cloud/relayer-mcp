'use strict';

const { z } = require('zod');
const { createS3Client } = require('../lib/s3Client');
const { createDockerUtil } = require('../lib/dockerUtil');
const { createHttpClient } = require('../lib/httpClient');
const { createTokenManager } = require('../lib/ensureToken');
const { DEFAULT_RELAYER_URL } = require('../lib/relayerConfig');

/**
 * Tool 10: verify_storage
 *
 * Self-provisioning S3 round-trip verification. When called with only a
 * muse_token, mints a throwaway IAM user with a scoped policy restricted to
 * mcp-verify-* buckets, runs CreateBucket -> PutObject -> GetObject -> Compare,
 * and tears everything down in finally — pass or fail.
 *
 * Optional access_key_id/secret_access_key skip minting entirely.
 * The minted credential lives in memory only — zero fs usage.
 */

// Host allowlist + no-redirect policy now live in lib/hostAllowlist.js so every
// token-bearing tool shares one definition (MR !33).
const { validateHostAllowlist, validateConfiguredRelayerUrl, NO_REDIRECT_TOKEN_CONFIG } = require('../lib/hostAllowlist');

/**
 * An error whose message is authored by this tool (no caught provider text)
 * and therefore safe to return to the MCP client verbatim.
 */
function safeError(message) {
    return Object.assign(new Error(message), { userSafe: true });
}

function isNotFoundResponse(msg) {
    if (typeof msg !== 'string') return false;
    return /not.found|does.not.exist/i.test(msg);
}

module.exports = function registerVerifyStorage(server, options = {}) {
    const _createS3Client = options.createS3Client || createS3Client;
    const docker = options.dockerUtil || createDockerUtil(options);
    const http = options.httpClient || createHttpClient(options);
    const tokenMgr = createTokenManager(options);
    // The Relayer this server is set up for (XNS_RELAYER_URL through index.js), else localhost.
    const serverOwnedBase = (options.relayerUiBase || DEFAULT_RELAYER_URL).replace(/\/+$/, '');

    // XNS_S3_ENDPOINT when set; else port 9000 on the XNS_RELAYER_URL host when that is set
    // (even to the default address), the same
    // derivation setup_cli_credentials uses; else undefined (Docker host auto-detection).
    // DECISION: a configured Relayer wins over Docker detection; Docker only describes this machine.
    function configuredS3Endpoint() {
        if (options.s3Endpoint) return options.s3Endpoint.replace(/\/+$/, '');
        const relayerUrlSet = options.relayerUrlSet ?? serverOwnedBase !== DEFAULT_RELAYER_URL;
        if (!relayerUrlSet) return undefined;
        const url = new URL(serverOwnedBase);
        url.port = '9000';
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return url.toString().replace(/\/$/, '');
    }

    server.registerTool(
        'verify_storage',
        {
            title: 'Verify storage',
            description: 'Verify the S3-compatible storage gateway is working by performing a round-trip test: create a test bucket, upload a small object, download it, and compare. Provisions a temporary scoped IAM credential automatically using your OIDC session — no manual key management needed. The throwaway credential and test data are removed after the test, pass or fail. By default targets the Relayer this server is set up for (XNS_RELAYER_URL and XNS_S3_ENDPOINT); with neither set, port 9000 on the machine the Docker daemon runs on (auto-detected from the Docker context). Pass endpoint to override.',
            inputSchema: {
                muse_token: z.string().trim().min(1).optional().describe('Optional Keycloak/Muse token override. Usually omitted — without it (and without access keys) the tool reuses the sign-in session from get_host_tags/configure_vpd, or starts a browser sign-in if there is none.'),
                access_key_id: z.string().optional().describe('S3 access key ID — when provided with secret_access_key, skips automatic credential provisioning'),
                secret_access_key: z.string().optional().describe('S3 secret access key — when provided with access_key_id, skips automatic credential provisioning'),
                relayer_ui_url: z.string().trim().url().optional().describe('Relayer UI base URL. Default: the Relayer this server is set up for (XNS_RELAYER_URL, else http://localhost:8888).'),
                endpoint: z.string().trim().url().optional().describe('S3 endpoint URL. Default: XNS_S3_ENDPOINT if set; else port 9000 on the XNS_RELAYER_URL host if that is set; else http://{docker-host}:9000. Pass an explicit IP (e.g. http://192.168.1.100:9000) when auto-detection cannot reach the host.'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async ({ muse_token, access_key_id, secret_access_key, relayer_ui_url = serverOwnedBase, endpoint }) => {
            const runTs = Date.now();
            const testBucket = `mcp-verify-${runTs}`;
            const testKey = 'verify-test.txt';
            const testContent = `relayer-mcp verification ${runTs}`;
            let currentStep = 'init';
            let endpointAutoDetected = false;

            let mintedUser = null;
            let mintedPolicyName = null;
            let bucketCreated = false;
            let policyCreated = false;
            let policyAttached = false;
            let mintConfirmed = false;
            let bucketConfirmed = false;
            let policyConfirmed = false;
            let attachConfirmed = false;
            let effectiveAK = access_key_id;
            let effectiveSK = secret_access_key;
            let result;
            let isError = false;

            const baseUrl = relayer_ui_url.replace(/\/+$/, '');

            try {
                // The configured Relayer passed the startup check (a public host must be https);
                // an address the caller picks must be loopback, private or .local.
                const hostCheck = baseUrl === serverOwnedBase
                    ? validateConfiguredRelayerUrl(baseUrl)
                    : validateHostAllowlist(baseUrl, { allowContainerHost: true });
                if (!hostCheck.allowed) {
                    throw safeError(`relayer_ui_url rejected: ${hostCheck.reason}`);
                }

                // The configured S3 endpoint belongs to the configured Relayer: a caller-chosen
                // relayer_ui_url mints keys on another Relayer, so it keeps Docker detection.
                if (!endpoint && baseUrl === serverOwnedBase) {
                    endpoint = configuredS3Endpoint();
                }
                if (!endpoint) {
                    const { host } = await docker.getDockerHost();
                    endpoint = `http://${host}:9000`;
                    endpointAutoDetected = true;
                }

                const usePassthrough = effectiveAK && effectiveSK;

                if (!usePassthrough) {
                    if (!muse_token) {
                        // BUG-366: reuse the OIDC session get_host_tags/configure_vpd
                        // established (shared token state), or start a browser sign-in.
                        // No tool emits the token, so requiring it as a parameter
                        // dead-ended every agent on the no-keys path.
                        //
                        // The session token is server-held — never forward it to a
                        // caller-selected origin. The fallback only targets the
                        // server-owned base, matching restart_service/manage_backups.
                        if (baseUrl !== serverOwnedBase) {
                            throw safeError('The OIDC session fallback only targets the server-configured Relayer UI base (default http://localhost:8888). Pass muse_token or access_key_id/secret_access_key explicitly when targeting a custom relayer_ui_url.');
                        }
                        currentStep = 'SignIn';
                        try {
                            muse_token = await tokenMgr.ensureToken();
                        } catch (signInErr) {
                            if (signInErr.code === 'SIGNIN_LINK') throw safeError(signInErr.message);
                            console.error(`[verify_storage] SignIn: ${signInErr.message}`);
                            throw safeError('OIDC sign-in did not complete. Run get_host_tags first to sign in, or pass muse_token or access_key_id/secret_access_key.');
                        }
                    }

                    currentStep = 'MintUser';
                    const userName = `mcp-verify-${runTs}`;
                    mintedUser = userName;
                    const { status: mintStatus, data: mintData } = await http.post(
                        `${baseUrl}/api/v1/mc/user`,
                        { user: userName },
                        { headers: { keycloaktoken: muse_token }, ...NO_REDIRECT_TOKEN_CONFIG }
                    );
                    if (mintStatus !== 200) {
                        // Definitive refusal — the server answered, no user was
                        // created, so a cleanup attempt would only cry wolf.
                        // A thrown request (no response) keeps the intent flag.
                        mintedUser = null;
                        throw new Error(`Mint user failed (HTTP ${mintStatus})`);
                    }
                    effectiveAK = mintData?.access_key;
                    effectiveSK = mintData?.secret_key;

                    if (mintData?.success === false) {
                        mintedUser = null;
                        throw new Error('Mint user failed');
                    }
                    if (!effectiveAK || !effectiveSK) {
                        // HTTP 200 without keys is ambiguous — the user may
                        // exist, so keep the cleanup intent.
                        throw new Error('Mint user failed: response missing access_key/secret_key');
                    }
                    mintConfirmed = true;

                    currentStep = 'CreatePolicy';
                    mintedPolicyName = `mcp-verify-policy-${runTs}`;
                    policyCreated = true;
                    const policyDocument = JSON.stringify({
                        Version: '2012-10-17',
                        Statement: [{
                            Effect: 'Allow',
                            Action: [
                                's3:CreateBucket',
                                's3:DeleteBucket',
                                's3:ListBucket',
                                's3:PutObject',
                                's3:GetObject',
                                's3:DeleteObject',
                            ],
                            Resource: [
                                'arn:aws:s3:::mcp-verify-*',
                                'arn:aws:s3:::mcp-verify-*/*',
                            ],
                        }],
                    });
                    const { status: policyStatus, data: policyData } = await http.post(
                        `${baseUrl}/api/v1/mc/policy-create`,
                        { name: mintedPolicyName, type: 'json', json: policyDocument },
                        { headers: { keycloaktoken: muse_token }, ...NO_REDIRECT_TOKEN_CONFIG }
                    );
                    if (policyStatus !== 200) {
                        policyCreated = false;
                        throw new Error(`Create policy failed (HTTP ${policyStatus})`);
                    }
                    if (!policyData?.success) {
                        policyCreated = false;
                        throw new Error('Create policy failed');
                    }
                    policyConfirmed = true;

                    currentStep = 'AttachPolicy';
                    policyAttached = true;
                    const { status: attachStatus, data: attachData } = await http.post(
                        `${baseUrl}/api/v1/mc/policy`,
                        { name: mintedUser, policy: mintedPolicyName },
                        { headers: { keycloaktoken: muse_token }, ...NO_REDIRECT_TOKEN_CONFIG }
                    );
                    if (attachStatus !== 200) {
                        policyAttached = false;
                        throw new Error(`Attach policy failed (HTTP ${attachStatus})`);
                    }
                    if (attachData?.status !== 'attached') {
                        policyAttached = false;
                        throw new Error('Attach policy failed');
                    }
                    attachConfirmed = true;
                }

                const s3 = _createS3Client({
                    endpoint,
                    accessKeyId: effectiveAK,
                    secretAccessKey: effectiveSK,
                });

                currentStep = 'CreateBucket';
                bucketCreated = true;
                await s3.createBucket(testBucket);
                bucketConfirmed = true;

                currentStep = 'PutObject';
                await s3.putObject(testBucket, testKey, testContent);

                currentStep = 'GetObject';
                const retrieved = await s3.getObject(testBucket, testKey);

                currentStep = 'Compare';
                if (retrieved !== testContent) {
                    result = {
                        success: false,
                        error: 'Storage verification failed at Compare: uploaded content does not match downloaded content.',
                        endpoint,
                        failing_step: 'Compare',
                    };
                    isError = true;
                } else {
                    const explicitIpHint = endpointAutoDetected
                        ? 'If auto-detection cannot reach the host, pass an explicit endpoint (e.g. "http://<ip>:9000").'
                        : null;
                    result = {
                        success: true,
                        message: `S3 storage verification passed. Successfully created bucket, uploaded object, and verified download at ${endpoint}.`,
                        endpoint,
                        test_bucket: testBucket,
                        ...(explicitIpHint ? { note: explicitIpHint } : {}),
                    };
                }
            } catch (err) {
                console.error(`[verify_storage] ${currentStep}: ${err.message}`);
                const explicitIpHint = endpointAutoDetected
                    ? ' If the endpoint cannot be reached, pass an explicit IP via the endpoint option (e.g. "http://<ip>:9000").'
                    : '';
                // Self-authored messages (userSafe) reach the client; anything
                // that may carry provider/response text stays in the server log.
                const detail = err.userSafe ? ` ${err.message}` : ' See server log for detail.';
                result = {
                    success: false,
                    error: `Storage verification failed at ${currentStep}.${detail}${explicitIpHint}`,
                    endpoint,
                    failing_step: currentStep,
                };
                isError = true;
            } finally {
                const warnings = [];

                if (bucketCreated) {
                    try {
                        const s3Cleanup = _createS3Client({
                            endpoint,
                            accessKeyId: effectiveAK,
                            secretAccessKey: effectiveSK,
                        });
                        await s3Cleanup.deleteObject(testBucket, testKey).catch(() => {});
                        await s3Cleanup.deleteBucket(testBucket);
                    } catch (e) {
                        if (!isNotFoundResponse(e.message)) {
                            console.error(`[verify_storage] Bucket cleanup failed: ${e.message}`);
                            warnings.push('Test bucket cleanup failed (see server log)');
                        }
                    }
                }

                if (policyAttached) {
                    try {
                        const { data: detachData } = await http.post(
                            `${baseUrl}/api/v1/mc/policy-detach`,
                            { name: mintedUser, policy: mintedPolicyName },
                            { headers: { keycloaktoken: muse_token }, ...NO_REDIRECT_TOKEN_CONFIG }
                        );
                        if (detachData?.status !== 'detached') {
                            const msg = detachData?.message ?? detachData?.error ?? '';
                            if (!isNotFoundResponse(msg)) {
                                console.error(`[verify_storage] Policy detach failed: ${JSON.stringify(detachData)}`);
                                warnings.push('Policy detach failed (see server log)');
                            }
                        }
                    } catch (e) {
                        console.error(`[verify_storage] Policy detach failed: ${e.message}`);
                        warnings.push('Policy detach failed (see server log)');
                    }
                }

                if (mintedUser) {
                    try {
                        const { data: delUserData } = await http.del(
                            `${baseUrl}/api/v1/mc/user/${mintedUser}`,
                            { headers: { keycloaktoken: muse_token }, ...NO_REDIRECT_TOKEN_CONFIG }
                        );
                        if (delUserData?.success === false) {
                            const msg = delUserData?.message ?? delUserData?.error ?? '';
                            if (!isNotFoundResponse(msg)) {
                                console.error(`[verify_storage] User cleanup failed: ${JSON.stringify(delUserData)}`);
                                warnings.push('User cleanup failed (see server log)');
                            }
                        }
                    } catch (e) {
                        console.error(`[verify_storage] User cleanup failed: ${e.message}`);
                        warnings.push('User cleanup failed (see server log)');
                    }
                }

                if (policyCreated) {
                    try {
                        const { data: delPolicyData } = await http.del(
                            `${baseUrl}/api/v1/mc/policy/${mintedPolicyName}`,
                            { headers: { keycloaktoken: muse_token }, ...NO_REDIRECT_TOKEN_CONFIG }
                        );
                        if (delPolicyData?.status !== 'deleted') {
                            const msg = delPolicyData?.message ?? delPolicyData?.error ?? '';
                            if (!isNotFoundResponse(msg)) {
                                console.error(`[verify_storage] Policy cleanup failed: ${JSON.stringify(delPolicyData)}`);
                                warnings.push('Policy cleanup failed (see server log)');
                            }
                        }
                    } catch (e) {
                        console.error(`[verify_storage] Policy cleanup failed: ${e.message}`);
                        warnings.push('Policy cleanup failed (see server log)');
                    }
                }

                if (warnings.length > 0 && result) {
                    result.cleanup_warning = warnings.join('; ');
                }
            }

            return {
                content: [{
                    type: 'text',
                    text: JSON.stringify(result, null, 2),
                }],
                ...(isError ? { isError: true } : {}),
            };
        },
    );
};

module.exports.validateHostAllowlist = validateHostAllowlist;
