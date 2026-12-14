'use strict';

const { readBodyCapped, BodyTooLarge } = require('./boundedBody');

const REQUEST_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

class AccountServiceError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

async function readCapped(response) {
    try {
        return await readBodyCapped(response, MAX_RESPONSE_BYTES);
    } catch (err) {
        if (err instanceof BodyTooLarge) throw new AccountServiceError('The XNS account service answer was larger than expected.', 200);
        throw new AccountServiceError('The XNS account service answer was cut off.', 200);
    }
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
