'use strict';

const https = require('https');

const REQUEST_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 64 * 1024;

/**
 * One https request to an address that was already screened. The connection goes to that
 * address (the lookup hook returns it), while the TLS name, SNI and Host header stay the
 * original host name. Redirects are never followed: a 3xx comes back as a status.
 *
 * The certificate is not enforced here (rejectUnauthorized is false) so a bad certificate can
 * be reported instead of failing the probe; only unsigned, secret-free requests are sent.
 *
 * @param {object} options
 * @param {string} options.hostname
 * @param {number} options.port
 * @param {string} options.address        the pinned, already screened address
 * @param {number} options.family         4 or 6
 * @param {string} [options.method]
 * @param {string} [options.path]
 * @param {Function} [options.request]    injected https.request (tests)
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxBytes]
 * @returns {Promise<{status:number, contentType:string, body:string, truncated:boolean,
 *                    tls:{authorized:boolean, authorizationError:string|null, protocol:string|null,
 *                         subject:string|null, issuer:string|null, validTo:string|null, daysRemaining:number|null}}>}
 */
function pinnedRequest(options) {
    const request = options.request || https.request;
    const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;

    return new Promise((resolve, reject) => {
        const req = request({
            host: options.hostname,
            port: options.port,
            method: options.method || 'GET',
            path: options.path || '/',
            servername: options.hostname,
            rejectUnauthorized: false,
            agent: false,
            lookup: (_host, _opts, callback) => callback(null, options.address, options.family),
            headers: { 'User-Agent': 'xns-mcp-diagnose', Accept: '*/*', 'Content-Length': 0 },
            timeout: timeoutMs,
            // The idle timeout above does not stop a slow trickle; this caps the whole request.
            signal: AbortSignal.timeout(timeoutMs * 2),
        }, (res) => {
            const chunks = [];
            let received = 0;
            let truncated = false;
            res.on('data', (chunk) => {
                if (truncated) return;
                received += chunk.length;
                if (received > maxBytes) {
                    truncated = true;
                    chunks.push(chunk.subarray(0, chunk.length - (received - maxBytes)));
                    res.destroy();
                    return;
                }
                chunks.push(chunk);
            });
            const finish = () => resolve({
                status: res.statusCode,
                contentType: String(res.headers['content-type'] || ''),
                body: Buffer.concat(chunks).toString('utf8'),
                truncated,
                tls: describeTls(res.socket),
            });
            res.on('end', finish);
            res.on('close', () => { if (truncated) finish(); });
            res.on('error', () => { if (truncated) finish(); else reject(new Error('The response was cut off.')); });
        });
        req.on('timeout', () => req.destroy(new Error('The request timed out.')));
        req.on('error', (err) => reject(new Error(err.message || 'The request failed.')));
        req.end();
    });
}

function describeTls(socket) {
    const empty = { authorized: false, authorizationError: null, protocol: null, subject: null, issuer: null, validTo: null, daysRemaining: null };
    if (!socket || typeof socket.getPeerCertificate !== 'function') return empty;
    const cert = socket.getPeerCertificate() || {};
    const validToMs = cert.valid_to ? Date.parse(cert.valid_to) : NaN;
    return {
        authorized: Boolean(socket.authorized),
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
        protocol: typeof socket.getProtocol === 'function' ? socket.getProtocol() : null,
        subject: cert.subject && cert.subject.CN ? String(cert.subject.CN) : null,
        issuer: cert.issuer && cert.issuer.O ? String(cert.issuer.O) : (cert.issuer && cert.issuer.CN ? String(cert.issuer.CN) : null),
        validTo: Number.isNaN(validToMs) ? null : new Date(validToMs).toISOString(),
        daysRemaining: Number.isNaN(validToMs) ? null : Math.floor((validToMs - Date.now()) / 86400000),
    };
}

module.exports = { pinnedRequest, REQUEST_TIMEOUT_MS, MAX_BODY_BYTES };
