'use strict';

const path = require('path');
const yaml = require('js-yaml');
const { systems, dockerDesktop } = require('./fixtures/contracts/machine-needs.json');
const { SYSTEMS, RELEASE_COMPOSE, COMPOSE_URL, ENV_URL, osError, install, checkPrerequisites } = require('./helpers/installStandIns');

const folderIn = (platform) => (platform === 'win32' ? path.win32 : path.posix);

describe('install_relayer on each system', () => {
    let errSpy;
    beforeEach(() => { errSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => errSpy.mockRestore());

    describe('the install folder', () => {
        const defaultFolders = [
            ['win32', systems.Windows.defaultFolder.replace('%USERPROFILE%', SYSTEMS.win32.homedir)],
            ['darwin', systems.macOS.defaultFolder.replace('~', SYSTEMS.darwin.homedir)],
            ['linux', systems.Linux.defaultFolder.split(' ')[0]],
        ];
        const inHome = [
            ['win32', 'C:\\Users\\ana\\relay'],
            ['darwin', '/Users/ana/relay'],
            ['linux', '/home/ana/relay'],
        ];

        async function expectInstalledIn(folder, system, args) {
            const { answer, isError, disk, execFile, composeUp } = await install(system, { args });
            const file = (name) => folderIn(system).join(folder, name);

            expect(isError).toBe(false);
            expect(disk.mkdir.mock.calls).toEqual([[folder, { recursive: true }]]);
            expect(new Set(execFile.mock.calls.map(([cmd]) => cmd))).toEqual(new Set(['docker', 'curl']));
            expect(Object.keys(disk.files).sort()).toEqual([file('.env'), file('docker-compose.yml')]);
            expect(composeUp[1]).toEqual(['compose', '-f', file('docker-compose.yml'), 'up', '-d']);
            expect(composeUp[2].cwd).toBe(folder);
            expect(answer.install_path).toBe(folder);
            expect(answer.compose_path).toBe(file('docker-compose.yml'));
        }

        test.each(defaultFolders)('%s, no install_path → everything goes to %s', (system, folder) => expectInstalledIn(folder, system, {}));

        test.each(inHome)('%s, ~/relay → %s', (system, folder) => expectInstalledIn(folder, system, { install_path: '~/relay' }));
    });

    describe('a folder that can\'t be written to', () => {
        const FOLDER = '/srv/relay';
        const sentence = `Relayer installation failed: The folder ${FOLDER} can't be written to, so nothing was installed. Run install_relayer again with install_path set to a folder you can write to.`;

        test.each([
            ['mkdir gives EACCES', { mkdirError: osError('EACCES') }],
            ['mkdir gives EPERM', { mkdirError: osError('EPERM') }],
            ['mkdir gives EROFS', { mkdirError: osError('EROFS') }],
            ['mkdir gives ENOTDIR', { mkdirError: osError('ENOTDIR') }],
            ['the folder is there and the first write gives EACCES', { writeError: osError('EACCES') }],
        ])('%s → names the folder, starts nothing, leaves no file', async (_label, refused) => {
            const { answer, isError, disk, composeUp } = await install('linux', { args: { install_path: FOLDER }, ...refused });

            expect(isError).toBe(true);
            expect(answer.error).toBe(sentence);
            expect(composeUp).toBeUndefined();
            expect(disk.files).toEqual({});
        });
    });

    describe('Docker can\'t take the install', () => {
        const failed = { code: 1, killed: false };
        const daemonDown = {
            darwin: 'Cannot connect to the Docker daemon at unix:///Users/ana/.docker/run/docker.sock. Is the docker daemon running?',
            win32: 'failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; check if the path is correct and if the daemon is running: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.',
            linux: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
        };
        const starting = 'request returned 500 Internal Server Error for API route and version http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.51/info, check if the server supports the requested API version';
        const unable = 'Error response from daemon: Docker Desktop is unable to start';
        const paused = 'Error response from daemon: Docker Desktop is manually paused. Unpause it through the Whale menu or Dashboard.';
        // docker info with a format exits 0 when the error came from the daemon: it
        // prints the format with nothing in it, and the error on stderr.
        const answersWith = (stderr) => ({ stdout: '\t\t\n', stderr });

        const desktop = {
            missing: "Docker isn't installed. Install Docker Desktop from https://docs.docker.com/desktop/, open it, then try again.",
            stopped: "Docker isn't running. Open Docker Desktop, wait until it says it is running, then try again.",
            notAnswering: "Docker isn't answering yet. Wait until Docker Desktop says it is running, or resume it if it is paused, then try again.",
            windowsContainers: 'Docker is set to Windows containers. Switch Docker Desktop to Linux containers, then try again.',
        };
        const linuxCheck = {
            missing: 'Run the one-command install, which installs Docker, the compose plugin and the Relayer: curl -fsSL https://releases.xns.tech/relayer/install.sh | sh (Ubuntu 24.04 or Debian 12). To install on a different persistent machine, run this MCP on that machine (a Docker host with Node.js 24) rather than pointing at it remotely.',
            stopped: 'Start the Docker daemon: sudo systemctl start docker',
            notAnswering: "Docker isn't answering. See why with sudo systemctl status docker, then try again.",
            windowsContainers: desktop.windowsContainers,
        };
        const linuxInstall = {
            ...linuxCheck,
            missing: 'Docker is not installed on this machine. Run the one-command install, which installs Docker, the compose plugin and the Relayer: curl -fsSL https://releases.xns.tech/relayer/install.sh | sh (Ubuntu 24.04 or Debian 12).',
            stopped: 'Docker is not running on this machine. Start it with sudo systemctl start docker, then run install_relayer again.',
        };
        const sentences = {
            darwin: { check: desktop, install: desktop },
            win32: { check: desktop, install: desktop },
            linux: { check: linuxCheck, install: linuxInstall },
        };

        const states = (system) => [
            ['missing', 'missing', { error: { code: 'ENOENT' } }],
            ['stopped', 'stopped', { error: failed, stderr: daemonDown[system] }],
            ['starting', 'notAnswering', answersWith(starting)],
            ['starting, from a docker that fails on it', 'notAnswering', { error: failed, stderr: starting }],
            ['unable to start', 'notAnswering', answersWith(unable)],
            ['paused', 'notAnswering', answersWith(paused)],
            ['silent until the time limit', 'notAnswering', { error: { code: null, killed: true, signal: 'SIGTERM' } }],
            ['set to Windows containers', 'windowsContainers', { stdout: '28.5.1\twindows\tDocker Desktop\n' }],
        ].map((row) => [system, ...row]);

        test.each([...states('darwin'), ...states('win32'), ...states('linux')])('%s, Docker is %s → says what to do and touches nothing', async (system, _label, state, info) => {
            const { answer, isError, disk, downloads, composeUp, execFile } = await install(system, { docker: { info } });
            const { check, failed: failedChecks } = await checkPrerequisites(system, { docker: { info, ps: info } });

            expect(isError).toBe(true);
            expect(answer.error).toBe(`Relayer installation failed: ${sentences[system].install[state]}`);
            expect(check('docker')).toMatchObject({ passed: false, remediation: sentences[system].check[state] });
            expect(failedChecks).toEqual(['docker']);

            const [, , infoOptions] = execFile.mock.calls.find(([, args]) => args[0] === 'info');
            expect(infoOptions.timeout).toBe(30000);
            expect(disk.mkdtemp).not.toHaveBeenCalled();
            expect(disk.mkdir).not.toHaveBeenCalled();
            expect(disk.writeFile).not.toHaveBeenCalled();
            expect(downloads).toEqual([]);
            expect(composeUp).toBeUndefined();
        });
    });

    describe('the mounts of the release compose file', () => {
        const written = ({ disk, answer }) => disk.files[answer.compose_path];
        const mountsOf = (text) => Object.values(yaml.load(text).services).flatMap((service) => service.volumes || []);
        // The published lines, with the two mounts as Docker Desktop takes them.
        const forDockerDesktop = RELEASE_COMPOSE
            .replace('      - /mnt:/mnt:rslave\n', '')
            .replace('      - /:/host:ro,rslave ', '      - /:/host:ro ');

        test.each([
            ['a Mac', 'darwin', 'Docker Desktop'],
            ['Windows', 'win32', 'Docker Desktop'],
            ['Linux with Docker Desktop', 'linux', 'Docker Desktop'],
        ])('%s → no /mnt and no rslave, every other line as published', async (_label, system, operatingSystem) => {
            const run = await install(system, { operatingSystem });

            expect(run.downloads).toEqual([COMPOSE_URL, ENV_URL]);
            expect(written(run)).toBe(forDockerDesktop);
            const mounts = mountsOf(written(run));
            expect(mounts).toContain('/:/host:ro');
            for (const leftOut of dockerDesktop.leftOutOfThePackagesCopy) {
                const word = leftOut.includes('rslave') ? 'rslave' : '/mnt:/mnt';
                expect(mounts.filter((mount) => mount.includes(word))).toEqual([]);
            }
            expect(run.answer.docker_desktop_mounts).toBe(true);
        });

        test('Linux with Docker Engine → the file as published', async () => {
            const run = await install('linux', { operatingSystem: 'Ubuntu 24.04.3 LTS' });

            expect(written(run)).toBe(RELEASE_COMPOSE);
            expect(run.answer.docker_desktop_mounts).toBe(false);
        });

        test.each(['darwin', 'win32', 'linux'])('%s, a compose_url → that file as downloaded', async (system) => {
            const url = 'https://releases.xns.tech/custom/compose.yml';
            const body = Buffer.from(RELEASE_COMPOSE);
            const run = await install(system, { args: { compose_url: url }, downloads: { [url]: body } });

            expect(run.downloads).toEqual([url]);
            expect(body.equals(written(run))).toBe(true);
            expect(run.answer.docker_desktop_mounts).toBe(false);
        });
    });
});
