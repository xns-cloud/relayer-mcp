'use strict';
const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');
const { openPage } = require('./fakePage');

test('once a retry shows the steps, the page no longer says the press did not work', async () => {
    let bundle;
    registerBundle({ registerTool: (_n, _c, h) => { bundle = h; } }, {});
    let fail = true;
    const page = openPage({ host: async (method, params) => {
        if (method !== 'tools/call') return {};
        if (fail) throw new Error('request timed out');
        return bundle(params.arguments);
    } });
    page.show({ structuredContent: { view: 'setup', steps: [{ options: [
        { id: 'this_computer', where: 'The computer you are working on.', setupTarget: 'local' },
    ] }] } });
    page.buttons('Show me the steps')[0].click();
    await page.settle();
    expect(page.app.textContent).toContain('That did not work');
    fail = false;
    page.buttons('Show me the steps')[0].click();
    await page.settle();
    expect(page.byId('relayer-steps').textContent).toContain('The page has a tab each for Claude Code');
    expect(page.app.all((n) => n.classList.contains('note')).map((n) => n.textContent)).toEqual([]);
});
