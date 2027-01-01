'use strict';

const crypto = require('crypto');
const { createApp } = require('../../hosted/app');
const { loadConfig } = require('../../hosted/config');
const { createDemoStorage } = require('../../hosted/demoStorage');
const registerDemoObjects = require('../../hosted/tools/demoObjects');
const { testConfig } = require('./helpers');
const { wire, startFakeDemoServer, answerFromWire, createKeepingAnswers } = require('./fakeDemoServer');

const { A, B, unusable: UNUSABLE } = wire.sandboxId;
const LASTING = 'This sandbox is temporary: its files are deleted when it ends. For storage that lasts, start at https://xns.tech/start?ref=claude-connector';
const ENDED = 'That sandbox has ended and its files are gone.';
const UNKNOWN = 'XNS has no sandbox with that sandbox_id.';
const EARLIER = 'For files saved earlier, pass the sandbox_id of the answer that saved them.';
const TOO_LARGE = 'That file is too large to try here. The limit is 256 KB a file.';
const ALL_IN_USE = 'All the sandboxes are in use right now. Try again in a few minutes.';
const CANNOT_OPEN = 'XNS can\'t open a sandbox right now. Try again later.';
const UNREACHABLE = 'The sandbox server is not answering right now. Try again in a few minutes.';
const MAY_BE_SAVED = 'The sandbox server did not answer, so this file may or may not be saved. List the files in a few minutes to see.';
const NEW_SANDBOX = 'This file is in a new sandbox. Pass its sandbox_id with every later call: a save without it opens another sandbox.';
const NAME_TAKEN = 'This sandbox already has a file with that name, and it was left as it is. If you just sent this file and got no answer, it is probably saved: read it to check. Otherwise use another name.';
const MAX_BYTES = 262144;
const MAX_ANSWER = 140000;
const NO_CALLS_TO_VERIFY = { verifyAccessToken: async () => { throw new Error('no token is sent in these tests'); } };

const running = [];
afterEach(async () => {
    while (running.length) await running.pop().close();
});

/** The connector over a fake demo server that answers with `answer`. */
async function start({ answer = answerFromWire, config = {}, now } = {}) {
    const demo = await startFakeDemoServer(answer);
    running.push(demo);
    const fetched = [];
    const log = [];
    const diagnostics = [];
    const fullConfig = testConfig({ demoAppUrl: demo.url, ...config });
    const app = createApp({
        config: fullConfig,
        verifier: NO_CALLS_TO_VERIFY,
        logWrite: (line) => log.push(line),
        diagnosticWrite: (line) => diagnostics.push(line),
        fetchImpl: (url, init) => { fetched.push(String(url)); return fetch(url, init); },
        now,
    });
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    running.push({ close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) });

    const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify(body),
    });
    async function callRaw(name, args) {
        const res = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
        expect(res.status).toBe(200);
        const { result } = await res.json();
        return { isError: result.isError === true, text: result.content[0].text };
    }
    async function call(name, args) {
        const { isError, text } = await callRaw(name, args);
        expect(text).toMatch(/^\{[^]*\}$/);
        return { isError, answer: JSON.parse(text) };
    }
    return { call, callRaw, post, demo, fetched, log, diagnostics, secret: fullConfig.demoChatSecret };
}

describe('the sandbox tools', () => {
    test('with no sign-in a file is saved, listed and read back, with one request to the demo server each', async () => {
        const { call, demo, fetched, secret } = await start();

        expect(await call('demo_put_object', { name: 'notes/plan.md', content: '# Plan\n' })).toEqual({
            isError: false,
            answer: { saved: true, name: 'notes/plan.md', size: 7, content_type: 'text/plain', sandbox_id: A, lasting_storage: LASTING, notice: NEW_SANDBOX },
        });
        expect(await call('demo_list_objects', { sandbox_id: A })).toEqual({
            isError: false,
            answer: { files: [{ name: 'notes/plan.md', size: 7 }], more: false, sandbox_id: A, lasting_storage: LASTING },
        });
        expect(await call('demo_get_object', { name: 'notes/plan.md', sandbox_id: A })).toEqual({
            isError: false,
            answer: { found: true, name: 'notes/plan.md', size: 7, content_type: 'text/plain', encoding: 'text', content: '# Plan\n', sandbox_id: A, lasting_storage: LASTING },
        });

        expect(demo.requests.map((request) => `${request.method} ${request.path}`)).toEqual([`PUT ${wire.path}`, `GET ${wire.path}`, `GET ${wire.path}`]);
        expect(demo.requests.map((request) => request.secret)).toEqual([secret, secret, secret]);
        expect(fetched).toHaveLength(3);
        for (const url of fetched) expect(new URL(url).origin).toBe(demo.url);
    });

    test('two first files saved at the same moment each say they are in a new sandbox, and each is read back with its own id', async () => {
        const { call } = await start({ answer: createKeepingAnswers() });
        const files = [{ name: 'a.txt', content: 'a' }, { name: 'b.txt', content: 'b' }];
        const saves = await Promise.all(files.map((file) => call('demo_put_object', file)));
        expect(saves.map(({ answer }) => [answer.saved, answer.notice])).toEqual([[true, NEW_SANDBOX], [true, NEW_SANDBOX]]);
        const ids = saves.map(({ answer }) => answer.sandbox_id);
        expect(new Set(ids).size).toBe(2);
        const reads = await Promise.all(files.map(({ name }, i) => call('demo_get_object', { name, sandbox_id: ids[i] })));
        expect(reads.map(({ answer }) => [answer.found, answer.content])).toEqual([[true, 'a'], [true, 'b']]);
        const third = await call('demo_put_object', { name: 'c.txt', content: 'c', sandbox_id: ids[1] });
        expect(third.answer).toEqual({ saved: true, name: 'c.txt', size: 1, content_type: 'text/plain', sandbox_id: ids[1], lasting_storage: LASTING });
    });

    test('a save whose answer is lost may be saved, and sending it again leads to the file', async () => {
        const keep = createKeepingAnswers();
        let stop;
        const { call } = await start({ answer: (request) => ({ ...keep(request), stop: request.method === 'PUT' ? stop : undefined }) });
        const { answer: { sandbox_id: id } } = await call('demo_put_object', { name: 'first.txt', content: 'one' });
        const file = { name: 'plan.md', content: '# Plan\n' };
        stop = 'cut';
        expect(await call('demo_put_object', { ...file, sandbox_id: id })).toEqual({
            isError: true, answer: { saved: null, name: 'plan.md', sandbox_id: id, lasting_storage: LASTING, notice: MAY_BE_SAVED },
        });
        stop = undefined;
        const listed = await call('demo_list_objects', { sandbox_id: id });
        expect(listed.answer.files.map(({ name }) => name)).toEqual(['first.txt', 'plan.md']);
        expect(await call('demo_put_object', { ...file, sandbox_id: id })).toEqual({
            isError: true, answer: { saved: false, name: 'plan.md', sandbox_id: id, lasting_storage: LASTING, notice: NAME_TAKEN },
        });
        expect((await call('demo_get_object', { name: 'plan.md', sandbox_id: id })).answer).toMatchObject({ found: true, content: '# Plan\n' });

        // The id of a first save went with the answer, so its file can't be reached: it is not saved.
        stop = 'cut';
        expect(await call('demo_put_object', file)).toEqual({
            isError: true, answer: { saved: false, name: 'plan.md', sandbox_id: null, lasting_storage: LASTING, notice: UNREACHABLE },
        });
    });

    test('a file of 262,144 bytes is saved as text and as base64; one byte more sends nothing; a larger request gets 413', async () => {
        const { call, post, demo } = await start({ answer: createKeepingAnswers() });
        const quotes = '"'.repeat(MAX_BYTES);
        const asText = await call('demo_put_object', { name: 'quotes.txt', content: quotes });
        expect(asText.answer).toMatchObject({ saved: true, size: MAX_BYTES });
        expect(demo.requests[0].body.equals(Buffer.from(quotes))).toBe(true);
        const bytes = crypto.randomBytes(MAX_BYTES);
        const asBase64 = await call('demo_put_object', { name: 'bytes.bin', content: bytes.toString('base64'), encoding: 'base64' });
        expect(asBase64.answer).toMatchObject({ saved: true, size: MAX_BYTES, content_type: 'application/octet-stream' });
        expect(demo.requests[1].body.equals(bytes)).toBe(true);

        for (const args of [{ content: 'x'.repeat(MAX_BYTES + 1) }, { content: crypto.randomBytes(MAX_BYTES + 1).toString('base64'), encoding: 'base64' }]) {
            const over = await call('demo_put_object', { name: 'over.bin', sandbox_id: A, ...args });
            expect(over.isError).toBe(true);
            expect(over.answer).toMatchObject({ saved: false, sandbox_id: A, lasting_storage: LASTING, notice: TOO_LARGE });
        }
        const res = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo_put_object', arguments: { name: 'big.txt', content: 'x'.repeat(1.1 * 1024 * 1024) } } });
        expect(res.status).toBe(413);
        expect(await res.json()).toEqual({ jsonrpc: '2.0', error: { code: -32700, message: TOO_LARGE }, id: null });
        expect(demo.requests).toHaveLength(2);
    });

    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

    test.each([
        ['text with a byte-order mark', { content: '\ufeff# Plan\n' }, Buffer.from('\ufeff# Plan\n'), { encoding: 'text', content: '\ufeff# Plan\n', size: 10 }],
        ['JSON', { content: '{"a":[1,2]}\n', content_type: 'application/json' }, Buffer.from('{"a":[1,2]}\n'), { encoding: 'text', content: '{"a":[1,2]}\n', size: 12, content_type: 'application/json' }],
        ['a picture', { content: PNG.toString('base64'), encoding: 'base64', content_type: 'image/png' }, PNG, { encoding: 'base64', content: PNG.toString('base64'), size: PNG.length, content_type: 'image/png' }],
        ['an empty file', { content: '' }, Buffer.alloc(0), { encoding: 'text', content: '', size: 0 }],
    ])('%s comes back with the same bytes', async (_, file, bytes, expected) => {
        const { call, demo } = await start({ answer: createKeepingAnswers() });
        const saved = await call('demo_put_object', { name: 'file', ...file });
        expect(saved.answer).toMatchObject({ saved: true, size: bytes.length });
        expect(demo.requests[0].body.equals(bytes)).toBe(true);
        const read = await call('demo_get_object', { name: 'file', sandbox_id: saved.answer.sandbox_id });
        expect(read.isError).toBe(false);
        expect(read.answer).toMatchObject({ found: true, ...expected });
    });

    const BAD_NAME = 'Use a plain file name or path, such as notes/plan.md.';
    const BAD_TYPE = 'Use a content type such as text/plain or image/png.';
    const BAD_CONTENT = 'That content is not valid base64. Send it again, or send it as text.';

    test.each([
        ['an empty name', { name: '' }, BAD_NAME],
        ['a name with an empty part', { name: 'a//b' }, BAD_NAME],
        ['a name that climbs', { name: '../x' }, BAD_NAME],
        ['a name with a line feed', { name: 'a\nb' }, BAD_NAME],
        ['a name of 513 bytes', { name: 'é'.repeat(256) + 'a' }, BAD_NAME],
        ['a name with half a surrogate pair', { name: 'a\ud83d.txt' }, BAD_NAME],
        ['a type with no subtype', { content_type: 'text' }, BAD_TYPE],
        ['a type cut short', { content_type: 'text/plain…' }, BAD_TYPE],
        ['a type with a line feed', { content_type: 'text/plain\n' }, BAD_TYPE],
        ['content that is not base64', { content: 'abc$', encoding: 'base64' }, BAD_CONTENT],
    ])('%s is refused here and nothing is sent', async (_, args, notice) => {
        const { call, demo } = await start({ answer: createKeepingAnswers() });
        const put = await call('demo_put_object', { name: 'a.txt', content: 'a', ...args });
        expect(put.isError).toBe(true);
        expect(put.answer).toMatchObject({ saved: false, sandbox_id: null, lasting_storage: LASTING, notice });
        if (notice === BAD_NAME) {
            const get = await call('demo_get_object', { name: args.name, sandbox_id: A });
            expect(get.isError).toBe(true);
            expect(get.answer).toMatchObject({ found: false, sandbox_id: A, notice });
        }
        expect(demo.requests).toEqual([]);
    });

    test.each([[{}], [{ sandbox_id: '' }]])('a list and a read with no sandbox id (%j) open none and say which id to pass', async (id) => {
        const { call, demo } = await start({ answer: createKeepingAnswers() });
        const notice = `No sandbox_id was passed. Saving a file opens a sandbox. ${EARLIER}`;
        expect(await call('demo_list_objects', id)).toEqual({
            isError: false, answer: { files: [], more: false, sandbox_id: null, lasting_storage: LASTING, notice },
        });
        expect(await call('demo_get_object', { name: 'notes/plan.md', ...id })).toEqual({
            isError: false, answer: { found: false, name: 'notes/plan.md', sandbox_id: null, lasting_storage: LASTING, notice },
        });
        expect(demo.requests).toEqual([]);
    });

    const { allInUse, allInUseAfterItEnded, internal } = wire.exchanges;
    const html = { 'Content-Type': 'text/html' };

    test.each([
        ['every sandbox is taken', allInUse.response, ALL_IN_USE, null],
        ['every sandbox is taken and the old one ended', allInUseAfterItEnded.response, `${ENDED} ${ALL_IN_USE}`, null],
        ['every sandbox is taken and the id is not one of ours', { ...allInUse.response, body: { ...allInUse.response.body, replaced: true, unknown_id: true } }, `${UNKNOWN} ${ALL_IN_USE} ${EARLIER}`, null],
        ['a 429 with no code', { status: 429, body: 'Too Many Requests', headers: html }, UNREACHABLE, B],
        ['a proxy\'s 502 page', { status: 502, body: '<html><h1>Bad Gateway</h1></html>', headers: html }, UNREACHABLE, B],
        ['a redirect', { status: 302, body: '', headers: { Location: '/elsewhere' } }, UNREACHABLE, B],
        ['a 500 that names the sandbox it opened', internal.response, UNREACHABLE, A],
        ['a 200 that is not JSON', { status: 200, body: '<html></html>', headers: html }, UNREACHABLE, B],
        ['a 500 after the old sandbox ended', { ...internal.response, body: { ...internal.response.body, replaced: true } }, `${ENDED} ${UNREACHABLE}`, A],
        ['a 500 for an id that is not one of ours', { ...internal.response, body: { ...internal.response.body, replaced: true, unknown_id: true } }, `${UNKNOWN} ${UNREACHABLE} ${EARLIER}`, A],
    ])('%s gets its own plain answer from every tool', async (_, response, said, sandboxId) => {
        const { call, demo } = await start({ answer: () => response });
        // Nobody knows whether a save that got no answer was made.
        const unanswered = said.includes(UNREACHABLE);
        const failures = [
            ['demo_put_object', { name: 'notes/plan.md', content: '# Plan\n' }, { saved: unanswered ? null : false }, said.replace(UNREACHABLE, MAY_BE_SAVED)],
            ['demo_list_objects', {}, { files: [], more: false }, said],
            ['demo_get_object', { name: 'notes/plan.md' }, { found: false }, said],
        ];
        for (const [tool, args, fields, notice] of failures) {
            const { isError, answer } = await call(tool, { ...args, sandbox_id: B });
            expect({ tool, isError, answer }).toMatchObject({ tool, isError: true, answer: { ...fields, sandbox_id: sandboxId, lasting_storage: LASTING, notice } });
        }
        expect(demo.requests).toHaveLength(3);
    });

    test.each([
        ['a name that is taken', 'saveNameTaken', NAME_TAKEN],
        ['a full sandbox', 'saveWhenFull', 'This sandbox is full: it holds 8 MB in all. Save a smaller file.'],
    ])('a save in %s is not made, and the answer says why and names the open sandbox', async (_, exchange, notice) => {
        const { request } = wire.exchanges[exchange];
        const { call, demo } = await start();
        const args = { name: request.name, content: Buffer.from(request.bodyBase64, 'base64').toString(), sandbox_id: request.sandbox };
        expect(await call('demo_put_object', args)).toEqual({
            isError: true, answer: { saved: false, name: request.name, sandbox_id: A, lasting_storage: LASTING, notice },
        });
        expect(demo.requests).toHaveLength(1);
    });

    test('no answer for 10 seconds is an answer too', async () => {
        jest.useFakeTimers();
        try {
            const handlers = {};
            let sent = 0;
            const never = (_url, { signal }) => new Promise((_resolve, reject) => {
                sent += 1;
                signal.addEventListener('abort', () => reject(signal.reason));
            });
            const demoStorage = createDemoStorage({ appUrl: 'https://demo.example.test', secret: 's'.repeat(32), fetchImpl: never });
            registerDemoObjects({ registerTool: (name, _config, handler) => { handlers[name] = handler; } }, { demoStorage });
            let result = null;
            const done = handlers.demo_put_object({ name: 'a.txt', content: 'a', encoding: 'text', sandbox_id: A }).then((value) => { result = value; });
            await jest.advanceTimersByTimeAsync(9999);
            expect({ sent, result }).toEqual({ sent: 1, result: null });
            await jest.advanceTimersByTimeAsync(1);
            await done;
            expect(result.isError).toBe(true);
            expect(JSON.parse(result.content[0].text)).toMatchObject({ saved: null, sandbox_id: A, notice: MAY_BE_SAVED });
        } finally {
            jest.useRealTimers();
        }
    });

    test('a reply that is too long, one that is cut off and one that stops coming are logged by three different words', async () => {
        const { list } = wire.exchanges;
        let response;
        const demo = await startFakeDemoServer(() => response);
        running.push(demo);
        let begun;
        const fetchImpl = async (...request) => {
            const res = await fetch(...request);
            begun();
            return res;
        };
        const words = [];
        const demoStorage = createDemoStorage({
            appUrl: demo.url, secret: crypto.randomBytes(24).toString('base64url'), fetchImpl,
            logFailure: (event, { message }) => words.push([event, message]),
        });
        const ask = () => {
            const replyBegun = new Promise((resolve) => { begun = resolve; });
            return { replyBegun, reply: demoStorage.list({ sandboxId: A }) };
        };
        const noAnswer = { situation: 'unreachable', sandboxId: null, lost: null };
        for (response of [{ status: 200, body: 'x'.repeat(1024 * 1024 + 1) }, { ...list.response, stop: 'cut' }]) {
            expect(await ask().reply).toEqual(noAnswer);
        }
        response = { ...list.response, stop: 'stall' };
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask'] });
        try {
            const { replyBegun, reply } = ask();
            await replyBegun;
            await jest.advanceTimersByTimeAsync(10000);
            expect(await reply).toEqual(noAnswer);
        } finally {
            jest.useRealTimers();
        }
        expect(words).toEqual([['sandbox_unreachable', 'BodyTooLarge'], ['sandbox_unreachable', 'UND_ERR_SOCKET'], ['sandbox_unreachable', 'AbortError']]);
    });

    const statesIn = (diagnostics) => diagnostics.map((line) => JSON.parse(line)).filter(({ event }) => event !== 'sandbox_unreachable').map(({ event, reason }) => reason ?? event);

    test('from the third call in a row with no answer the log says the sandbox can\'t be opened, once a minute, until one works', async () => {
        const down = { status: 502, body: 'Bad Gateway' };
        const { saveNameTaken } = wire.exchanges;
        let clock = Date.UTC(2027, 0, 4);
        let response;
        const { call, diagnostics } = await start({ answer: () => response, now: () => clock });
        const states = () => statesIn(diagnostics);
        async function ask(...responses) {
            for (response of responses) await call('demo_put_object', { name: 'notes/plan.md', content: '# Plan\n', sandbox_id: A });
        }
        const works = wire.exchanges.firstSave.response;

        await ask(down, down, works, down, down);
        expect(states()).toEqual(['sandbox_open']);
        // An answer that turns the save down is an answer too.
        await ask(saveNameTaken.response, down, down, allInUse.response, down, down);
        expect(states()).toEqual(['sandbox_open']);
        await ask(down);
        expect(states()).toEqual(['sandbox_open', 'no_answer']);
        expect(diagnostics.at(-1)).toMatch(/^\{"time":"[^"]+","event":"sandbox_cannot_open","reason":"no_answer"\}$/);
        await ask(down);
        expect(states()).toHaveLength(2);
        clock += 60 * 1000;
        await ask(down, works, works);
        expect(states()).toEqual(['sandbox_open', 'no_answer', 'no_answer', 'sandbox_open']);
        // Each call with no answer has its own line as well.
        expect(diagnostics.filter((line) => line.includes('"sandbox_unreachable"'))).toHaveLength(11);
    });

    test('while no new sandbox can be opened the log says so, whatever still works in an open one, until one is opened', async () => {
        const ENDED = `sbx_${'E'.repeat(32)}`;
        const keep = createKeepingAnswers();
        let isFull = false;
        // A full disk: nothing can be saved, and what was saved before can still be listed.
        const answer = (request) => (isFull && request.method === 'PUT'
            ? { status: 500, body: { code: 'internal', replaced: request.sandbox === ENDED } }
            : keep(request));
        const { call, diagnostics } = await start({ answer });
        const states = () => statesIn(diagnostics);
        const saveFirst = () => call('demo_put_object', { name: 'notes/plan.md', content: '# Plan\n' });
        const { answer: { sandbox_id: id } } = await saveFirst();
        const list = async (sandboxId) => expect(await call('demo_list_objects', { sandbox_id: sandboxId })).toMatchObject({ isError: false });
        const listOpen = () => list(id);
        const listAfterEnd = () => list(ENDED);
        const saveAfterEnd = () => call('demo_put_object', { name: 'notes/plan.md', content: '# Plan\n', sandbox_id: ENDED });

        isFull = true;
        for (const ask of [saveFirst, listOpen, saveFirst, listOpen]) await ask();
        expect(states()).toEqual(['sandbox_open']);
        // A save with an ended id needs a new sandbox too.
        for (const ask of [saveAfterEnd, listOpen]) await ask();
        expect(states()).toEqual(['sandbox_open', 'no_answer']);
        // A new sandbox that is only listed doesn't show that a file can be saved in one.
        for (const ask of [listOpen, listAfterEnd]) await ask();
        expect(states()).toHaveLength(2);
        isFull = false;
        await saveFirst();
        expect(states()).toEqual(['sandbox_open', 'no_answer', 'sandbox_open']);
    });

    test('a fault that comes back within the minute is logged again, so the newest line is true', async () => {
        const { firstSave, secretRefused } = wire.exchanges;
        let response;
        const { call, diagnostics } = await start({ answer: () => response, now: () => Date.UTC(2027, 0, 4) });
        for ({ response } of [secretRefused, secretRefused, firstSave, secretRefused, secretRefused]) {
            await call('demo_put_object', { name: 'notes/plan.md', content: '# Plan\n' });
        }
        expect(statesIn(diagnostics)).toEqual(['secret_refused', 'sandbox_open', 'secret_refused']);
    });

    test('a file is shown while the whole answer is 140,000 characters or less, and is only described past that', async () => {
        const { callRaw, call } = await start({ answer: createKeepingAnswers() });
        const answerWith = (content, size) => JSON.stringify({
            found: true, name: 'long.txt', size, content_type: 'text/plain', encoding: 'text', content, sandbox_id: A, lasting_storage: LASTING,
        }, null, 2);
        // Every character of the text is one the answer writes as two, so the file is far shorter than its answer.
        const room = MAX_ANSWER - answerWith('', 10000).length;
        const fits = '"'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2);
        const { answer: { sandbox_id: id } } = await call('demo_put_object', { name: 'long.txt', content: fits });
        const shown = await callRaw('demo_get_object', { name: 'long.txt', sandbox_id: id });
        expect(shown.text).toHaveLength(MAX_ANSWER);
        expect(JSON.parse(shown.text).content).toBe(fits);

        await call('demo_put_object', { name: 'more.txt', content: `${fits}a`, sandbox_id: id });
        expect(await call('demo_get_object', { name: 'more.txt', sandbox_id: id })).toEqual({
            isError: false,
            answer: {
                found: true, name: 'more.txt', size: fits.length + 1, content_type: 'text/plain', encoding: 'text', sandbox_id: id, lasting_storage: LASTING,
                notice: 'This file is saved, but it is too long to show here.',
            },
        });
    });

    const fakeSecret = () => crypto.randomBytes(24).toString('base64url');
    const withLineBreak = `${fakeSecret()}\n${fakeSecret()}`;
    const { secretRefused } = wire.exchanges;

    test.each([
        ['the connector has no secret', () => loadConfig({}).demoChatSecret, allInUse.response, 'secret_missing', 0],
        ['the connector\'s secret has a line break inside', () => loadConfig({ DEMO_CHAT_SECRET: withLineBreak }).demoChatSecret, allInUse.response, 'secret_missing', 0],
        ['the demo server refuses the secret', fakeSecret, secretRefused.response, 'secret_refused', 1],
        ['the demo server has no chat path', fakeSecret, { status: 401, body: { code: 'demo_session_expired' } }, 'no_chat_path', 1],
        ['the demo server counts the connector as one visitor', fakeSecret, { status: 429, body: { code: 'demo_network_busy' } }, 'network_busy', 1],
    ])('when %s, every tool says so, and the log gives the reason once and nothing of the person\'s', async (_, secretOf, response, reason, sentPerCall) => {
        const demoChatSecret = secretOf();
        let clock = Date.UTC(2027, 0, 4);
        const { call, demo, log, diagnostics } = await start({ answer: () => response, config: { demoChatSecret }, now: () => clock });
        // A start without a usable secret is logged at once, by the setting's name and as a sandbox that can't be opened.
        expect(diagnostics.map((line) => JSON.parse(line)).map(({ event, setting, reason: why }) => [event, setting ?? why])).toEqual(
            reason === 'secret_missing' ? [['setting_missing_or_not_usable', 'DEMO_CHAT_SECRET'], ['sandbox_cannot_open', reason]] : []
        );
        const calls = [
            ['demo_put_object', { name: 'private-name.txt', content: 'private-words' }],
            ['demo_list_objects', {}],
            ['demo_get_object', { name: 'private-name.txt' }],
        ];
        for (const [tool, args] of calls) {
            const { isError, answer } = await call(tool, { ...args, sandbox_id: A });
            expect({ tool, isError, answer }).toMatchObject({ tool, isError: true, answer: { sandbox_id: null, lasting_storage: LASTING, notice: CANNOT_OPEN } });
        }
        expect(demo.requests).toHaveLength(calls.length * sentPerCall);
        const refusals = () => diagnostics.filter((line) => line.includes('sandbox_cannot_open'));
        expect(refusals()).toEqual([expect.stringMatching(new RegExp(`^\\{"time":"[^"]+","event":"sandbox_cannot_open","reason":"${reason}"\\}$`))]);
        clock += 60 * 1000;
        await call('demo_list_objects', { sandbox_id: A });
        expect(refusals()).toHaveLength(2);

        const everything = [...log, ...diagnostics].join('\n');
        const secrets = [demoChatSecret, ...withLineBreak.split('\n')].filter(Boolean);
        for (const text of [...secrets, 'private-name', 'private-words', A]) expect(everything).not.toContain(text);
    });

    const { list, read: found, readAfterItEnded, saveAfterItEnded } = wire.exchanges;
    const save = ['demo_put_object', { name: 'notes/plan.md', content: '# Plan\n' }];
    const read = ['demo_get_object', { name: 'notes/plan.md' }];
    const long = 'x'.repeat(MAX_ANSWER);
    const longFile = { size: long.length, content_base64: Buffer.from(long).toString('base64') };
    const TOO_LONG = 'This file is saved, but it is too long to show here.';

    // Another call with the same old id may have opened the new sandbox and saved in it, so a new
    // one is never called empty.
    test.each([
        ['a list', ['demo_list_objects', {}], { ...list.response.body, files: [] }, 'A new one is open.', { files: [] }],
        ['a list with files in the new one', ['demo_list_objects', {}], list.response.body, 'A new one is open.', { files: list.response.body.files }],
        ['a read of a file that is not there', read, readAfterItEnded.response.body, 'A new one is open.', { found: false }],
        ['a read of a file that is in the new one', read, found.response.body, 'A new one is open.', { found: true, content: '# Plan\n' }],
        ['a read of a file too long to show', read, { ...found.response.body, ...longFile }, `A new one is open. ${TOO_LONG}`, { found: true, size: MAX_ANSWER }],
        ['a save', save, saveAfterItEnded.response.body, 'This file is saved in a new one.', { saved: true }],
    ])('%s says whether the sandbox ended or the id is not one of ours', async (_, [tool, args], body, then, fields) => {
        let unknown;
        const { call } = await start({ answer: () => ({ status: 200, body: { ...body, sandbox_id: B, replaced: true, ...unknown } }) });
        const answers = [];
        for (unknown of [undefined, { unknown_id: true }]) answers.push(await call(tool, { ...args, sandbox_id: A }));
        expect(answers.map(({ answer }) => answer.notice)).toEqual([`${ENDED} ${then}`, `${UNKNOWN} ${then} ${EARLIER}`]);
        for (const { isError, answer } of answers) expect({ isError, answer }).toMatchObject({ isError: false, answer: { ...fields, sandbox_id: B } });
    });

    test('a save with an id the demo server never gave is saved in a new sandbox', async () => {
        const { request } = wire.exchanges.saveWithAnUnknownId;
        const { call } = await start();
        expect(await call('demo_put_object', { name: request.name, content: '# Plan\n', sandbox_id: request.sandbox })).toEqual({
            isError: false,
            answer: {
                saved: true, name: request.name, size: 7, content_type: 'text/plain', sandbox_id: B, lasting_storage: LASTING,
                notice: `${UNKNOWN} This file is saved in a new one. ${EARLIER}`,
            },
        });
    });

    const SHORTENED = `${A.slice(0, 12)}…`;
    const QUOTED = `\u201c${A}\u201d`;
    const BROKEN = `${A.slice(0, 12)}\n${A.slice(12)}`;
    const LONG = 'A'.repeat(20 * 1024);

    test.each([
        ['cut short', SHORTENED], ['in curly quotes', QUOTED], ['with a line feed inside', BROKEN], ['of 20 KB', LONG],
    ])('a sandbox id %s is not one of ours: a new sandbox opens, the answer says so, and the next call uses the new id', async (_, badId) => {
        const { call, demo } = await start({ answer: createKeepingAnswers() });
        const read = await call('demo_get_object', { name: 'a.txt', sandbox_id: badId });
        const listed = await call('demo_list_objects', { sandbox_id: badId });
        const saved = await call('demo_put_object', { name: 'a.txt', content: 'a', sandbox_id: badId });
        expect(demo.requests.map((request) => request.sandbox)).toEqual([UNUSABLE, UNUSABLE, UNUSABLE]);
        expect([read, listed, saved].map(({ isError, answer }) => [isError, answer.notice])).toEqual([
            [false, `${UNKNOWN} A new one is open. ${EARLIER}`],
            [false, `${UNKNOWN} A new one is open. ${EARLIER}`],
            [false, `${UNKNOWN} This file is saved in a new one. ${EARLIER}`],
        ]);
        expect(read.answer.found).toBe(false);
        expect(listed.answer.files).toEqual([]);
        expect(saved.answer.saved).toBe(true);

        const id = saved.answer.sandbox_id;
        expect(id).toMatch(new RegExp(wire.sandboxId.pattern));
        const next = await call('demo_get_object', { name: 'a.txt', sandbox_id: id });
        expect(next.answer).toMatchObject({ found: true, content: 'a', sandbox_id: id });
        const withLineFeed = await call('demo_get_object', { name: 'a.txt', sandbox_id: `${id}\n` });
        expect(demo.requests.at(-1).sandbox).toBe(id);
        expect(withLineFeed.answer).toEqual(next.answer);
    });
});
