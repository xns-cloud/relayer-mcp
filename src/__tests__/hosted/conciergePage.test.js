'use strict';

const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');
const { openPage } = require('./fakePage');

const LOCAL_ANSWER_MS = 200;

test('a late answer for an earlier choice does not replace the steps of the later choice', async () => {
    let bundle;
    registerBundle({ registerTool: (_name, _config, handler) => { bundle = handler; } }, {});
    const page = openPage({ host: async (method, params) => {
        if (method !== 'tools/call') return {};
        if (params.arguments.target === 'local') await new Promise((r) => { setTimeout(r, LOCAL_ANSWER_MS); });
        return bundle(params.arguments);
    } });
    page.show({ structuredContent: { view: 'setup', account: {}, steps: [{ options: [
        { where: 'The computer you are working on.', setupTarget: 'local' }, { where: 'A new cloud server.', setupTarget: 'cloud' },
    ] }] } });
    const [local, cloud] = page.buttons('Show me the steps');
    const heading = () => page.byId('relayer-steps').all((n) => n.tag === 'h3')[0].textContent;
    local.click();
    cloud.click();
    await page.settle();
    expect(heading()).toBe('A new cloud server');
    await new Promise((r) => { setTimeout(r, LOCAL_ANSWER_MS + 100); });
    expect(heading()).toBe('A new cloud server');
    // The page still answers a new press.
    local.click();
    await new Promise((r) => { setTimeout(r, LOCAL_ANSWER_MS + 100); });
    expect(heading()).toBe('The computer you are working on');
});
