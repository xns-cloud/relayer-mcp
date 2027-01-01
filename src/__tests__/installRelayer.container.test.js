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
function build({ inContainer, infoFailure, containerProbed, socketExists, env = {}, contextEndpoint = 'unix:///var/run/docker.sock' }) {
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
        if (args[0] === 'info' && infoFailure === 'permission-denied') {
            const stderr = 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock';
            const err = new Error(`Command failed: docker info\n${stderr}`);
            err.code = 1;
            return cb(err, '', stderr);
        }
        if (args[0] === 'compose' && infoFailure === 'daemon-down') {
            const err = new Error(`Command failed: docker compose\n${DAEMON_DOWN}`);
            err.code = 1;
            return cb(err, '', DAEMON_DOWN);
        }
        if (args[0] === 'context') return cb(null, `${contextEndpoint}\n`, '');
        return cb(null, args[0] === 'info' ? '27.3.1\n' : '', '');
    });
    const fs = {
        readFile: jest.fn(async () => 'COMPOSE_PROFILES=loki\n'),
        writeFile: jest.fn(async () => {}),
        chmod: jest.fn(async () => {}),
        mkdtemp: jest.fn(async (prefix) => `${prefix}TEST`),
        mkdir: jest.fn(async () => {}),
        rm: jest.fn(async () => {}),
    };
    const installExec = jest.fn((cmd, args, opts, cb) => cb(null, '', ''));
    const dockerUtil = createDockerUtil({ execFile: dockerExec, env: {} });
    const server = { registerTool: jest.fn() };
    require('../tools/installRelayer')(server, { execFile: installExec, fs, dockerUtil, inContainer, containerProbed, socketExists, env, platform: 'linux' });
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
        // The same doubles build() uses: a regression must fail the assertions
        // below, not make a real folder, run a real curl or write a file.
        const installExec = jest.fn((cmd, args, opts, cb) => cb(null, '', ''));
        const fs = {
            readFile: jest.fn(async () => 'COMPOSE_PROFILES=loki\n'),
            writeFile: jest.fn(async () => {}),
            chmod: jest.fn(async () => {}),
            mkdtemp: jest.fn(async (prefix) => `${prefix}TEST`),
            mkdir: jest.fn(async () => {}),
            rm: jest.fn(async () => {}),
        };
        const server = { registerTool: jest.fn() };
        require('../tools/installRelayer')(server, { dockerUtil, execFile: installExec, fs, env: { RELAYER_MCP_IN_CONTAINER: '1' } });
        const { schema, handler } = readRegistration(server);
        const parsed = JSON.parse((await handler(z.object(schema).parse({ install_path: '/opt/x' }))).content[0].text);

        expect(parsed.error).toContain('running inside a container');
        expect(dockerUtil.findContainer).not.toHaveBeenCalled();
        expect(installExec).not.toHaveBeenCalled();
        expect(fs.writeFile).not.toHaveBeenCalled();
    });

    test('one docker info call serves both the permission check and the container check', async () => {
        const ctx = build({ inContainer: true, infoFailure: 'daemon-down' });
        await ctx.run();

        const infoCalls = ctx.dockerExec.mock.calls.filter((c) => c[1][0] === 'info');
        expect(infoCalls).toHaveLength(1);
    });

    test('a refused socket still gets the docker-group message, in a container too', async () => {
        const ctx = build({ inContainer: true, infoFailure: 'permission-denied' });
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain('usermod -aG docker');
        expect(parsed.error).not.toContain('running inside a container');
    });

    test('the message sends the user only to steps that work from a container', async () => {
        const ctx = build({ inContainer: true, infoFailure: 'no-cli' });
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain('--add-host=host.docker.internal:host-gateway');
        expect(parsed.error).toContain('access_key_id');
        expect(parsed.error).toContain('not bind_address 127.0.0.1');
        expect(parsed.error).not.toContain('relayer_ui_url');
    });
});

// A container guessed from /.dockerenv or the cgroup (containerProbed) is not certain:
// it may be docker-in-docker whose daemon has not started, or LXC with systemd.
describe('install_relayer in a container guessed from the environment probe', () => {
    let errSpy;
    beforeEach(() => { errSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => errSpy.mockRestore());

    const START_DOCKER = 'sudo systemctl start docker';
    const probed = (extra) => ({ inContainer: false, containerProbed: true, ...extra });

    test('docker present, daemon stopped, socket file present: start-docker advice', async () => {
        const ctx = build(probed({ infoFailure: 'daemon-down', socketExists: () => true }));
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain(START_DOCKER);
        expect(parsed.error).not.toContain('running inside a container');
    });

    test('no docker command: host advice that says so', async () => {
        const ctx = build(probed({ infoFailure: 'no-cli', socketExists: () => true }));
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain('running inside a container');
        expect(parsed.error).toContain('(no docker command)');
        expect(parsed.error).not.toContain('/var/run/docker.sock');
    });

    test('daemon stopped and the socket file absent: host advice that names the socket', async () => {
        const socketExists = jest.fn(() => false);
        const ctx = build(probed({ infoFailure: 'daemon-down', socketExists }));
        const { parsed } = await ctx.run();

        expect(socketExists).toHaveBeenCalledWith('/var/run/docker.sock');
        expect(parsed.error).toContain('running inside a container');
        expect(parsed.error).toContain('(no /var/run/docker.sock)');
        expect(parsed.error).not.toContain('no docker command');
    });

    test('daemon stopped, socket absent, but DOCKER_HOST is a tcp endpoint: start-docker advice', async () => {
        const ctx = build(probed({ infoFailure: 'daemon-down', socketExists: () => false, env: { DOCKER_HOST: 'tcp://10.0.0.5:2375' } }));
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain(START_DOCKER);
    });

    test('the active Docker context names a rootless socket that exists: start-docker advice', async () => {
        const socketExists = jest.fn((p) => p === '/run/user/1000/docker.sock');
        const ctx = build(probed({ infoFailure: 'daemon-down', socketExists, contextEndpoint: 'unix:///run/user/1000/docker.sock' }));
        const { parsed } = await ctx.run();

        expect(socketExists).toHaveBeenCalledWith('/run/user/1000/docker.sock');
        expect(parsed.error).toContain(START_DOCKER);
    });

    test('the active Docker context names a socket that is missing: host advice that names that socket', async () => {
        const ctx = build(probed({ infoFailure: 'daemon-down', socketExists: () => false, contextEndpoint: 'unix:///run/user/1000/docker.sock' }));
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain('(no /run/user/1000/docker.sock)');
    });

    test('the image flag is certain: host advice even when the socket file exists', async () => {
        const ctx = build({ infoFailure: 'daemon-down', socketExists: () => true, env: { RELAYER_MCP_IN_CONTAINER: '1' } });
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain('running inside a container');
        expect(parsed.error).toContain('refused the connection');
    });

    test('no flag and no probe signal: start-docker advice', async () => {
        const ctx = build({ inContainer: false, containerProbed: false, infoFailure: 'daemon-down', socketExists: () => false });
        const { parsed } = await ctx.run();

        expect(parsed.error).toContain(START_DOCKER);
    });
});
