'use strict';

const { readBodyCapped } = require('./boundedBody');

// The sandbox lives on the demo server; this is the connector's one way to it. Nothing is kept
// here between calls: the sandbox id comes in with each call and goes back with each answer.
const FILES_PATH = '/api/v1/chat-sandbox/files';
const TIMEOUT_MS = 10 * 1000;
// A file of 256 KB is about 342 KB as base64, and 500 long names stay under this too.
const MAX_REPLY_BYTES = 1024 * 1024;
const USABLE_ID = /^[A-Za-z0-9_-]{1,64}$/;
// Sent in place of an id a header can't carry. The demo server knows no such id, so it opens a new
// sandbox, as it does for any id it does not know. Without this, fetch throws on the id, and the
// same id fails again on every later call.
const UNUSABLE_ID = 'malformed';
const LOG_EVERY_MS = 60 * 1000;
// One call with no answer can be a cut connection. This many is the demo server.
const TOO_MANY_UNANSWERED = 3;

const isText = (value) => typeof value === 'string';
const isSize = (value) => Number.isSafeInteger(value) && value >= 0;
const isListed = (file) => file !== null && typeof file === 'object' && isText(file.name) && isSize(file.size);

// What each call needs from a 200 answer. Anything else counts as no answer.
const READERS = {
    save: (body) => body.saved === true && isText(body.name) && isSize(body.size) && isText(body.content_type)
        && { name: body.name, size: body.size, contentType: body.content_type },
    list: (body) => Array.isArray(body.files) && body.files.every(isListed)
        && { files: body.files.map(({ name, size }) => ({ name, size })), more: body.more === true },
    read: (body) => {
        if (body.found === false) return { found: false };
        return body.found === true && isSize(body.size) && isText(body.content_type) && isText(body.content_base64)
            && { found: true, size: body.size, contentType: body.content_type, bytes: Buffer.from(body.content_base64, 'base64') };
    },
};

function parseObject(text) {
    try {
        const value = JSON.parse(text);
        return value !== null && typeof value === 'object' ? value : {};
    } catch {
        return {};
    }
}

function whatWasLost({ replaced, unknown_id: unknownId }) {
    if (replaced !== true) return null;
    return unknownId === true ? 'unknown_id' : 'ended';
}

/**
 * What kind of failure an error is: the first code down its chain of causes, else the name of the
 * deepest cause. Never a message: a message can quote a header or an address.
 */
function kindOf(err) {
    let name = 'Error';
    for (let cause = err; cause; cause = cause.cause) {
        if (isText(cause.code)) return cause.code;
        if (isText(cause.name)) name = cause.name;
    }
    return name;
}

/**
 * Two kinds of log line, for whoever watches the service: a sandbox can't be opened, with the
 * reason, when that begins and then at most once a minute; and the first time it works after a
 * start or after that. The newest of them is what is true now.
 *
 * Calls with no answer are such a reason from the third in a row, and from the third that needed a
 * new sandbox since a file was last saved in one. The second count is there because an open sandbox
 * can go on answering while no new one can be opened: its answers say nothing about a new one.
 */
function createStateLog({ logEvent, now }) {
    let open = false;
    let loggedAt = -Infinity;
    let unanswered = 0;
    let notOpened = 0;
    function cannotOpen(reason) {
        const isDue = open || now() - loggedAt >= LOG_EVERY_MS;
        open = false;
        if (!isDue) return;
        loggedAt = now();
        logEvent('sandbox_cannot_open', { reason });
    }
    return {
        cannotOpen,
        notAnswered({ needsNew }) {
            unanswered += 1;
            if (needsNew) notOpened += 1;
            if (Math.max(unanswered, notOpened) >= TOO_MANY_UNANSWERED) cannotOpen('no_answer');
        },
        answered() {
            unanswered = 0;
        },
        worked({ savedInNew }) {
            if (savedInNew) notOpened = 0;
            if (open || notOpened > 0) return;
            open = true;
            logEvent('sandbox_open');
        },
    };
}

/**
 * Saves, lists and reads files in a person's sandbox: one request to the demo server per call, no
 * redirect, 10 seconds. Every call resolves, whatever goes wrong, to
 * { situation, sandboxId, lost, ...what the call returns }. The situation is `done`,
 * `name_taken`, `sandbox_full`, `all_in_use`, `cannot_open` or `unreachable`. `sandboxId` is the one
 * the demo server named, or null. `lost` says why that is not the sandbox whose id was sent:
 * `ended`, or `unknown_id` when the demo server never gave that id. It is null when nothing was lost.
 *
 * @param {object} options
 * @param {string} options.appUrl       the demo server's origin
 * @param {string} [options.secret]     what the demo server knows this connector by; none means no sandbox can be opened
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 * @param {(event:string, fields?:object) => void} [options.logEvent]
 * @param {(event:string, err:Error) => void} [options.logFailure]
 */
function createDemoStorage({ appUrl, secret, fetchImpl = fetch, now = Date.now, logEvent = () => {}, logFailure = () => {} }) {
    const state = createStateLog({ logEvent, now });
    // Said at the start, so the fault is known before the first person meets it.
    if (!secret) state.cannotOpen('secret_missing');

    async function send({ method, name, sandboxId, contentType, body }) {
        const url = new URL(FILES_PATH, appUrl);
        if (name !== undefined) url.search = `?name=${encodeURIComponent(name)}`;
        const headers = { 'X-Demo-Chat-Secret': secret };
        if (sandboxId) headers['X-Sandbox-Id'] = USABLE_ID.test(sandboxId) ? sandboxId : UNUSABLE_ID;
        if (contentType !== undefined) headers['Content-Type'] = contentType;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
            const res = await fetchImpl(url.href, { method, headers, body, redirect: 'manual', signal: controller.signal });
            return { status: res.status, body: parseObject(await readBodyCapped(res, MAX_REPLY_BYTES)) };
        } finally {
            clearTimeout(timer);
        }
    }

    function cannotOpen(reason, lost = null) {
        state.cannotOpen(reason);
        return { situation: 'cannot_open', sandboxId: null, lost };
    }

    function unreachable(why, known = { sandboxId: null, lost: null }) {
        logFailure('sandbox_unreachable', new Error(why));
        return { situation: 'unreachable', ...known };
    }

    async function askOnce(action, request) {
        if (!secret) return cannotOpen('secret_missing');
        let reply;
        try {
            reply = await send(request);
        } catch (err) {
            return unreachable(kindOf(err));
        }
        const { status, body } = reply;
        const known = { sandboxId: isText(body.sandbox_id) && USABLE_ID.test(body.sandbox_id) ? body.sandbox_id : null, lost: whatWasLost(body) };
        if (status === 403) return cannotOpen('secret_refused', known.lost);
        // The demo server answers 401 when it has no chat path and takes this for a website visitor.
        if (status === 401) return cannotOpen('no_chat_path', known.lost);
        if (status === 429 && body.code === 'demo_network_busy') return cannotOpen('network_busy', known.lost);
        if (status === 429 && body.code === 'demo_busy') return { situation: 'all_in_use', sandboxId: null, lost: known.lost };
        if (status === 409 && action === 'save' && (body.code === 'name_taken' || body.code === 'sandbox_full')) return { situation: body.code, ...known };
        const result = status === 200 && known.sandboxId !== null && READERS[action](body);
        if (!result) return unreachable(`status ${status}`, known);
        return { situation: 'done', ...known, ...result };
    }

    // Any answer, one that turns the call down too, ends a run of calls with no answer.
    async function ask(action, request) {
        const result = await askOnce(action, request);
        const needsNew = !request.sandboxId || result.lost !== null;
        if (result.situation === 'unreachable') state.notAnswered({ needsNew });
        else state.answered();
        if (result.situation === 'done') state.worked({ savedInNew: needsNew && action === 'save' });
        return result;
    }

    return {
        save: ({ name, bytes, contentType, sandboxId }) => ask('save', { method: 'PUT', name, sandboxId, contentType, body: bytes }),
        list: ({ sandboxId }) => ask('list', { method: 'GET', sandboxId }),
        read: ({ name, sandboxId }) => ask('read', { method: 'GET', name, sandboxId }),
    };
}

module.exports = { createDemoStorage };
