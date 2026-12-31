'use strict';

const fs = require('fs');
const net = require('net');
const { EventEmitter } = require('events');
const { canWriteTo, defaultInstallDir } = require('../lib/hostSystem');
const { checkNodeVersion } = require('../lib/nodeVersion');
const { LINUX_ONLY } = require('../../ci/proveInstall');
const { systems } = require('./fixtures/contracts/machine-needs.json');
const { SYSTEMS, GB, osError, install, checkPrerequisites } = require('./helpers/installStandIns');

/** canWrite over a fake file system: { '/opt': 'writable' | 'read-only' }, any other folder is not there. */
function foldersThatAre(folders) {
    const access = (dir, mode) => {
        if (!folders[dir]) throw Object.assign(new Error('no such file or directory'), { code: 'ENOENT' });
        if (folders[dir] === 'read-only' && (mode & fs.constants.W_OK)) {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        }
    };
    return (dir) => canWriteTo(dir, access);
}

describe('default install folder', () => {
    test('a Mac: in the home folder', () => {
        expect(defaultInstallDir({ platform: 'darwin', homedir: '/Users/ana' }))
            .toBe(systems.macOS.defaultFolder.replace('~', '/Users/ana'));
    });

    test('Windows: in the home folder, with backslashes', () => {
        expect(defaultInstallDir({ platform: 'win32', homedir: 'C:\\Users\\ana' }))
            .toBe(systems.Windows.defaultFolder.replace('%USERPROFILE%', 'C:\\Users\\ana'));
    });

    describe('Linux', () => {
        const [inOpt, inHome] = systems.Linux.defaultFolder.replace('~', '/home/ana').split(' where the user can write there, else ');

        test.each([
            ['/opt is writable', { '/opt': 'writable' }, inOpt],
            ['the folder is there and writable, /opt is not', { '/opt': 'read-only', '/opt/xns-relayer': 'writable' }, inOpt],
            ['/opt is there but not writable', { '/opt': 'read-only' }, inHome],
            ['the folder is there but belongs to root', { '/opt': 'writable', '/opt/xns-relayer': 'read-only' }, inHome],
        ])('%s', (_label, folders, expected) => {
            expect(defaultInstallDir({ platform: 'linux', homedir: '/home/ana', canWrite: foldersThatAre(folders) })).toBe(expected);
        });
    });
});

describe('what a person is told to do', () => {
    let errSpy;
    beforeEach(() => { errSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => errSpy.mockRestore());

    const failed = { code: 1, killed: false };
    const fails = (stderr) => ({ error: failed, stderr });
    const noDocker = { error: { code: 'ENOENT' } };
    const denied = {
        darwin: 'permission denied while trying to connect to the Docker daemon socket at unix:///Users/ana/.docker/run/docker.sock',
        win32: 'error during connect: open //./pipe/dockerDesktopLinuxEngine: Access is denied.',
        linux: 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock',
    };
    const daemonDown = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';
    const portTaken = (port) => `Bind for 0.0.0.0:${port} failed: port is already allocated`;
    const FIVE_MINUTES = 'Relayer installation failed: The download is taking longer than five minutes. Try again: what has arrived is kept. If install_relayer then finds an xns-relayer container, remove the leftover container with docker rm xns-relayer and run install_relayer again.';
    const killedAtLimit = { 'compose up': { error: { code: null, killed: true, signal: 'SIGTERM' } } };
    const oldContainer = { ps: { stdout: 'xns-relayer\tExited (0) 2 weeks ago\treleases.xns.tech/xns-relayer:release-latest\n' } };

    describe.each(['darwin', 'win32'])('on %s', (system) => {
        const expectNoLinuxAdvice = (text) => expect(LINUX_ONLY.filter((word) => text.includes(word))).toEqual([]);
        const words = (answer) => JSON.stringify(answer);

        test.each([
            ['Docker is missing', { docker: { info: noDocker, 'compose version': noDocker, ps: noDocker } }, ['docker']],
            ['Docker is stopped', { docker: { info: fails(daemonDown), ps: fails(daemonDown) } }, ['docker']],
            ['Docker does not answer', { docker: { info: { stdout: '\t\t\n', stderr: 'Docker Desktop is manually paused' } } }, ['docker']],
            ['Docker refuses this user', { docker: { info: fails(denied[system]), ps: fails(denied[system]) } }, ['docker_group']],
            ['compose is missing', { docker: { 'compose version': fails("docker: 'compose' is not a docker command.") } }, ['docker_compose']],
            ['the disk is nearly full', { freeBytes: 3 * GB }, ['disk']],
        ])('check_prerequisites, %s → the fix for this system, with Docker Desktop in it', async (_label, machine, expected) => {
            const { answer, failed: names, check } = await checkPrerequisites(system, machine);

            expect(names).toEqual(expected);
            expect(check(expected[0]).remediation).toContain('Docker Desktop');
            expectNoLinuxAdvice(words(answer));
        });

        test.each([
            ['the ports are busy', { portFree: async () => false }, ['port_8888', 'port_9000', 'port_9443']],
            ['the ports can\'t be tried', { portFree: async () => { throw osError('EPERM'); } }, ['port_8888', 'port_9000', 'port_9443']],
            ['Docker is on another machine', { docker: { context: { stdout: 'ssh://ana@box.lan\n' } } }, ['install_file_location']],
            ['a stopped xns-relayer is there', { docker: oldContainer }, []],
        ])('check_prerequisites, %s → no Linux command', async (_label, machine, expected) => {
            const { answer, failed: names } = await checkPrerequisites(system, machine);

            expect(names).toEqual(expected);
            expectNoLinuxAdvice(words(answer));
        });

        test('the disk figure is the home drive\'s', async () => {
            const { check } = await checkPrerequisites(system, { freeBytes: 3 * GB });
            const { homedir } = SYSTEMS[system];

            expect(check('disk').filesystems.filter((f) => !f.skipped)).toEqual([
                { which: 'install dir', path: homedir, free_bytes: 3 * GB, passed: false },
            ]);
            expect(check('disk').detail).toContain(`3.00 GB free on the install dir (${homedir})`);
        });

        test('the disk answer names the drive that was measured, and where Docker Desktop may keep its images instead', async () => {
            const { homedir } = SYSTEMS[system];
            const imagesMayBeElsewhere = 'Docker Desktop keeps its images there, unless they were moved in its settings.';
            const roomy = await checkPrerequisites(system, {});
            const short = await checkPrerequisites(system, { freeBytes: 3 * GB });

            expect(roomy.check('disk').detail).toBe(`At least 10 GB is free on the home drive (${homedir}). ${imagesMayBeElsewhere}`);
            expect(short.check('disk').remediation).toBe(`Free up space until at least 10 GB is free on the home drive (${homedir}), then re-run check_prerequisites. ${imagesMayBeElsewhere}`);
        });

        test('a home drive that can\'t be read is not said to have room', async () => {
            const { check, failed: names } = await checkPrerequisites(system, { unreadable: [SYSTEMS[system].homedir] });

            expect(names).toEqual([]);
            expect(check('disk')).toMatchObject({ skipped: true, detail: 'Disk check skipped — free space could not be read' });
        });

        test.each([
            ['Docker is missing', { docker: { info: noDocker } }],
            ['Docker is stopped', { docker: { info: fails(daemonDown) } }],
            ['Docker does not answer', { docker: { info: fails('Docker Desktop is unable to start') } }],
            ['Docker refuses this user', { docker: { info: fails(denied[system]) } }],
            ['Docker stops during the start', { docker: { 'compose up': fails(daemonDown) } }],
            ['Docker refuses this user during the start', { docker: { 'compose up': fails(denied[system]) } }],
            ['the disk fills up', { docker: { 'compose up': fails('write /var/lib/docker/x: no space left on device') } }],
        ])('install_relayer, %s → the fix for this system, with Docker Desktop in it', async (_label, machine) => {
            const { answer, isError } = await install(system, machine);

            expect(isError).toBe(true);
            expect(answer.error).toContain('Docker Desktop');
            expectNoLinuxAdvice(words(answer));
        });

        test.each([
            ['port 8888 is busy', { docker: { 'compose up': fails(portTaken(8888)) } }],
            ['port 9443 is busy', { docker: { 'compose up': fails(portTaken(9443)) } }],
            ['the images can\'t be pulled', { docker: { 'compose up': fails('pull access denied') } }],
            ['a container is there', { docker: oldContainer }],
            ['Docker is on another machine', { docker: { context: { stdout: 'ssh://ana@box.lan\n' } } }],
            ['the folder can\'t be written to', { mkdirError: osError('EPERM') }],
            ['the compose_url host is refused', { args: { compose_url: 'https://example.org/compose.yml' } }],
            ['the compose_url file is no compose file', { args: { compose_url: 'file:///srv/notes.txt' } }],
        ])('install_relayer, %s → no Linux command', async (_label, machine) => {
            const { answer, isError } = await install(system, machine);

            expect(isError).toBe(true);
            expect(answer.error).not.toContain('See server log');
            expectNoLinuxAdvice(words(answer));
        });

        test('Node 22 → Node.js from its own site', () => {
            const { message } = checkNodeVersion('22.20.0', { platform: system });

            expect(message).toContain('Node.js 24 or newer');
            expect(message).toContain('https://nodejs.org/');
            expectNoLinuxAdvice(message);
        });
    });

    test.each(['darwin', 'win32', 'linux'])('%s, compose up stopped at its five minutes → says to try again', async (system) => {
        const { answer, composeUp } = await install(system, { docker: killedAtLimit });

        expect(composeUp[2].timeout).toBe(300000);
        expect(answer.error).toBe(FIVE_MINUTES);
    });

    describe('the ports the system refuses', () => {
        let bind;
        afterEach(() => bind.mockRestore());

        /** Every attempt to listen on a port ends in this error. */
        const listeningGives = (code) => {
            bind = jest.spyOn(net, 'createServer').mockImplementation(() => {
                const server = new EventEmitter();
                server.listen = () => process.nextTick(() => server.emit('error', osError(code)));
                return server;
            });
        };

        test.each(['darwin', 'win32', 'linux'])('%s, listening gives EADDRINUSE → in use', async (system) => {
            listeningGives('EADDRINUSE');
            const { check } = await checkPrerequisites(system, { portFree: null });

            expect(check('port_9000').detail).toBe('Port 9000 is already in use');
        });

        const allowTheApp = 'Ensure this app is allowed to open ports on this machine, then re-run check_prerequisites.';

        test.each([
            ['darwin', allowTheApp],
            ['win32', `${allowTheApp} Windows may have reserved the port: netsh interface ipv4 show excludedportrange protocol=tcp lists the ports Windows keeps.`],
            ['linux', 'Ensure you have permission to bind ports. On Linux, non-root users may need to use ports above 1024.'],
        ])('%s, listening gives EACCES → could not be checked', async (system, remediation) => {
            listeningGives('EACCES');
            const { check } = await checkPrerequisites(system, { portFree: null });

            expect(check('port_9000')).toMatchObject({ passed: false, detail: 'Could not check port 9000 (EACCES)', remediation });
        });
    });

    describe('Linux keeps its words', () => {
        const engine = { operatingSystem: 'Ubuntu 24.04.3 LTS' };
        const onDockerDesktop = 'With Docker Desktop, open it instead, and in WSL turn on its WSL integration.';
        const remediation = (name) => (run) => run.check(name).remediation;

        test.each([
            ['Docker missing', { docker: { info: noDocker } }, remediation('docker'), 'Run the one-command install, which installs Docker, the compose plugin and the Relayer: curl -fsSL https://releases.xns.tech/relayer/install.sh | sh (Ubuntu 24.04 or Debian 12). To install on a different persistent machine, run this MCP on that machine (a Docker host with Node.js 24) rather than pointing at it remotely.'],
            ['Docker stopped', { docker: { info: fails(daemonDown) } }, remediation('docker'), `Start the Docker daemon: sudo systemctl start docker. ${onDockerDesktop}`],
            ['not in the docker group', { docker: { info: fails(denied.linux) } }, remediation('docker_group'), 'Add yourself to the docker group: sudo usermod -aG docker ana — then log out and back in and re-run check_prerequisites.'],
            ['in the group since this session', { docker: { info: fails(denied.linux) }, groupFile: 'docker:x:999:ana\n' }, remediation('docker_group'), 'Your session predates the group change: log out and back in (or reboot), then re-run check_prerequisites. Nothing needs reinstalling.'],
            ['no compose', { docker: { 'compose version': fails('unknown command') } }, remediation('docker_compose'), "Install it from Docker's apt repository: sudo apt-get install docker-compose-plugin"],
            ['a full disk', { ...engine, freeBytes: 3 * GB }, remediation('disk'), 'Free up space until at least 10 GB is free on /var/lib/docker (Docker root) and /opt (install dir), then re-run check_prerequisites. Check with: df -h /var/lib/docker /opt'],
            ['room on both', engine, (run) => run.check('disk').detail, 'At least 10 GB is free on the Docker root and the install dir'],
            ['room, and a Docker root that can\'t be read', { ...engine, unreadable: ['/var/lib/docker'] }, (run) => run.check('disk').detail, 'At least 10 GB is free on the install dir'],
            ['room, and an install dir that can\'t be read', { ...engine, unreadable: ['/opt/xns-relayer'] }, (run) => run.check('disk').detail, 'At least 10 GB is free on the Docker root'],
            ['neither can be read', { ...engine, unreadable: ['/var/lib/docker', '/opt/xns-relayer'] }, (run) => run.check('disk').detail, 'Disk check skipped — free space could not be read'],
            ['Docker Desktop, whose Docker root is not on this disk', {}, (run) => run.check('disk').detail, 'At least 10 GB is free on the install dir'],
            ['ports that can\'t be tried', { portFree: async () => { throw osError('EPERM'); } }, remediation('port_8888'), 'Ensure you have permission to bind ports. On Linux, non-root users may need to use ports above 1024.'],
            ['Docker on another machine', { docker: { context: { stdout: 'ssh://ana@box.lan\n' } } }, (run) => run.check('port_8888').detail, 'Port 8888 check skipped — the Docker daemon runs on box.lan, so port availability must be checked there (e.g. ss -tlnp | grep 8888 on that host).'],
        ])('check_prerequisites, %s', async (_label, machine, read, expected) => {
            expect(read(await checkPrerequisites('linux', machine))).toBe(expected);
        });

        test.each([
            ['Docker refuses this user', { docker: { info: fails(denied.linux) } }, 'The Docker socket refused this user, so nothing was written and nothing was started. Add the user to the docker group (sudo usermod -aG docker $USER), then log out and back in (or reboot) and run install_relayer again.'],
            ['Docker stops during the start', { docker: { 'compose up': fails(daemonDown) } }, `Docker is not running on this machine. Start it with sudo systemctl start docker, then run install_relayer again. ${onDockerDesktop}`],
            ['the disk fills up', { docker: { 'compose up': fails('no space left on device') } }, 'Docker ran out of disk space while pulling the Relayer images. Free disk space on the filesystem holding the Docker root (docker info --format {{.DockerRootDir}} shows where it is), then run install_relayer again.'],
        ])('install_relayer, %s', async (_label, machine, expected) => {
            const { answer } = await install('linux', machine);

            expect(answer.error).toBe(`Relayer installation failed: ${expected}`);
        });

        test('the compose_url sentence shows a Linux path', async () => {
            const { answer } = await install('linux', { args: { compose_url: 'https://example.org/compose.yml' } });

            expect(answer.error).toContain('file:///home/you/docker-compose.yml');
        });
    });
});
