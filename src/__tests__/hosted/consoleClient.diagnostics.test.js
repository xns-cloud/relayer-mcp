'use strict';

const { createConsoleClient } = require('../../hosted/consoleClient');

const TOKEN = 'secret-bearer-value';

function make(fetchImpl) {
    const logged = [];
    const client = createConsoleClient({ baseUrl: 'https://console.example.test', fetchImpl, logFailure: (event, err) => logged.push({ event, err }) });
    return { client, logged };
}

describe('console client failure diagnostics', () => {
    test('a failed request keeps its cause and is logged, with a generic message for the caller', async () => {
        const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        const { client, logged } = make(async () => { throw reset; });
        const error = await client.getJson('/x', TOKEN).catch((err) => err);
        expect(error.message).toBe('The XNS account service did not answer. Try again in a moment.');
        expect(error.cause).toBe(reset);
        expect(logged.map((entry) => entry.event)).toEqual(['console_request_failed']);
        expect(JSON.stringify(logged.map((entry) => entry.err.message))).not.toContain(TOKEN);
    });

    test('a body that cannot be parsed keeps the parse error as its cause', async () => {
        const { client, logged } = make(async () => ({ status: 200, text: async () => '{not json' }));
        const error = await client.getJson('/x', TOKEN).catch((err) => err);
        expect(error.message).toBe('The XNS account service answer was not readable.');
        expect(error.cause).toBeInstanceOf(SyntaxError);
        expect(logged.map((entry) => entry.event)).toEqual(['console_json_failed']);
    });

    test('a stream failure keeps the stream error as its cause', async () => {
        const broken = new ReadableStream({ pull(controller) { controller.error(new Error('stream reset')); } });
        const { client, logged } = make(async () => ({ status: 200, headers: new Headers(), body: broken }));
        const error = await client.getJson('/x', TOKEN).catch((err) => err);
        expect(error.message).toBe('The XNS account service answer was cut off.');
        expect(error.cause.cause.message).toBe('stream reset');
        expect(logged.map((entry) => entry.event)).toEqual(['console_body_failed']);
    });
});
