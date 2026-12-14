'use strict';

const registerAccountStatus = require('../../hosted/tools/getAccountStatus');
const registerRelayers = require('../../hosted/tools/listMyRelayers');

const GENERIC = 'The XNS account service answered in an unexpected form. Try again later.';

function toolWith(register, answer) {
    let handler;
    register({ registerTool: (_name, _config, fn) => { handler = fn; } }, { consoleClient: { getJson: async () => answer } });
    return () => handler({ authInfo: { token: 'token' } });
}

describe('get_account_status answer shapes', () => {
    test.each([
        ['JSON null', null],
        ['a string', 'oops'],
        ['an array', []],
        ['no accounts field', {}],
        ['accounts null', { accounts: null }],
        ['accounts an object', { accounts: {} }],
        ['accounts a string', { accounts: 'none' }],
    ])('%s gives the generic service error', async (_label, answer) => {
        const result = await toolWith(registerAccountStatus, answer)();
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe(GENERIC);
    });

    test('a valid empty list still works', async () => {
        const result = await toolWith(registerAccountStatus, { accounts: [] })();
        expect(result.isError).toBeUndefined();
        expect(JSON.parse(result.content[0].text)).toEqual({ totalThisMonthUsd: null, accounts: [] });
    });
});

describe('list_my_relayers answer shapes', () => {
    test.each([
        ['JSON null', null],
        ['an object', {}],
        ['a string', 'oops'],
        ['a number', 3],
    ])('%s gives the generic service error', async (_label, answer) => {
        const result = await toolWith(registerRelayers, answer)();
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe(GENERIC);
    });

    test('a valid empty list still works', async () => {
        const result = await toolWith(registerRelayers, [])();
        expect(result.isError).toBeUndefined();
        expect(JSON.parse(result.content[0].text)).toEqual({ count: 0, relayers: [] });
    });
});
