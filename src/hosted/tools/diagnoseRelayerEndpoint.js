'use strict';

const { z } = require('zod');
const { jsonResult, failureResult, READ_ONLY_OPEN } = require('./results');
const { parsePublicHttpsUrl, resolvePublicAddress, EndpointRefused } = require('../ssrfGuard');
const { pinnedRequest } = require('../pinnedRequest');

const MAX_URL_LENGTH = 512;
const MAX_CODE_LENGTH = 64;
const STS_PATH = '/?Action=AssumeRoleWithWebIdentity&Version=2011-06-15';

function xmlErrorCode(body) {
    const match = /<Code>([A-Za-z0-9_.-]{1,64})<\/Code>/.exec(body);
    return match ? match[1].slice(0, MAX_CODE_LENGTH) : null;
}

function looksLikeXmlError(result) {
    return /xml/i.test(result.contentType) || /^\s*<\?xml|^\s*<(Error|ErrorResponse)\b/.test(result.body);
}

// An unsigned ListBuckets against an S3 gateway comes back as S3 error XML with status 403.
function s3Verdict(result) {
    const code = looksLikeXmlError(result) ? xmlErrorCode(result.body) : null;
    return { status: result.status, answersAsS3: result.status === 403 && code !== null, errorCode: code };
}

// An STS call with no token is refused with error XML (a client error), which a plain S3
// endpoint without STS does not produce for this action. This is a heuristic, not a login.
function stsVerdict(result) {
    const code = looksLikeXmlError(result) ? xmlErrorCode(result.body) : null;
    const clientError = result.status >= 400 && result.status < 500;
    const notSupported = ['NotImplemented', 'MethodNotAllowed', 'AccessDenied', 'SignatureDoesNotMatch'].includes(code);
    return { status: result.status, answers: clientError && code !== null && !notSupported, errorCode: code };
}

function describeFailure(err) {
    const code = String(err && err.code ? err.code : '');
    if (code === 'ECONNREFUSED') return 'the connection was refused.';
    if (code === 'ETIMEDOUT' || code === 'ABORT_ERR') return 'it did not answer in time.';
    if (code === 'ECONNRESET' || code === 'EPIPE') return 'the connection was closed early.';
    if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'the host could not be reached.';
    if (code.startsWith('ERR_TLS') || code.startsWith('ERR_SSL') || code === 'EPROTO') return 'the TLS handshake failed.';
    return 'the connection failed.';
}

/**
 * Tool: diagnose_relayer_endpoint. Public https only. The host name is resolved first, every
 * address must be public, and the connection goes to that resolved address.
 */
module.exports = function registerDiagnoseRelayerEndpoint(server, options = {}) {
    const lookup = options.lookup;
    const request = options.request;
    const dnsTimeoutMs = options.dnsTimeoutMs;
    const logError = options.logError || ((line) => process.stderr.write(`${line}\n`));

    server.registerTool(
        'diagnose_relayer_endpoint',
        {
            title: 'Diagnose Relayer endpoint',
            description: 'Check a Relayer\'s public https address: whether the name resolves, the TLS certificate (issuer, expiry), whether an S3 gateway answers an unsigned request, and whether its token service answers. Only public https addresses are contacted; private, loopback and link-local addresses are refused. Sends no credentials and follows no redirects.',
            inputSchema: {
                url: z.string().max(MAX_URL_LENGTH).describe('The Relayer\'s https address, for example https://relayer.example.com or https://relayer.example.com:9443.'),
            },
            annotations: READ_ONLY_OPEN,
        },
        async ({ url }) => {
            try {
                const target = parsePublicHttpsUrl(url);
                const resolved = await resolvePublicAddress(target, { lookup, timeoutMs: dnsTimeoutMs });
                const base = { hostname: target.hostname, port: target.port, address: resolved.address, family: resolved.family, request };
                const root = await pinnedRequest({ ...base, method: 'GET', path: '/' });
                const sts = await pinnedRequest({ ...base, method: 'POST', path: STS_PATH });
                return jsonResult({
                    host: target.hostname,
                    port: target.port,
                    dns: { addresses: resolved.all },
                    tls: root.tls,
                    redirect: root.status >= 300 && root.status < 400 ? 'The endpoint redirected; the redirect was not followed.' : null,
                    s3Gateway: s3Verdict(root),
                    sts: stsVerdict(sts),
                });
            } catch (err) {
                if (err instanceof EndpointRefused) return failureResult(err.message);
                // The raw error goes to stderr (code and message only, never the URL); the
                // caller gets one of a few fixed sentences.
                logError(`diagnose_relayer_endpoint failed: code=${err.code || 'none'} message=${err.message}`);
                return failureResult(`The endpoint could not be checked: ${describeFailure(err)}`);
            }
        }
    );
};
