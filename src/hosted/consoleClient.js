'use strict';

const REQUEST_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

class AccountServiceError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function tooLarge() {
    return new AccountServiceError('The XNS account service answer was larger than expected.', 200);
}

// Counts bytes as they arrive and stops reading at the cap, so an oversized answer is never
// held in memory. A fetch stand-in without a body stream falls back to text().
async function readCapped(response) {
    const declared = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : NaN);
    if (declared > MAX_RESPONSE_BYTES) {
        if (response.body && typeof response.body.cancel === 'function') response.body.cancel().catch(() => {});
        throw tooLarge();
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
        const text = await response.text();
        if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw tooLarge();
        return text;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            received += value.length;
            if (received > MAX_RESPONSE_BYTES) {
                await reader.cancel().catch(() => {});
                throw tooLarge();
            }
            chunks.push(value);
        }
    } catch (err) {
        if (err instanceof AccountServiceError) throw err;
        throw new AccountServiceError('The XNS account service answer was cut off.', 200);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * Calls the account service with the caller's own bearer token. The base URL is fixed in the
 * configuration and paths are constants in the tools, so the token only ever goes to that host.
 * Redirects are not followed, which would hand the token to another host.
 *
 * @param {{baseUrl:string, fetchImpl?: typeof fetch}} options
 */
function createConsoleClient({ baseUrl, fetchImpl = fetch }) {
    async function getJson(path, bearerToken) {
        let response;
        try {
            response = await fetchImpl(`${baseUrl}${path}`, {
                method: 'GET',
                redirect: 'manual',
                headers: { Authorization: `Bearer ${bearerToken}`, Accept: 'application/json' },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
        } catch {
            throw new AccountServiceError('The XNS account service did not answer. Try again in a moment.', 0);
        }
        if (response.status === 401 || response.status === 403) {
            throw new AccountServiceError('The XNS account service did not accept this sign-in. Disconnect and reconnect the XNS connector, then try again.', response.status);
        }
        if (response.status !== 200) {
            throw new AccountServiceError(`The XNS account service answered with status ${response.status}. Try again later.`, response.status);
        }
        const text = await readCapped(response);
        try {
            return JSON.parse(text);
        } catch {
            throw new AccountServiceError('The XNS account service answer was not readable.', 200);
        }
    }
    return { getJson };
}

module.exports = { createConsoleClient, AccountServiceError };
