'use strict';

const { createConsoleClient, AccountServiceError } = require('../../hosted/consoleClient');

const MIB = 1024 * 1024;

function streamOf(chunks) {
    let canceled = false;
    let index = 0;
    const body = new ReadableStream({
        pull(controller) {
            if (canceled || index >= chunks.length) { controller.close(); return; }
            controller.enqueue(chunks[index]);
            index += 1;
        },
        cancel() { canceled = true; },
    });
    return { body, pulled: () => index };
}

describe('console client response cap', () => {
    const client = (response) => createConsoleClient({ baseUrl: 'https://console.example.test', fetchImpl: async () => response });

    test('reads a normal JSON answer from the stream', async () => {
        const { body } = streamOf([Buffer.from('{"a":'), Buffer.from('1}')]);
        await expect(client({ status: 200, headers: new Headers(), body }).getJson('/x', 't')).resolves.toEqual({ a: 1 });
    });

    test('stops reading at 1 MiB without buffering the rest', async () => {
        const chunks = Array.from({ length: 100 }, () => Buffer.alloc(64 * 1024, 'a'));
        const { body, pulled } = streamOf(chunks);
        const error = await client({ status: 200, headers: new Headers(), body }).getJson('/x', 't').catch((err) => err);
        expect(error).toBeInstanceOf(AccountServiceError);
        expect(error.message).toMatch(/larger than expected/);
        expect(pulled()).toBeLessThan(40);
    });

    test('a declared length over the cap is refused before any body is read', async () => {
        const { body } = streamOf([Buffer.from('{}')]);
        const headers = new Headers({ 'content-length': String(MIB + 1) });
        await expect(client({ status: 200, headers, body }).getJson('/x', 't')).rejects.toThrow(/larger than expected/);
        expect(body.locked).toBe(false);
    });

    test('counts bytes, not characters', async () => {
        const text = JSON.stringify({ s: '€'.repeat(400000) }); // 1.2 million bytes, 400 thousand characters
        const response = { status: 200, headers: new Headers(), text: async () => text };
        await expect(client(response).getJson('/x', 't')).rejects.toThrow(/larger than expected/);
    });

    test('a stream that fails part-way is a plain service error', async () => {
        const body = new ReadableStream({ start(controller) { controller.error(new Error('reset')); } });
        await expect(client({ status: 200, headers: new Headers(), body }).getJson('/x', 't')).rejects.toBeInstanceOf(AccountServiceError);
    });
});

describe('console client POST', () => {
    function recording(answer = { status: 200, headers: new Headers(), text: async () => '{"ok":true}' }) {
        const calls = [];
        const fetchImpl = async (url, init) => { calls.push({ url, init }); return answer; };
        return { calls, client: createConsoleClient({ baseUrl: 'https://console.example.test', fetchImpl }) };
    }

    test('sends the body as JSON once, with the caller\'s token and no redirect following', async () => {
        const { calls, client } = recording();
        await expect(client.postJson('/api/x', 'the-token', { plan: 'twelve' })).resolves.toEqual({ ok: true });
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://console.example.test/api/x');
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.redirect).toBe('manual');
        expect(calls[0].init.body).toBe('{"plan":"twelve"}');
        expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer the-token', Accept: 'application/json', 'Content-Type': 'application/json' });
    });

    test('a GET carries no body and no content type', async () => {
        const { calls, client } = recording();
        await client.getJson('/api/x', 't');
        expect(calls[0].init.method).toBe('GET');
        expect('body' in calls[0].init).toBe(false);
        expect(calls[0].init.headers).toEqual({ Authorization: 'Bearer t', Accept: 'application/json' });
    });

    test('a refused POST is not sent again', async () => {
        const { calls, client } = recording({ status: 502, headers: new Headers() });
        await expect(client.postJson('/api/x', 't', {})).rejects.toThrow(/status 502/);
        expect(calls).toHaveLength(1);
    });
});
