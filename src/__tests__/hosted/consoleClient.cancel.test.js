'use strict';

const { createConsoleClient } = require('../../hosted/consoleClient');

function unfinishedBody() {
    const state = { canceled: false };
    const body = new ReadableStream({
        pull(controller) { controller.enqueue(Buffer.from('partial')); },
        cancel() { state.canceled = true; },
    });
    return { body, state };
}

describe('console client releases rejected responses', () => {
    test.each([401, 403, 500, 503, 302])('status %i: the unread body is canceled', async (status) => {
        const { body, state } = unfinishedBody();
        const client = createConsoleClient({ baseUrl: 'https://console.example.test', fetchImpl: async () => ({ status, headers: new Headers(), body }) });
        const error = await client.getJson('/x', 'token').catch((err) => err);
        expect(error.status).toBe(status);
        expect(state.canceled).toBe(true);
    });

    test('a status 200 body is read, not canceled up front', async () => {
        const body = new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('{"a":1}')); controller.close(); } });
        const client = createConsoleClient({ baseUrl: 'https://console.example.test', fetchImpl: async () => ({ status: 200, headers: new Headers(), body }) });
        await expect(client.getJson('/x', 'token')).resolves.toEqual({ a: 1 });
    });

    test('a response with no body stream is fine', async () => {
        const client = createConsoleClient({ baseUrl: 'https://console.example.test', fetchImpl: async () => ({ status: 503, text: async () => '' }) });
        await expect(client.getJson('/x', 'token')).rejects.toMatchObject({ status: 503 });
    });
});
