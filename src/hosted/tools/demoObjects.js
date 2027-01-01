'use strict';

const { z } = require('zod');
const { jsonResult, READ_ONLY_OPEN } = require('./results');

// Adds a file to a sandbox that ends by itself. It never replaces one.
const SANDBOX_WRITE = Object.freeze({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });

const MAX_FILE_BYTES = 256 * 1024;
const MAX_NAME_BYTES = 512;
const MAX_TYPE_CHARACTERS = 100;
const MAX_ANSWER_CHARACTERS = 140000;
// How much of a name or an id that can't be used is repeated back.
const MAX_NAME_SHOWN = 512;
const MAX_ID_SHOWN = 64;

const LASTING_STORAGE = 'This sandbox is temporary: its files are deleted when it ends. For storage that lasts, start at https://xns.tech/start?ref=claude-connector';
const EARLIER_FILES = 'For files saved earlier, pass the sandbox_id of the answer that saved them.';
// Why an answer is not about the sandbox whose id was passed.
const LOST = Object.freeze({
    ended: 'That sandbox has ended and its files are gone.',
    unknown_id: 'XNS has no sandbox with that sandbox_id.',
});
const NEW_ONE = 'A new one is open.';
const SAVED_IN_NEW_ONE = 'This file is saved in a new one.';
const TOO_LARGE = 'That file is too large to try here. The limit is 256 KB a file.';
const NOTICES = Object.freeze({
    no_sandbox_id: `No sandbox_id was passed. Saving a file opens a sandbox. ${EARLIER_FILES}`,
    file_not_found: 'This sandbox has no file with that name.',
    too_long_to_show: 'This file is saved, but it is too long to show here.',
    too_large: TOO_LARGE,
    bad_name: 'Use a plain file name or path, such as notes/plan.md.',
    bad_content: 'That content is not valid base64. Send it again, or send it as text.',
    bad_content_type: 'Use a content type such as text/plain or image/png.',
    name_taken: 'This sandbox already has a file with that name, and it was left as it is. If you just sent this file and got no answer, it is probably saved: read it to check. Otherwise use another name.',
    sandbox_full: 'This sandbox is full: it holds 8 MB in all. Save a smaller file.',
    all_in_use: 'All the sandboxes are in use right now. Try again in a few minutes.',
    cannot_open: 'XNS can\'t open a sandbox right now. Try again later.',
    unreachable: 'The sandbox server is not answering right now. Try again in a few minutes.',
    may_be_saved: 'The sandbox server did not answer, so this file may or may not be saved. List the files in a few minutes to see.',
    new_sandbox: 'This file is in a new sandbox. Pass its sandbox_id with every later call: a save without it opens another sandbox.',
});

const DEFAULT_TYPE = Object.freeze({ text: 'text/plain', base64: 'application/octet-stream' });
const TOKEN = '[\\w!#$%&\'*+.^`|~-]+';
const CONTENT_TYPE = new RegExp(`^${TOKEN}/${TOKEN}(?: *; *${TOKEN}=(?:${TOKEN}|"[\\x20\\x21\\x23-\\x5b\\x5d-\\x7e]*"))*$`);

const isUsableType = (type) => type.length <= MAX_TYPE_CHARACTERS && CONTENT_TYPE.test(type);

// A name travels in a web address. One with an empty part, "." or ".." would be rewritten on the
// way, and half of a surrogate pair can't be written in an address at all.
function isUsableName(name) {
    return name.isWellFormed()
        && Buffer.byteLength(name) <= MAX_NAME_BYTES
        && !/[\x00-\x1f\x7f]/.test(name)
        && !name.split('/').some((part) => part === '' || part === '.' || part === '..');
}

// Buffer.from skips what is not base64, so the text is checked before it is decoded.
// DECISION: line breaks and spaces are allowed, because encoders add them. Missing padding is not,
// because it is how text that was cut short looks.
function decodeBase64(content) {
    const text = content.replace(/\s+/g, '');
    return text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text) ? Buffer.from(text, 'base64') : null;
}

/** The bytes as text when they are valid UTF-8, a byte-order mark kept; else as base64. */
function encodeContent(bytes) {
    try {
        return { encoding: 'text', content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
    } catch {
        return { encoding: 'base64', content: bytes.toString('base64') };
    }
}

/** One answer: the tool's own fields, then the sandbox, the lasting-storage line and the notice. */
function answer(fields, sandboxId, notice, isError = false) {
    const result = jsonResult({ ...fields, sandbox_id: sandboxId, lasting_storage: LASTING_STORAGE, ...(notice ? { notice } : {}) });
    return isError ? { ...result, isError: true } : result;
}

// A notice. When the sandbox that was asked for is lost, that comes first. With an id XNS never
// gave, files saved earlier can still be there under another id, so how to reach them comes last.
function withNews(lost, ...sentences) {
    return [LOST[lost], ...sentences, lost === 'unknown_id' && EARLIER_FILES].filter(Boolean).join(' ');
}

const nameSchema = z.string().describe('File name or path, for example notes/plan.md.');
const sandboxIdSchema = z.string().optional().describe('The sandbox_id of the newest answer in this conversation. Leave it out for the first file.');

/**
 * Tools: demo_put_object, demo_list_objects and demo_get_object. Open to everyone: a person saves a
 * file in a sandbox of their own, in the chat, before they have an account. Every answer, a failure
 * too, is one JSON object that says what happened and which sandbox comes next.
 */
module.exports = function registerDemoObjects(server, { demoStorage, logFailure = () => {} }) {
    /**
     * Registers one tool. `failed` gives the tool's own fields in a failure. `unanswered` is the
     * situation to report when a call with a sandbox id got no answer. `run` gets the arguments, the
     * sandbox id (null when there is none) and `fail`, and returns the answer.
     */
    function register(name, { title, description, inputSchema, annotations, failed, unanswered = 'unreachable', run }) {
        server.registerTool(name, { title, description, inputSchema, annotations: { ...annotations, title } }, async (args) => {
            const sandboxId = args.sandbox_id?.trim() || null;
            const sentId = sandboxId && sandboxId.slice(0, MAX_ID_SHOWN);
            const fail = (reason, { id = sentId, lost = null } = {}) => {
                const situation = reason === 'unreachable' && sandboxId ? unanswered : reason;
                return answer(failed(args, situation), id, withNews(lost, NOTICES[situation]), true);
            };
            try {
                return await run(args, { sandboxId, fail });
            } catch (err) {
                // Where it happened, never the message: a message can quote a name or the content.
                logFailure(`tool_failed:${name}`, Object.assign(new Error(err.name), { stack: String(err.stack).split('\n').filter((line) => /^\s+at /.test(line)).join('\n') }));
                return fail('unreachable');
            }
        });
    }

    // What the demo server did not do. "All in use" and "can't open" leave no sandbox to name; for
    // the others it is the one the answer named, else the one that was passed in.
    function failedReply({ situation, sandboxId, lost }, fail) {
        if (situation === 'all_in_use' || situation === 'cannot_open') return fail(situation, { id: null, lost });
        return fail(situation, { id: sandboxId ?? undefined, lost });
    }

    register('demo_put_object', {
        title: 'Try it: save a file',
        description: 'Save a file right here, with no account, in a private XNS sandbox that is deleted when it ends. Up to 256 KB a file. Save the first file on its own, without sandbox_id, and wait for the answer: it gives the sandbox_id to pass with every later call. It never replaces a file. Use it when someone wants to try XNS.',
        inputSchema: {
            name: nameSchema,
            content: z.string().describe('What to save: text, or base64 when encoding is base64.'),
            encoding: z.enum(['text', 'base64']).default('text').describe('How content is written. Use base64 for anything that is not text.'),
            content_type: z.string().optional().describe('For example text/markdown or image/png. Without it: text/plain for text, application/octet-stream for base64.'),
            sandbox_id: sandboxIdSchema,
        },
        annotations: SANDBOX_WRITE,
        // null when nobody knows. A save without a sandbox id that got no answer is not saved: the
        // demo server drops a sandbox whose id reached nobody.
        failed: ({ name }, situation) => ({ saved: situation === 'may_be_saved' ? null : false, name: name.slice(0, MAX_NAME_SHOWN) }),
        unanswered: 'may_be_saved',
        async run({ name, content, encoding, content_type: givenType }, { sandboxId, fail }) {
            if (!isUsableName(name)) return fail('bad_name');
            const contentType = givenType || DEFAULT_TYPE[encoding];
            if (!isUsableType(contentType)) return fail('bad_content_type');
            const bytes = encoding === 'base64' ? decodeBase64(content) : Buffer.from(content, 'utf8');
            if (bytes === null) return fail('bad_content');
            if (bytes.length > MAX_FILE_BYTES) return fail('too_large');
            const reply = await demoStorage.save({ name, bytes, contentType, sandboxId });
            if (reply.situation !== 'done') return failedReply(reply, fail);
            const fields = { saved: true, name: reply.name, size: reply.size, content_type: reply.contentType };
            if (reply.lost) return answer(fields, reply.sandboxId, withNews(reply.lost, SAVED_IN_NEW_ONE));
            return answer(fields, reply.sandboxId, sandboxId === null ? NOTICES.new_sandbox : null);
        },
    });

    register('demo_list_objects', {
        title: 'Try it: list files',
        description: 'List the files in the sandbox demo_put_object opened in this conversation, with their sizes. No account needed.',
        inputSchema: { sandbox_id: sandboxIdSchema },
        annotations: READ_ONLY_OPEN,
        failed: () => ({ files: [], more: false }),
        async run(_args, { sandboxId, fail }) {
            if (sandboxId === null) return answer({ files: [], more: false }, null, NOTICES.no_sandbox_id);
            const reply = await demoStorage.list({ sandboxId });
            if (reply.situation !== 'done') return failedReply(reply, fail);
            return answer({ files: reply.files, more: reply.more }, reply.sandboxId, reply.lost && withNews(reply.lost, NEW_ONE));
        },
    });

    register('demo_get_object', {
        title: 'Try it: read a file',
        description: 'Read a file back from the sandbox demo_put_object opened in this conversation. Text comes back as text, anything else as base64. No account needed.',
        inputSchema: { name: nameSchema, sandbox_id: sandboxIdSchema },
        annotations: READ_ONLY_OPEN,
        failed: ({ name }) => ({ found: false, name: name.slice(0, MAX_NAME_SHOWN) }),
        async run({ name }, { sandboxId, fail }) {
            if (!isUsableName(name)) return fail('bad_name');
            if (sandboxId === null) return answer({ found: false, name }, null, NOTICES.no_sandbox_id);
            const reply = await demoStorage.read({ name, sandboxId });
            if (reply.situation !== 'done') return failedReply(reply, fail);
            const newOne = reply.lost && NEW_ONE;
            if (!reply.found) return answer({ found: false, name }, reply.sandboxId, withNews(reply.lost, newOne ?? NOTICES.file_not_found));
            const about = { found: true, name, size: reply.size, content_type: reply.contentType };
            const { encoding, content } = encodeContent(reply.bytes);
            const whole = answer({ ...about, encoding, content }, reply.sandboxId, withNews(reply.lost, newOne));
            if (whole.content[0].text.length <= MAX_ANSWER_CHARACTERS) return whole;
            return answer({ ...about, encoding }, reply.sandboxId, withNews(reply.lost, newOne, NOTICES.too_long_to_show));
        },
    });
};

module.exports.TOO_LARGE = TOO_LARGE;
