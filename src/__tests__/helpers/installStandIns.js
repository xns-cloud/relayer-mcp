'use strict';

// Stand-ins for a whole machine: its system, its home folder, its docker and curl
// commands and its disk. install_relayer and check_prerequisites run over them with
// the real dockerUtil, so a test says only what docker prints and what the disk does.

const fs = require('fs');
const path = require('path');
const { z } = require('zod');
const { readRegistration } = require('./mockRegistration');

const RELEASE_COMPOSE = fs.readFileSync(path.join(__dirname, '../fixtures/release-compose.yml'), 'utf8');
const RELEASE_ENV = 'COMPOSE_PROFILES=${RELAYER_AUDIT_MODE:-loki}\n';
const COMPOSE_URL = 'https://releases.xns.tech/relayer/release/docker-compose.yml?src=mcp';
const ENV_URL = 'https://releases.xns.tech/relayer/release/.env';

const GB = 1000 ** 3;

const SYSTEMS = {
    darwin: { platform: 'darwin', homedir: '/Users/ana' },
    win32: { platform: 'win32', homedir: 'C:\\Users\\ana' },
    linux: { platform: 'linux', homedir: '/home/ana', canWrite: () => true },
};

const osError = (code) => Object.assign(new Error(`${code}: refused by the system`), { code });

/**
 * docker and curl. `docker` maps a command ('info', 'compose up', 'ps', …) to
 * { stdout, stderr, error }; with an error the command fails, as execFile reports it.
 */
function execFileStandIn({ docker = {}, downloads = {}, files = {}, operatingSystem = 'Docker Desktop' }) {
    const answers = {
        info: { stdout: `28.5.1\tlinux\t${operatingSystem}\n` },
        'docker root': { stdout: '/var/lib/docker\n' },
        context: { stdout: 'unix:///var/run/docker.sock\n' },
        ...docker,
    };
    const bodies = { [COMPOSE_URL]: RELEASE_COMPOSE, [ENV_URL]: RELEASE_ENV, ...downloads };
    return jest.fn((cmd, args, options, callback) => {
        if (cmd === 'curl') {
            const url = args[args.length - 1];
            const into = args.indexOf('-o');
            if (into === -1) return callback(null, bodies[url], '');
            files[args[into + 1]] = bodies[url];
            return callback(null, '', '');
        }
        let command = args[0];
        if (command === 'compose') command = args.includes('up') ? 'compose up' : 'compose version';
        if (command === 'info' && args.join(' ').includes('DockerRootDir')) command = 'docker root';
        const { stdout = '', stderr = '', error } = answers[command] || {};
        return callback(error ? Object.assign(new Error(`Command failed: docker ${args.join(' ')}\n${stderr}`), error) : null, stdout, stderr);
    });
}

/**
 * A disk in memory. `mkdirError`, `writeErrors` (by file name) and `chmodError` are what
 * the system says in the install folder, which is new unless `folderIsThere`. `onDisk` maps
 * the path of a file that is there to its text, or to the error a read of it gives.
 */
function diskStandIn({ mkdirError, writeErrors = {}, chmodError, folderIsThere, onDisk = {} }) {
    const files = { ...onDisk };
    return {
        files,
        mkdtemp: jest.fn(async (prefix) => `${prefix}TEST`),
        // Like the real one, it returns the first folder it made, and nothing when all were there.
        mkdir: jest.fn(async (dir) => {
            if (mkdirError) throw mkdirError;
            return folderIsThere ? undefined : dir;
        }),
        readFile: jest.fn(async (file) => {
            if (!(file in files)) throw osError('ENOENT');
            if (files[file] instanceof Error) throw files[file];
            return files[file];
        }),
        writeFile: jest.fn(async (file, body, options) => {
            const error = writeErrors[path.win32.basename(file)];
            if (error) throw error;
            if (options?.flag === 'wx' && file in files) throw osError('EEXIST');
            files[file] = body;
        }),
        chmod: jest.fn(async () => { if (chmodError) throw chmodError; }),
        rm: jest.fn(async (dir) => {
            for (const file of Object.keys(files)) if (file.startsWith(dir)) delete files[file];
        }),
    };
}

/** Run install_relayer on a system. `args` are the caller's own, so the schema's defaults apply. */
async function install(system, { args = {}, mkdirError, writeErrors, chmodError, folderIsThere, onDisk, canWrite, ...machine } = {}) {
    const disk = diskStandIn({ mkdirError, writeErrors, chmodError, folderIsThere, onDisk });
    const execFile = execFileStandIn({ ...machine, files: disk.files });
    const server = { registerTool: jest.fn() };
    require('../../tools/installRelayer')(server, { ...SYSTEMS[system], ...(canWrite && { canWrite }), execFile, fs: disk, env: {} });
    const { schema, handler } = readRegistration(server);
    const result = await handler(z.object(schema).parse(args));
    const programs = (name) => execFile.mock.calls.filter(([cmd]) => cmd === name);
    return {
        answer: JSON.parse(result.content[0].text),
        isError: result.isError === true,
        disk,
        execFile,
        downloads: programs('curl').map(([, curlArgs]) => curlArgs[curlArgs.length - 1]),
        composeUp: programs('docker').find(([, dockerArgs]) => dockerArgs.includes('up')),
    };
}

/** Run check_prerequisites on a system. `unreadable` are the folders whose free space can't be read. */
async function checkPrerequisites(system, { portFree = async () => true, freeBytes = 500 * GB, unreadable = [], groupFile = 'docker:x:999:\n', canWrite, ...machine } = {}) {
    const { homedir } = SYSTEMS[system];
    const execFile = execFileStandIn(machine);
    const measured = [homedir, '/opt', '/var/lib/docker'];
    const statfs = jest.fn(async (dir) => {
        if (unreadable.includes(dir)) throw osError('EACCES');
        if (!measured.includes(dir)) throw osError('ENOENT');
        return { bavail: freeBytes, bsize: 1 };
    });
    const server = { registerTool: jest.fn() };
    require('../../tools/checkPrerequisites')(server, {
        ...SYSTEMS[system],
        ...(canWrite && { canWrite }),
        execFile,
        env: {},
        statfs,
        checkPort: portFree,
        environmentProbe: () => ({ ephemeral: false, signals: [] }),
        httpClient: { get: async () => ({ status: 200 }) },
        userInfo: () => ({ username: 'ana' }),
        fs: { readFile: async () => groupFile },
        procFs: { readdir: async () => [], readFile: async () => { throw osError('ENOENT'); } },
    });
    const { handler } = readRegistration(server);
    const answer = JSON.parse((await handler({})).content[0].text);
    return {
        answer,
        execFile,
        check: (name) => answer.checks.find((c) => c.name === name),
        failed: answer.checks.filter((c) => !c.passed).map((c) => c.name),
    };
}

module.exports = { SYSTEMS, RELEASE_COMPOSE, RELEASE_ENV, COMPOSE_URL, ENV_URL, GB, osError, install, checkPrerequisites };
