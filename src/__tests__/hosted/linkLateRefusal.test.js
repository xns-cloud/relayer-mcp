'use strict';
// The first press hangs and times out only after a second press has opened the link.
const { openPage } = require('./fakePage');

test('once the link has opened, a late failure of an earlier press does not say it could not be opened', async () => {
    let presses = 0; let opened = 0;
    const page = openPage({ host: async (method) => {
        if (method !== 'ui/open-link') return {};
        presses += 1;
        if (presses === 1) {
            await new Promise((r) => { setTimeout(r, 100); });
            throw new Error('request timed out');
        }
        opened += 1;
        return {};
    } });
    page.show({ structuredContent: { view: 'setup', account: { console: 'https://console.xns.tech' }, steps: [] } });
    const button = page.buttons('Open the XNS console')[0];
    button.click();
    button.click();
    await new Promise((r) => { setTimeout(r, 200); });
    expect(opened).toBe(1);
    expect(page.app.all((n) => n.classList.contains('note')).map((n) => n.textContent)).toEqual([]);
});
