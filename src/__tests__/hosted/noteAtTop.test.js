'use strict';
// "Open the setup guide" is refused after the steps were redrawn, so the note goes to the top of the page.
const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');
const { openPage } = require('./fakePage');

test('after the link opens on a second press, the note at the top no longer says it could not be opened', async () => {
    let bundle;
    registerBundle({ registerTool: (_n, _c, h) => { bundle = h; } }, {});
    let presses = 0;
    const page = openPage({ host: async (method, params) => {
        if (method === 'tools/call') return bundle(params.arguments);
        if (method !== 'ui/open-link') return {};
        presses += 1;
        if (presses > 1) return {};
        await new Promise((r) => { setTimeout(r, 100); });
        throw new Error('request timed out');
    } });
    page.show({ structuredContent: { view: 'setup', steps: [{ options: [
        { id: 'this_computer', where: 'The computer you are working on.', setupTarget: 'local' },
    ] }] } });
    page.buttons('Show me the steps')[0].click();
    await page.settle();
    page.buttons('Open the setup guide')[0].click();
    page.buttons('Show me the steps')[0].click();
    await new Promise((r) => { setTimeout(r, 200); });
    expect(page.app.textContent).toContain('That link could not be opened');
    page.buttons('Open the setup guide')[0].click();
    await page.settle();
    expect(presses).toBe(2);
    expect(page.app.all((n) => n.classList.contains('note')).map((n) => n.textContent)).toEqual([]);
});
