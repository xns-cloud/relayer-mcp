'use strict';
// MCP Apps lets a host refuse ui/message with a normal result: { isError: true }.
const { openPage } = require('./fakePage');

test('a line the host reports as not delivered is not shown as sent, and the type-it-yourself note stays', async () => {
    let presses = 0;
    const page = openPage({ host: async (method) => {
        if (method !== 'ui/message') return {};
        presses += 1;
        if (presses === 1) throw new Error('request timed out');
        return { isError: true };
    } });
    page.show({ structuredContent: { view: 'setup', offerSetup: true, steps: [{ options: [
        { id: 'this_computer', where: 'The computer you are working on.', setupTarget: 'local' },
    ] }] } });
    const button = page.buttons('Have Claude set it up')[0];
    button.click();
    await page.settle();
    expect(page.app.textContent).toContain('That could not be sent');
    button.click();
    await page.settle();
    expect(presses).toBe(2);
    expect({ label: button.textContent, off: button.disabled, told: page.app.textContent.includes('That could not be sent') })
        .toEqual({ label: 'Have Claude set it up', off: false, told: true });
});
