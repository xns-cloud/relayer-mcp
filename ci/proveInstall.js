'use strict';

// Tries the package on the machine it runs on, the way a person gets it: packed, started
// with npx, and asked to install the Relayer.
//
//   node ci/proveInstall.js                 changes nothing but the install folder, which it takes away again
//   node ci/proveInstall.js --real-docker   starts a real Relayer; only on a GitHub machine, which is thrown away
//
// GitHub's Mac and Windows machines have no Docker Desktop. So install_relayer runs with
// a stand-in for the docker command, and with everything else real: this system's paths
// and home folder, its file system and its curl.

const { execSync, execFile, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');
const { defaultInstallDir, hostSystem } = require('../src/lib/hostSystem');
const manifest = require('../manifest.json');
const pkg = require('../package.json');

// Words of the Linux advice. On a Mac or on Windows they send a person nowhere.
const LINUX_ONLY = ['sudo', 'apt-get', 'systemctl', 'usermod', '/opt/', 'ss -tlnp', 'df -h', 'nvm', '&&', 'file:///home'];

const REQUEST_LIMIT = { timeout: 400_000 }; // compose itself is stopped after five minutes

// What the docker command says in each state, as execFile reports it.
const NO_PIPE = 'error during connect: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.';
const NO_SOCKET = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';
const DOCKER_STATES = {
    'not installed': () => ({ error: { code: 'ENOENT' } }),
    closed: (platform) => ({ error: { code: 1 }, stderr: platform === 'win32' ? NO_PIPE : NO_SOCKET }),
    'not answering': () => ({ error: { killed: true, signal: 'SIGTERM' } }),
    running: () => ({ stdout: '28.5.1\tlinux\tDocker Desktop\n' }),
};

/** execFile for the tools: docker is the stand-in, every other program is this machine's own. */
function withDocker(state, platform, started) {
    return (program, args, options, callback) => {
        if (program !== 'docker') return execFile(program, args, options, callback);
        if (args.includes('up')) started.push(args);
        const { error = null, stdout = '', stderr = '' } = args[0] === 'info' || state !== 'running' ? DOCKER_STATES[state](platform) : {};
        return callback(error && Object.assign(new Error(`docker ${args[0]}: ${state}`), error), stdout, stderr);
    };
}

const textOf = (result) => result.content.map(({ text }) => text).join('\n');

/** Runs the checks and returns the lines of the report. Throws at the first thing that is wrong. */
async function prove({ realDocker, work, say }) {
    const { platform } = hostSystem();
    const installDir = defaultInstallDir();
    const run = (command) => execSync(command, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
    const check = (isRight, message) => { if (!isRight) throw new Error(message); };
    const checkAdvice = (text) => {
        if (platform !== 'darwin' && platform !== 'win32') return;
        const found = LINUX_ONLY.filter((word) => text.includes(word));
        check(found.length === 0, `Linux advice on this system: ${found.join(', ')}\n${text}`);
    };
    check(!fs.existsSync(installDir), `${installDir} is already there, so nothing was tried. This check needs a machine without a Relayer.`);

    const tarball = path.join(work, run(`npm pack --silent --pack-destination "${work}" "${path.join(__dirname, '..')}"`).split('\n').pop());
    run(`npm install --no-audit --no-fund --silent --prefix "${path.join(work, 'app')}" "${tarball}"`);
    const load = createRequire(path.join(work, 'app', 'node_modules', pkg.name, 'package.json'));
    const { Client } = load('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = load('@modelcontextprotocol/sdk/client/stdio.js');
    const { InMemoryTransport } = load('@modelcontextprotocol/sdk/inMemory.js');
    const { McpServer } = load('@modelcontextprotocol/sdk/server/mcp.js');
    const connect = async (transport) => {
        const client = new Client({ name: 'prove-install', version: '1.0.0' });
        await client.connect(transport, REQUEST_LIMIT);
        return client;
    };
    say(`**${os.type()} ${os.release()}, ${process.arch}, Node ${process.version}**\n`);

    const started = await connect(new StdioClientTransport({
        command: 'npx', args: ['--yes', `--package=${tarball}`, 'relayer-mcp'], env: process.env, cwd: work,
    }));
    try {
        const served = (await started.listTools()).tools.map(({ name }) => name).sort();
        const promised = manifest.tools.map(({ name }) => name).sort();
        check(served.join() === promised.join(), `The server has ${served.length} tools, not the ${promised.length} of manifest.json: ${served.join(', ')}`);
        say(`- Starts with npx, with ${served.length} tools.`);
        const prerequisites = textOf(await started.callTool({ name: 'check_prerequisites', arguments: {} }, undefined, REQUEST_LIMIT));
        checkAdvice(prerequisites);
        say(`- check_prerequisites on this machine as it is:\n\n\`\`\`\n${prerequisites}\n\`\`\`\n`);
        if (realDocker) {
            await installForReal(started, { installDir, say });
            return;
        }
    } finally {
        await started.close();
    }

    for (const state of Object.keys(DOCKER_STATES)) {
        const ups = [];
        const server = new McpServer({ name: 'relayer-mcp', version: pkg.version });
        load('./src/tools/installRelayer.js')(server, { execFile: withDocker(state, platform, ups) });
        const [ours, theirs] = InMemoryTransport.createLinkedPair();
        await server.connect(theirs);
        const client = await connect(ours);
        const result = await client.callTool({ name: 'install_relayer', arguments: {} }, undefined, REQUEST_LIMIT);
        const answer = textOf(result);
        await client.close();
        checkAdvice(answer);

        if (state !== 'running') {
            check(result.isError === true, `Docker is ${state}, but install_relayer went on:\n${answer}`);
            check(!fs.existsSync(installDir), `Docker is ${state}, but install_relayer made ${installDir}`);
            say(`- Docker ${state}: ${JSON.parse(answer).error}`);
            continue;
        }
        check(!result.isError, `install_relayer failed:\n${answer}`);
        const files = fs.readdirSync(installDir).sort();
        check(files.join() === '.env,docker-compose.yml', `${installDir} holds ${files.join(', ')}`);
        check(ups.length === 1 && ups[0].includes(path.join(installDir, 'docker-compose.yml')), `docker compose was started with ${JSON.stringify(ups)}`);
        const mounts = fs.readFileSync(path.join(installDir, 'docker-compose.yml'), 'utf8').split('\n').filter((line) => /^\s*-\s.*\/.*:\//.test(line));
        check(mounts.length > 0, `No folder mounts were found in ${installDir}/docker-compose.yml`);
        check(!mounts.some((line) => /rslave|\/mnt:\/mnt/.test(line)), `Mounts Docker Desktop refuses:\n${mounts.join('\n')}`);
        say(`- Docker running: ${installDir} holds ${files.join(' and ')}, and the mounts are ones Docker Desktop takes.`);
    }
}

const DASHBOARD = 'http://127.0.0.1:8888/';
const LOOK_EVERY = 10_000;
const WAIT_MINUTES = 5;

/**
 * The whole install with the Docker of this machine. install_relayer is done when the
 * containers are started; this goes on until the dashboard answers and every container
 * runs. Docker's own words go in the report when it fails.
 */
async function installForReal(client, options) {
    const {
        installDir, say, fetch = globalThis.fetch, now = Date.now,
        sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
        runDocker = (args) => spawnSync('docker', args, { cwd: installDir, encoding: 'utf8' }),
    } = options;
    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
        result = await client.callTool({ name: 'install_relayer', arguments: {} }, undefined, REQUEST_LIMIT);
        if (!result.isError || !textOf(result).includes('longer than five minutes')) break;
    }
    const docker = (...args) => {
        const { stdout, stderr } = runDocker(args);
        return `\n\`\`\`\n${stdout}${stderr}\`\`\`\n`;
    };
    if (result.isError) {
        const said = fs.existsSync(installDir) ? docker('compose', 'up', '-d') : '';
        throw new Error(`install_relayer failed with a real Docker:\n${textOf(result)}\n${said}`);
    }

    const dashboardAnswers = () => fetch(DASHBOARD, { signal: AbortSignal.timeout(LOOK_EVERY) }).then(({ status }) => status < 500, () => false);
    // One line per container: its state, and how often it was started again. A container
    // that keeps stopping runs for a moment each time, so its count has to stand still too.
    const lookAtContainers = () => {
        const ids = runDocker(['ps', '--all', '--quiet']).stdout.split('\n').filter(Boolean);
        return runDocker(['inspect', '--format', '{{.State.Status}} {{.RestartCount}} {{.Name}}', ...ids]).stdout.trim();
    };
    const deadline = now() + WAIT_MINUTES * 60_000;
    let before;
    while (true) {
        const containers = lookAtContainers();
        const allRun = containers.split('\n').every((line) => line.startsWith('running '));
        const answers = await dashboardAnswers();
        if (allRun && answers && containers === before) break;
        if (now() >= deadline) {
            throw new Error(`After ${WAIT_MINUTES} minutes the dashboard ${answers ? 'answers' : 'does not answer'} at ${DASHBOARD}, and these are the containers:\n${docker('ps', '--all')}`);
        }
        before = containers;
        await sleep(LOOK_EVERY);
    }
    say(`- install_relayer with a real Docker, the dashboard answers and every container runs:\n${docker('ps', '--all')}`);
}

async function main(args, { env = process.env } = {}) {
    const realDocker = args.includes('--real-docker');
    const say = (line) => {
        console.log(line);
        if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
    };
    if (realDocker && env.GITHUB_ACTIONS !== 'true') {
        console.error('--real-docker starts a Relayer and leaves it running, so it runs only on a GitHub machine.');
        return 1;
    }
    const wasThere = fs.existsSync(defaultInstallDir());
    const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prove-install-')));
    try {
        await prove({ realDocker, work, say });
        return 0;
    } catch (err) {
        say(`\n**Failed:** ${err.message}`);
        return 1;
    } finally {
        if (!wasThere && !realDocker) fs.rmSync(defaultInstallDir(), { recursive: true, force: true });
        fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main, installForReal, LINUX_ONLY };
