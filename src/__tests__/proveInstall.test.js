'use strict';

/**
 * proveInstall.test.js — when the try-out with a real Docker may say the install worked.
 * Docker, the dashboard and the clock are stand-ins; nothing is started.
 */

const { installForReal } = require('../../ci/proveInstall');

const TABLE = 'CONTAINER ID   NAMES         STATUS\n';

/**
 * A machine where install_relayer has just started the containers. `lookAt` gives, for
 * each look, the lines docker inspect prints; `dashboard` whether it answers on that look.
 */
function machine({ lookAt, dashboard = () => true }) {
    let clock = 0;
    let look = 0;
    const said = [];
    const options = {
        installDir: '/Users/ana/xns-relayer',
        say: (line) => said.push(line),
        now: () => clock,
        sleep: async (ms) => { clock += ms; look++; },
        fetch: jest.fn(async () => {
            if (!dashboard(look)) throw new TypeError('fetch failed');
            return new Response('<html>');
        }),
        runDocker: (args) => {
            if (args[0] === 'inspect') return { stdout: `${lookAt(look).join('\n')}\n`, stderr: '' };
            return { stdout: args.includes('--quiet') ? 'aaa\nbbb\n' : TABLE, stderr: '' };
        },
    };
    const client = { callTool: async () => ({ content: [{ type: 'text', text: '{"success": true}' }] }) };
    return { said, options, minutes: () => clock / 60_000, run: () => installForReal(client, options) };
}

const RUNNING = ['running 0 /xns-relayer', 'running 0 /prometheus'];

describe('the install with a real Docker', () => {
    test('worked when every container runs and the dashboard answers, however long that takes within the limit', async () => {
        const world = machine({
            lookAt: (look) => (look < 3 ? ['running 0 /xns-relayer', 'created 0 /prometheus'] : RUNNING),
            dashboard: (look) => look >= 6,
        });

        await world.run();

        expect(world.minutes()).toBe(1);
        expect(world.options.fetch.mock.calls[0][0]).toBe('http://127.0.0.1:8888/');
        expect(world.said).toEqual([expect.stringContaining(TABLE)]);
    });

    test.each([
        ['a container has stopped', { lookAt: () => ['running 0 /xns-relayer', 'exited 0 /prometheus'] }, 'the dashboard answers'],
        ['a container keeps stopping and is started again', { lookAt: (look) => ['running 0 /xns-relayer', `running ${look} /prometheus`] }, 'the dashboard answers'],
        ['the dashboard does not answer', { lookAt: () => RUNNING, dashboard: () => false }, 'the dashboard does not answer'],
        ['no container is there', { lookAt: () => [] }, 'the dashboard answers'],
    ])('failed when %s until the time limit, with the list of containers', async (_label, setup, dashboard) => {
        const world = machine(setup);

        const err = await world.run().catch((e) => e);

        expect(err).toBeInstanceOf(Error);
        expect(err.message).toContain(dashboard);
        expect(err.message).toContain(TABLE);
        expect(world.minutes()).toBe(5);
        expect(world.said).toEqual([]);
    });
});
