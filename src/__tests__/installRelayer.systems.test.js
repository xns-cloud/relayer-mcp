'use strict';

const path = require('path');
const yaml = require('js-yaml');
const { systems, dockerDesktop } = require('./fixtures/contracts/machine-needs.json');
const { SYSTEMS, RELEASE_COMPOSE, RELEASE_ENV, COMPOSE_URL, ENV_URL, osError, install, checkPrerequisites } = require('./helpers/installStandIns');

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
        const sentence = `Relayer installation failed: The folder ${FOLDER} can't be written to, so nothing was started. Run install_relayer again with install_path set to a folder you can write to that ends in xns-relayer.`;

        test.each([
            ['mkdir gives EACCES', { mkdirError: osError('EACCES') }],
            ['mkdir gives EPERM', { mkdirError: osError('EPERM') }],
            ['mkdir gives EROFS', { mkdirError: osError('EROFS') }],
            ['mkdir gives ENOTDIR', { mkdirError: osError('ENOTDIR') }],
            ['the folder is there and the first write gives EACCES', { folderIsThere: true, writeErrors: { 'docker-compose.yml': osError('EACCES') } }],
            ['the folder is new and chmod gives EPERM', { chmodError: osError('EPERM') }],
        ])('%s → names the folder, starts nothing, leaves no file', async (_label, refused) => {
            const { answer, isError, disk, composeUp } = await install('linux', { args: { install_path: FOLDER }, ...refused });

            expect(isError).toBe(true);
            expect(answer.error).toBe(sentence);
            expect(composeUp).toBeUndefined();
            expect(disk.files).toEqual({});
        });
    });

    describe('a disk that fills up while the files are written', () => {
        const FOLDER = '/srv/relay';
        const noSpace = `Relayer installation failed: No space is left on the disk that holds ${FOLDER}, so nothing was started. `;
        const onLinux = `${noSpace}Free up space there (df -h shows what is left), then run install_relayer again.`;
        const elsewhere = `${noSpace}Free up space there, then run install_relayer again.`;

        test.each([
            ['linux', 'mkdir', { mkdirError: osError('ENOSPC') }, onLinux],
            ['linux', 'the compose file', { writeErrors: { 'docker-compose.yml': osError('ENOSPC') } }, onLinux],
            ['linux', 'the .env', { writeErrors: { '.env': osError('ENOSPC') } }, onLinux],
            ['linux', 'the .env, past this user\'s quota', { writeErrors: { '.env': osError('EDQUOT') } }, onLinux],
            ['darwin', 'the .env', { writeErrors: { '.env': osError('ENOSPC') } }, elsewhere],
            ['win32', 'the .env', { writeErrors: { '.env': osError('ENOSPC') } }, elsewhere],
        ])('%s, no room for %s → says the disk is full, starts nothing, leaves no file in a new folder', async (system, _label, full, sentence) => {
            const { answer, isError, disk, composeUp } = await install(system, { args: { install_path: FOLDER }, ...full });

            expect(isError).toBe(true);
            expect(answer.error).toBe(sentence);
            expect(composeUp).toBeUndefined();
            expect(disk.files).toEqual({});
        });

        test('nothing is removed from a folder that was there', async () => {
            const { disk } = await install('linux', { args: { install_path: FOLDER }, folderIsThere: true, writeErrors: { '.env': osError('ENOSPC') } });

            expect(Object.keys(disk.files)).toEqual([`${FOLDER}/docker-compose.yml`]);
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
        // What Docker Desktop's docker command says in a WSL system it is not connected to.
        const notInThisWsl = "The command 'docker' could not be found in this WSL 2 distro.\nWe recommend to activate the WSL integration in Docker Desktop settings.\n";
        const tooNew = 'Error response from daemon: client version 1.54 is too new. Maximum supported API version is 1.43';
        const failedSentence = `Docker gives an error. When docker info works in a terminal, try again. Docker says: ${tooNew}`;
        // docker info with a format exits 0 when the error came from the daemon: it
        // prints the format with nothing in it, and the error on stderr.
        const answersWith = (stderr) => ({ stdout: '\t\t\n', stderr });

        const desktop = {
            missing: "Docker isn't installed. Install Docker Desktop from https://docs.docker.com/desktop/, open it, then try again.",
            stopped: "Docker isn't running. Open Docker Desktop, wait until it says it is running, then try again.",
            notAnswering: "Docker isn't answering yet. Wait until Docker Desktop says it is running, or resume it if it is paused, then try again.",
            windowsContainers: 'Docker is set to Windows containers. Switch Docker Desktop to Linux containers, then try again.',
            failed: failedSentence,
        };
        const onDockerDesktop = 'With Docker Desktop, open it instead, and in WSL turn on its WSL integration.';
        const linuxCheck = {
            missing: 'Run the one-command install, which installs Docker, the compose plugin and the Relayer: curl -fsSL https://releases.xns.tech/relayer/install.sh | sh (Ubuntu 24.04 or Debian 12). To install on a different persistent machine, run this MCP on that machine (a Docker host with Node.js 24) rather than pointing at it remotely.',
            stopped: `Start the Docker daemon: sudo systemctl start docker. ${onDockerDesktop}`,
            notAnswering: `Docker isn't answering. See why with sudo systemctl status docker, then try again. ${onDockerDesktop}`,
            windowsContainers: desktop.windowsContainers,
            failed: failedSentence,
        };
        const linuxInstall = {
            ...linuxCheck,
            missing: 'Docker is not installed on this machine. Run the one-command install, which installs Docker, the compose plugin and the Relayer: curl -fsSL https://releases.xns.tech/relayer/install.sh | sh (Ubuntu 24.04 or Debian 12).',
            stopped: `Docker is not running on this machine. Start it with sudo systemctl start docker, then run install_relayer again. ${onDockerDesktop}`,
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
            ['failing with an error of its own', 'failed', answersWith(`WARNING: Error loading config file\n${tooNew}\n`)],
        ].map((row) => [system, ...row]);

        test.each([...states('darwin'), ...states('win32'), ...states('linux'), ['linux', 'not connected to this WSL system', 'notAnswering', { error: failed, stdout: notInThisWsl }]])('%s, Docker is %s → says what to do and touches nothing', async (system, _label, state, info) => {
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

        test.each(states('darwin'))('%s, Docker is %s → only a check that Docker was asked for has an answer', async (system, _label, state, info) => {
            const { check, failed: failedChecks } = await checkPrerequisites(system, { docker: { info, ps: info, port: info }, portFree: async () => false });
            const skipped = (what) => ({ passed: true, skipped: true, detail: `${what} check skipped — Docker could not be asked (see docker).` });
            const nothingRuns = ['missing', 'stopped'].includes(state);

            expect(check('existing_install')).toMatchObject(skipped('Existing-install'));
            expect(failedChecks).toEqual(nothingRuns ? ['docker', 'port_8888', 'port_9000', 'port_9443'] : ['docker']);
            for (const port of [8888, 9000, 9443]) {
                expect(check(`port_${port}`)).toMatchObject(nothingRuns ? { detail: `Port ${port} is already in use` } : skipped(`Port ${port}`));
            }
        });
    });

    describe('Docker can\'t start the containers', () => {
        beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
        afterEach(() => console.error.mockRestore());

        const answerTo = async (system, stderr) => (await install(system, { docker: { 'compose up': { error: { code: 1, killed: false }, stderr } } })).answer.error;
        const portNotAvailable = (port, words) => `Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:${port} -> 0.0.0.0:0: listen tcp 0.0.0.0:${port}: bind: ${words}`;
        const again = 'then remove the leftover container with docker rm -f xns-relayer and run install_relayer again.';
        const inUse = 'is already in use on this machine';
        const refused = "can't be opened on this machine: another program uses it, or the system has reserved it";
        const reservedPorts = ' netsh interface ipv4 show excludedportrange protocol=tcp lists the ports Windows keeps.';
        const windowsInUse = 'Only one usage of each socket address (protocol/network address/port) is normally permitted.';
        const windowsReserved = 'An attempt was made to access a socket in a way forbidden by its access permissions.';

        test.each([
            ['win32', 'in use', 9000, windowsInUse, `Port 9000 ${inUse}. Free it or pass a different s3_port, ${again}`],
            ['win32', 'reserved', 8888, windowsReserved, `Port 8888 ${refused}. Free it or pass a different ui_port, ${again}${reservedPorts}`],
            ['win32', 'reserved', 9443, windowsReserved, `Port 9443 (the S3 HTTPS port) ${refused}. Free it, ui_port and s3_port do not move it, ${again}${reservedPorts}`],
            ['win32', 'refused in the words of another language', 9000, 'Der Zugriff auf einen Socket war unzulässig.', `Port 9000 ${refused}. Free it or pass a different s3_port, ${again}${reservedPorts}`],
            ['darwin', 'in use', 9000, 'address already in use', `Port 9000 ${inUse}. Free it or pass a different s3_port, ${again}`],
            ['darwin', 'refused', 9000, 'permission denied', `Port 9000 ${refused}. Free it or pass a different s3_port, ${again}`],
        ])('%s, a port is %s (%i) → names it and the way out', async (system, _label, port, words, sentence) => {
            expect(await answerTo(system, portNotAvailable(port, words))).toBe(`Relayer installation failed: ${sentence}`);
        });

        test('a container of that name is there → names it, and the folder it may come from', async () => {
            const conflict = 'Error response from daemon: Conflict. The container name "/prometheus" is already in use by container "4c1e0f6b2a". You have to remove (or rename) that container to be able to reuse that name.';

            expect(await answerTo('linux', conflict)).toBe('Relayer installation failed: A container named prometheus is already on this machine, and the Relayer needs that name. First take out what this try left: docker compose -f "/opt/xns-relayer/docker-compose.yml" down. Then, if prometheus is from a Relayer you installed in another folder, run install_relayer again with that folder as install_path. If not, rename it (docker rename prometheus prometheus-old) and run install_relayer again.');
        });

        test('another network has the Relayer\'s addresses → names them, and the folder of an earlier Relayer', async () => {
            const { subnet } = yaml.load(RELEASE_COMPOSE).networks.default.ipam.config[0];
            const overlap = 'failed to create network xns-relayer_default: Error response from daemon: invalid pool request: Pool overlaps with other one on this address space';

            expect(await answerTo('linux', overlap)).toBe(`Relayer installation failed: Docker already has a network on the addresses of the Relayer's own network (${subnet}). If you installed a Relayer before in another folder, run install_relayer again with that folder as install_path. If not, find that network with docker network ls and docker network inspect, remove it, then run install_relayer again.`);
        });

        test.each([
            ['linux', 'failed to bind host port 10.9.9.9:8888/tcp: cannot assign requested address'],
            ['darwin', "ports are not available: exposing port TCP 10.9.9.9:8888 -> 127.0.0.1:0: listen tcp 10.9.9.9:8888: bind: can't assign requested address"],
            ['win32', 'ports are not available: exposing port TCP 10.9.9.9:8888 -> 127.0.0.1:0: listen tcp 10.9.9.9:8888: bind: The requested address is not valid in its context.'],
        ])('%s, a bind_address this machine does not have → names it, not the port', async (system, words) => {
            const { answer } = await install(system, {
                args: { bind_address: '10.9.9.9' },
                docker: { 'compose up': { error: { code: 1, killed: false }, stderr: `Error response from daemon: ${words}` } },
            });

            expect(answer.error).toBe('Relayer installation failed: bind_address 10.9.9.9 is not an address of this machine. Remove the leftover container with docker rm -f xns-relayer, then run install_relayer again with an address this machine has, or with bind_address 0.0.0.0, which opens the ports on all of them.');
        });
    });

    test('a failed download that ends in the same words is not blamed on the address of the ports', async () => {
        const pull = 'Error response from daemon: Get "https://registry-1.docker.io/v2/": dial tcp [2600:1f18::870c]:443: connect: cannot assign requested address';
        const { answer } = await install('linux', { args: { bind_address: '127.0.0.1' }, docker: { 'compose up': { error: { code: 1, killed: false }, stderr: pull } } });

        expect(answer.error).not.toContain('is not an address of this machine');
    });

    describe('an install into a folder with an earlier Relayer\'s files', () => {
        const FOLDER = '/home/ana/relay';
        const ENV = `${FOLDER}/.env`;
        const COMPOSE = `${FOLDER}/docker-compose.yml`;
        const PORTS = 'UI_PORT=8888\nS3_PORT=9000\nBIND_ADDRESS=\n';
        const OWN = `${RELEASE_ENV}ALERT_WEBHOOK_URL=https://hooks.example.com/a\n${PORTS}`;
        const again = (onDisk, args = {}, machine = {}) => install('linux', { args: { install_path: FOLDER, ...args }, folderIsThere: true, onDisk, operatingSystem: 'Ubuntu 24.04.3 LTS', ...machine });

        test('the owner\'s settings → saved for this user only, and the answer says where', async () => {
            const { answer, disk } = await again({ [ENV]: OWN, [COMPOSE]: RELEASE_COMPOSE });

            expect(answer.success).toBe(true);
            expect(disk.files).toEqual({ [ENV]: RELEASE_ENV + PORTS, [`${ENV}.bak`]: OWN, [COMPOSE]: RELEASE_COMPOSE });
            expect(disk.writeFile.mock.calls[0]).toEqual([`${ENV}.bak`, OWN, { mode: 0o600, flag: 'wx' }]);
            expect(answer.message).toContain(`What was in the folder is saved as ${ENV}.bak. The new files have none of the owner's own settings: put any back from there, then run docker compose -f "${COMPOSE}" up -d.`);
        });

        test('a compose file of the owner\'s own → saved too', async () => {
            const { answer, disk } = await again({ [ENV]: OWN, [COMPOSE]: 'services: {}\n' });

            expect(disk.files[`${COMPOSE}.bak`]).toBe('services: {}\n');
            expect(answer.message).toContain(`saved as ${ENV}.bak and ${COMPOSE}.bak.`);
        });

        test('compose_url → the compose file that was there is saved, the .env stays', async () => {
            const url = 'http://127.0.0.1/c.yml';
            const { answer, disk } = await again({ [ENV]: OWN, [COMPOSE]: 'services: {}\n' }, { compose_url: url }, { downloads: { [url]: RELEASE_COMPOSE } });

            expect(answer.success).toBe(true);
            expect(disk.files).toEqual({ [ENV]: OWN, [COMPOSE]: RELEASE_COMPOSE, [`${COMPOSE}.bak`]: 'services: {}\n' });
        });

        test('the same files → nothing to save', async () => {
            const { answer, disk } = await again({ [ENV]: RELEASE_ENV + PORTS, [COMPOSE]: RELEASE_COMPOSE });

            expect(Object.keys(disk.files).sort()).toEqual([ENV, COMPOSE]);
            expect(answer.message).not.toContain('saved');
        });

        test('only a port differs → saved, so the owner can see which one it was', async () => {
            const { disk } = await again({ [ENV]: `${RELEASE_ENV}UI_PORT=8899\nS3_PORT=9000\nBIND_ADDRESS=\n` });

            expect(disk.files[`${ENV}.bak`]).toContain('UI_PORT=8899');
        });

        test('an earlier .env.bak → kept, the next name is used', async () => {
            const { disk } = await again({ [ENV]: OWN, [`${ENV}.bak`]: 'first', [`${ENV}.bak2`]: 'second' });

            expect(disk.files).toMatchObject({ [`${ENV}.bak`]: 'first', [`${ENV}.bak2`]: 'second', [`${ENV}.bak3`]: OWN });
        });

        test('Docker fails after the files are replaced → the error says where they are saved', async () => {
            const { answer } = await again({ [ENV]: OWN }, {}, { docker: { 'compose up': { error: { code: 1, killed: false }, stderr: 'no space left on device' } } });

            expect(answer.error).toContain(`saved as ${ENV}.bak. The new files have none of the owner's own settings: put any back from there, once the install works.`);
        });

        test.each([
            ['the .env can\'t be read', { [ENV]: osError('EACCES') }, {}, `${ENV} is there but can't be read, so it can't be saved before it is replaced. Nothing was changed. Let this user read it, then run install_relayer again.`],
            ['the copy can\'t be written', { [ENV]: OWN }, { writeErrors: { '.env.bak': osError('EACCES') } }, `The folder ${FOLDER} can't be written to, so nothing was started.`],
        ])('%s → nothing is replaced or started', async (_label, onDisk, machine, sentence) => {
            const { answer, disk, composeUp } = await again(onDisk, {}, machine);

            expect(answer.error).toContain(sentence);
            expect(disk.files).toEqual(onDisk);
            expect(composeUp).toBeUndefined();
        });

        test.each([
            ['as this tool writes it', 'BIND_ADDRESS=127.0.0.1:', '127.0.0.1'],
            ['the last one counts', 'BIND_ADDRESS=\nBIND_ADDRESS=[::1]:', '[::1]'],
            ['in quotes, with a comment', 'BIND_ADDRESS="127.0.0.1:" # this machine only', '127.0.0.1'],
        ])('a Relayer open on one address stays so: %s', async (_label, line, address) => {
            const { answer, disk, composeUp } = await again({ [ENV]: `${RELEASE_ENV}${line}\n` });

            expect(composeUp[2].env.BIND_ADDRESS).toBe(`${address}:`);
            expect(disk.files[ENV]).toContain(`BIND_ADDRESS=${address}:\n`);
            expect(answer.binding).toMatchObject({ bind_address: address, bind_address_from: expect.stringContaining('pass bind_address 0.0.0.0') });
        });

        test.each([
            ['the caller\'s own address', { bind_address: '0.0.0.0' }, 'BIND_ADDRESS=127.0.0.1:', '0.0.0.0:'],
            ['no address in the .env', {}, 'BIND_ADDRESS=', ''],
            ['a name, which is no address', {}, 'BIND_ADDRESS=localhost:', ''],
        ])('%s → not the one that was there', async (_label, args, line, prefix) => {
            const { answer, composeUp } = await again({ [ENV]: `${RELEASE_ENV}${line}\n` }, args);

            expect(composeUp[2].env.BIND_ADDRESS).toBe(prefix);
            expect(answer.binding).not.toHaveProperty('bind_address_from');
        });
    });

    // Its network stays when its container is removed, so an install in any other folder fails.
    describe('a Relayer is there already → the steps to replace it name its folder', () => {
        const stoppedIn = (folder) => ({ docker: { ps: { stdout: `xns-relayer\tExited (0) 2 hours ago\treleases.xns.tech/xns-relayer:latest\t${folder}\n` } } });
        const inItsFolder = (folder) => `with install_path ${folder}, the folder it is in now`;
        const stepsOf = async (system, folder, args = {}) => [
            (await install(system, { ...stoppedIn(folder), args })).answer.remediation,
            (await checkPrerequisites(system, stoppedIn(folder))).check('existing_install').remediation,
        ];

        test.each([
            ['linux', '/home/ana/relay'],
            ['darwin', '/Users/ana/relay'],
            ['win32', 'D:\\relay'],
        ])('%s, in %s', async (system, folder) => {
            const [fromInstall, fromCheck] = await stepsOf(system, folder);

            expect(fromInstall).toContain(`3) run install_relayer again ${inItsFolder(folder)}. To keep`);
            expect(fromCheck).toContain(`then run install_relayer ${inItsFolder(folder)}. To keep`);
        });

        test.each([
            ['linux', 'the default folder', '/opt/xns-relayer'],
            ['win32', 'the default folder', 'C:\\Users\\ana\\xns-relayer'],
            ['win32', 'a folder in WSL', '/home/ana/relay'],
            ['linux', 'no folder, not made by Compose', ''],
        ])('%s, in %s → no install_path in the steps', async (system, _label, folder) => {
            for (const steps of await stepsOf(system, folder)) {
                expect(steps).toContain('docker rm xns-relayer');
                expect(steps).not.toContain('install_path');
            }
        });

        test('the caller names another folder → the steps still name the Relayer\'s own', async () => {
            const [fromInstall] = await stepsOf('linux', '/home/ana/relay', { install_path: '/srv/xns-relayer' });

            expect(fromInstall).toContain(`3) run install_relayer again ${inItsFolder('/home/ana/relay')}. To keep`);
        });

        test('the caller names the Relayer\'s own folder → no install_path to add', async () => {
            const [fromInstall] = await stepsOf('linux', '/home/ana/relay', { install_path: '~/relay' });

            expect(fromInstall).toContain('3) run install_relayer again. To keep');
        });

        test.each([
            ['linux', '/opt/xns-relayer'],
            ['darwin', '/Shared/relay'],
        ])('%s, this user can\'t write to %s → the command that changes that comes first', async (system, folder) => {
            const canWrite = (dir) => (dir.startsWith(SYSTEMS[system].homedir) ? undefined : false);
            const { answer } = await install(system, { ...stoppedIn(folder), canWrite });
            const { check } = await checkPrerequisites(system, { ...stoppedIn(folder), canWrite });
            const first = `make its folder yours, which this user can't write to (sudo chown "$USER" "${folder}" "${folder}/docker-compose.yml" "${folder}/.env"), then run install_relayer`;

            expect(answer.remediation).toContain(`3) ${first} again ${inItsFolder(folder)}. To keep`);
            expect(check('existing_install').remediation).toContain(`then ${first} ${inItsFolder(folder)}. To keep`);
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
