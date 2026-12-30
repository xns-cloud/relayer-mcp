'use strict';

const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');
const { openPage } = require('./fakePage');

const LOCAL_ANSWER_MS = 200;

/** The setup page with a slow answer for the local steps; cloud(args) answers for the cloud ones. */
function setupPage(cloud, localId = 'this_computer') {
    let bundle;
    registerBundle({ registerTool: (_name, _config, handler) => { bundle = handler; } }, {});
    const page = openPage({ host: async (method, params) => {
        if (method !== 'tools/call') return {};
        if (params.arguments.target === 'cloud') return (cloud || bundle)(params.arguments);
        await new Promise((r) => { setTimeout(r, LOCAL_ANSWER_MS); });
        return bundle(params.arguments);
    } });
    page.show({ structuredContent: { view: 'setup', account: { console: 'https://console.xns.tech' }, steps: [{ options: [
        { id: localId, where: 'The computer you are working on.', setupTarget: 'local' }, { where: 'A new cloud server.', setupTarget: 'cloud' },
    ] }] } });
    const [local, cloudButton] = page.buttons('Show me the steps');
    return {
        page, local, cloud: cloudButton,
        heading: () => page.byId('relayer-steps').all((n) => n.tag === 'h3')[0].textContent,
        localAnswer: () => new Promise((r) => { setTimeout(r, LOCAL_ANSWER_MS + 100); }),
    };
}

test('a late answer for an earlier choice does not replace the steps of the later choice', async () => {
    const { page, local, cloud, heading, localAnswer } = setupPage();
    local.click();
    cloud.click();
    await page.settle();
    expect(heading()).toBe('A new cloud server');
    await localAnswer();
    expect(heading()).toBe('A new cloud server');
    // The page still answers a new press.
    local.click();
    await localAnswer();
    expect(heading()).toBe('The computer you are working on');
});

test('when the later choice fails, the steps of the earlier choice still show', async () => {
    const { page, local, cloud, heading, localAnswer } = setupPage(async () => { throw new Error('request timed out'); });
    local.click();
    cloud.click();
    await page.settle();
    expect(page.app.textContent).toContain('That did not work: request timed out.');
    await localAnswer();
    expect(heading()).toBe('The computer you are working on');
});

test('the firewall note shows for a server, not for the person\'s own computer', async () => {
    for (const [id, shown] of [['this_computer', false], ['existing_server', true]]) {
        const { page, local, localAnswer } = setupPage(undefined, id);
        local.click();
        await localAnswer();
        expect(page.byId('relayer-steps').textContent.includes('first close ports 8888 and 9000')).toBe(shown);
    }
});

test('the setup page has a button that opens the console', () => {
    expect(setupPage().page.buttons('Open the XNS console')).toHaveLength(1);
});

test('the guide address is also shown as text, for a chat that never answers the request to open a link', async () => {
    const url = 'https://xns.tech/docs/getting-started';
    const never = new Promise(() => {});
    const host = (method) => (method === 'ui/open-link' ? never : Promise.resolve(
        method === 'tools/call' ? { structuredContent: { guide: { label: 'Open the setup guide', url }, nextSteps: [] } } : {}));
    const page = openPage({ host });
    page.show({ structuredContent: { view: 'setup', account: {}, steps: [{ options: [{ id: 'this_computer', where: 'Here.', setupTarget: 'local' }] }] } });
    page.buttons('Show me the steps')[0].click();
    await page.settle();
    page.buttons('Open the setup guide')[0].click();
    await page.settle();
    expect(page.byId('relayer-steps').textContent).toContain(url);
});
