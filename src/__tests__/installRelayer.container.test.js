'use strict';

/**
 * install_relayer inside a container: when no Docker daemon can be reached it says
 * to run the Relayer on the host, and writes and starts nothing.
 */

const { z } = require('zod');
const { createDockerUtil } = require('../lib/dockerUtil');
const { readRegistration } = require('./helpers/mockRegistration');

const DAEMON_DOWN = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';

// `info` fails the way the real CLI does: ENOENT when the docker command is absent,
// otherwise the daemon-down text on stderr.
function build({ inContainer, infoFailure }) {
    const dockerExec = jest.fn((cmd, args, opts, cb) => {
        if (args[0] === 'info' && infoFailure === 'no-cli') {
            const err = new Error('spawn docker ENOENT');
            err.code = 'ENOENT';
            return cb(err, '', '');
        }
        if (args[0] === 'info' && infoFailure === 'daemon-down') {
            const err = new Error(`Command failed: docker info\n${DAEMON_DOWN}`);
            err.code = 1;
            return cb(err, '', DAEMON_DOWN);
        }
        if (args[0] === 'compose' && infoFailure === 'daemon-down') {
            const err = new Error(`Command failed: docker compose\n${DAEMON_DOWN}`);
            err.code = 1;
            return cb(err, '', DAEMON_DOWN);
        }
        if (args[0] === 'context') return cb(null, 'unix:///var/run/docker.sock\n', '');
        return cb(null, args[0] === 'info' ? '27.3.1\n' : '', '');
    });
    const fs = {
        readFile: jest.fn(async () => 'COMPOSE_PROFILES=loki\n'),
        writeFile: jest.fn(async () => {}),
        chmod: jest.fn(async () => {}),
        mkdtemp: jest.fn(async (prefix) => `${prefix}TEST`),
        rm: jest.fn(async () => {}),
    };
    const installExec = jest.fn((cmd, args, opts, cb) => cb(null, '', ''));
    const dockerUtil = createDockerUtil({ execFile: dockerExec, env: {} });
    const server = { registerTool: jest.fn() };
    require('../tools/installRelayer')(server, { execFile: installExec, fs, dockerUtil, inContainer });
    const { schema, handler } = readRegistration(server);
    const run = async () => {
        const result = await handler(z.object(schema).parse({ install_path: '/opt/xns-relayer' }));
        return { result, parsed: JSON.parse(result.content[0].text) };
    };
    return { run, fs, installExec, dockerExec };
}

describe('install_relayer in a container', () => {
    let errSpy;
    beforeEach(() => { errSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => errSpy.mockRestore());

    test.each(['no-cli', 'daemon-down'])('no daemon (%s): plain message, nothing written or started', async (infoFailure) => {
        const ctx = build({ inContainer: true, infoFailure });
        const { result, parsed } = await ctx.run();

        expect(result.isError).toBe(true);
        expect(parsed.success).toBe(false);
        expect(parsed.error).toContain('running inside a container');
        expect(parsed.error).toContain('run the Relayer on the host');
        expect(parsed.error).toContain('host.docker.internal');
        expect(ctx.fs.writeFile).not.toHaveBeenCalled();
        expect(ctx.installExec).not.toHaveBeenCalled();
        expect(ctx.dockerExec.mock.calls.map((c) => c[1][0])).not.toContain('compose');
    });

    test('a daemon that answers: the install carries on as before', async () => {
        const ctx = build({ inContainer: true, infoFailure: null });
        const { parsed } = await ctx.run();

        expect(parsed.error || '').not.toContain('running inside a container');
        expect(ctx.dockerExec.mock.calls.map((c) => c[1][0])).toContain('compose');
    });

    test('outside a container the daemon-stopped message is unchanged', async () => {
        const ctx = build({ inContainer: false, infoFailure: 'daemon-down' });
        const { parsed } = await ctx.run();

        expect(parsed.error).not.toContain('running inside a container');
        expect(parsed.error).toContain('sudo systemctl start docker');
    });

    test('the RELAYER_MCP_IN_CONTAINER env var turns the check on', async () => {
        const enoent = Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' });
        const dockerUtil = {
            docker: jest.fn(async () => { throw enoent; }),
            getDockerHost: async () => ({ remote: false, host: 'localhost' }),
            findContainer: jest.fn(),
        };
        const server = { registerTool: jest.fn() };
        require('../tools/installRelayer')(server, { dockerUtil, env: { RELAYER_MCP_IN_CONTAINER: '1' } });
        const { schema, handler } = readRegistration(server);
        const parsed = JSON.parse((await handler(z.object(schema).parse({ install_path: '/opt/x' }))).content[0].text);

        expect(parsed.error).toContain('running inside a container');
        expect(dockerUtil.findContainer).not.toHaveBeenCalled();
    });
});
