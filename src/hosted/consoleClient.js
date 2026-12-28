'use strict';

const { readBodyCapped, BodyTooLarge } = require('./boundedBody');

const REQUEST_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

class AccountServiceError extends Error {
    constructor(message, status, options) {
        super(message, options);
        this.status = status;
    }
}

// A rejected status still leaves a body on the connection; cancel it so the connection is freed.
function discardBody(response) {
    if (!response.body || typeof response.body.cancel !== 'function') return;
    response.body.cancel().catch(() => {}); // already closed or errored: nothing left to free
}

async function readCapped(response) {
    try {
        return await readBodyCapped(response, MAX_RESPONSE_BYTES);
    } catch (err) {
        if (err instanceof BodyTooLarge) throw new AccountServiceError('The XNS account service answer was larger than expected.', 200, { cause: err });
        throw new AccountServiceError('The XNS account service answer was cut off.', 200, { cause: err });
    }
}

/**
 * Calls the account service with the caller's own bearer token. The base URL is fixed in the
 * configuration and paths are constants in the tools, so the token only ever goes to that host.
 * Redirects are not followed, which would hand the token to another host.
 *
 * Every failure keeps its original error as `cause` and is passed to `logFailure` (server side
 * only; the message the caller sees stays generic). Neither the token nor the URL is logged.
 *
 * @param {{baseUrl:string, fetchImpl?: typeof fetch, logFailure?: (event:string, err:Error) => void}} options
 */
function createConsoleClient({ baseUrl, fetchImpl = fetch, logFailure = () => {} }) {
    function fail(event, message, status, cause) {
        const error = new AccountServiceError(message, status, { cause });
        logFailure(event, error);
        return error;
    }

    async function requestJson(method, path, bearerToken, body) {
        const headers = { Authorization: `Bearer ${bearerToken}`, Accept: 'application/json' };
        const init = { method, redirect: 'manual', headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
        let response;
        try {
            response = await fetchImpl(`${baseUrl}${path}`, init);
        } catch (err) {
            throw fail('console_request_failed', 'The XNS account service did not answer. Try again in a moment.', 0, err);
        }
        if (response.status !== 200) discardBody(response);
        if (response.status === 401 || response.status === 403) {
            throw new AccountServiceError('The XNS account service did not accept this sign-in. Disconnect and reconnect the XNS Cloud Storage connector (mcp.xns.tech), then try again.', response.status);
        }
        if (response.status !== 200) {
            throw new AccountServiceError(`The XNS account service answered with status ${response.status}. Try again later.`, response.status);
        }
        let text;
        try {
            text = await readCapped(response);
        } catch (err) {
            logFailure('console_body_failed', err);
            throw err;
        }
        try {
            return JSON.parse(text);
        } catch (err) {
            throw fail('console_json_failed', 'The XNS account service answer was not readable.', 200, err);
        }
    }
    // A POST is sent once and never repeated here: a second try after a lost answer is the caller's choice.
    return {
        getJson: (path, bearerToken) => requestJson('GET', path, bearerToken),
        postJson: (path, bearerToken, body) => requestJson('POST', path, bearerToken, body),
    };
}

module.exports = { createConsoleClient, AccountServiceError };
