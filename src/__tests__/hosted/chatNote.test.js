'use strict';
const { openPage } = require('./fakePage');

test('once a second press reaches the chat, the page no longer says to type the line by hand', async () => {
    let refuse = true;
    const sent = [];
    const page = openPage({ host: async (method, params) => {
        if (method !== 'ui/message') return {};
        if (refuse) throw new Error('request timed out');
        sent.push(params.content[0].text);
        return {};
    } });
    page.show({ structuredContent: { view: 'setup', offerSetup: true, steps: [{ options: [
        { id: 'this_computer', where: 'The computer you are working on.', setupTarget: 'local' },
    ] }] } });
    const button = page.buttons('Have Claude set it up')[0];
    button.click();
    await page.settle();
    expect(page.app.textContent).toContain('That could not be sent');
    refuse = false;
    button.click();
    await page.settle();
    expect(sent).toHaveLength(1);
    expect(button.textContent).toBe('Sent to the chat');
    expect(page.app.all((n) => n.classList.contains('note')).map((n) => n.textContent)).toEqual([]);
});
