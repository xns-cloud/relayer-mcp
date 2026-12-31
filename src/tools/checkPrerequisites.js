'use strict';

const net = require('net');
const os = require('os');
const { createHttpClient } = require('../lib/httpClient');
const { createDockerUtil, redactEndpoint, dockerErrorLine, readDockerInfo } = require('../lib/dockerUtil');
const { hostSystem, pathsOf, defaultInstallDir, otherInstallDir, runsDockerDesktop, adviceFor } = require('../lib/hostSystem');
const { environmentProbe: defaultEnvironmentProbe } = require('../lib/environmentProbe');

// The container the install script and install_relayer start.
const RELAYER_CONTAINER = 'xns-relayer';

// The Compose project the install script and install_relayer start the stack
// under in their default folder (Compose takes the folder's name), and the two
// monitoring containers the release compose names outright (container_name). A
// container with one of these names that belongs to some other project makes
// `docker compose up` fail with a name conflict.
const RELAYER_PROJECT = 'xns-relayer';
const FIXED_CONTAINER_NAMES = ['prometheus', 'alertmanager'];

// Why a check is left out that needs to know the Relayer's own containers.
const NOT_ASKED = 'Docker could not be asked (see docker)';

// 10 GB in decimal bytes: fails at 10*10^9 - 1, passes at 10*10^9.
const MIN_FREE_BYTES = 10 * 10 ** 9;
const BYTES_PER_GB = 10 ** 9;

// Makes / shared in the mount namespace the Docker daemon runs in. The release
// compose mounts /mnt and / with rslave propagation, which needs a shared or
// slave root. The daemon runs in systemd's namespace, so a plain
// `mount --make-rshared /` in the user's shell is not enough.
// The PID is the daemon the check read, so the fix targets the same process.
const makeRootSharedCommand = (pid) => `sudo nsenter -t ${pid} -m mount --make-rshared /`;

/**
 * Tool 1: check_prerequisites
 * Reports docker, ports, disk, and connectivity in plain English.
 * AC-3: plain English report. AC-4: each failure names problem AND remediation hint.
 */

/**
 * Check if a TCP port is available by attempting to bind.
 * R7: net.createServer bind-probe (platform-agnostic), not lsof/netstat.
 *
 * @param {number} port
 * @returns {Promise<boolean>} true if available, false if in use. Rejects when the
 *   system refuses the bind for another reason, which says nothing about its use.
 */
function checkPort(port) {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', (err) => (err.code === 'EADDRINUSE' ? resolve(false) : reject(err)));
        srv.once('listening', () => {
            srv.close(() => resolve(true));
        });
        srv.listen(port, '0.0.0.0');
    });
}

/**
 * Free space as "9.99 GB", rounded DOWN so a figure just under the threshold
 * never prints as "10.00 GB".
 */
function formatGb(bytes) {
    return `${(Math.floor(bytes / (BYTES_PER_GB / 100)) / 100).toFixed(2)} GB`;
}

/**
 * statfs the nearest existing ancestor of `target` (the install dir usually
 * does not exist before the install). Only ENOENT walks up; any other error
 * propagates so the caller reports the leg as unreadable, never as passed.
 *
 * @returns {Promise<{path: string, freeBytes: number}>}
 */
async function freeBytesAt(statfs, paths, target) {
    let current = paths.resolve(target);
    for (;;) {
        try {
            const stats = await statfs(current);
            return { path: current, freeBytes: Number(stats.bavail) * Number(stats.bsize) };
        } catch (err) {
            const parent = paths.dirname(current);
            if (err?.code !== 'ENOENT' || parent === current) throw err;
            current = parent;
        }
    }
}

/**
 * True when /etc/group's docker line lists the user. An unreadable file reads
 * as "not listed", which names the add-group command (safe either way).
 */
async function isInDockerGroup(readFile, username) {
    try {
        const groupFile = await readFile('/etc/group', 'utf8');
        const line = String(groupFile).split('\n').find((l) => l.startsWith('docker:'));
        if (!line) return false;
        const members = (line.split(':')[3] || '').split(',').map((m) => m.trim());
        return members.includes(username);
    } catch (err) {
        console.error(`[check_prerequisites] could not read /etc/group: ${err.message}`);
        return false;
    }
}

/**
 * Propagation state of the "/" mount in a mountinfo file: 'shared', 'slave'
 * (a master: tag) or 'private'; null when no "/" entry is found. When "/" is
 * mounted over more than once, the top mount is the "/" entry that no other
 * "/" entry names as its parent; line order says nothing about stacking.
 */
function rootPropagation(mountinfo) {
    const roots = [];
    for (const line of String(mountinfo).split('\n')) {
        const fields = line.trim().split(' ');
        if (fields.length < 7 || fields[4] !== '/') continue;
        const separator = fields.indexOf('-');
        const optional = separator === -1 ? fields.slice(6) : fields.slice(6, separator);
        let state = 'private';
        if (optional.some((f) => f.startsWith('shared:'))) state = 'shared';
        else if (optional.some((f) => f.startsWith('master:'))) state = 'slave';
        roots.push({ id: fields[0], parent: fields[1], state });
    }
    if (roots.length === 0) return null;
    const parents = new Set(roots.map((r) => r.parent));
    const top = roots.filter((r) => !parents.has(r.id));
    // A cycle or several unrelated tops cannot be told apart; read it as unknown.
    return top.length === 1 ? top[0].state : null;
}

module.exports = function registerCheckPrerequisites(server, options = {}) {
    const docker = options.dockerUtil || createDockerUtil(options);
    const http = options.httpClient || createHttpClient(options);
    const _checkPort = options.checkPort || checkPort;
    const _environmentProbe = options.environmentProbe || defaultEnvironmentProbe;
    const _statfs = options.statfs || require('fs').promises.statfs;
    const _readFile = options.fs?.readFile || require('fs').promises.readFile;
    const _userInfo = options.userInfo || os.userInfo;
    // Reads of /proc go through these so tests use fixtures, not the real /proc.
    const _env = options.env || process.env;
    const system = hostSystem(options);
    const paths = pathsOf(system.platform);
    const advice = adviceFor(system.platform);
    const _readdir = options.procFs?.readdir || require('fs').promises.readdir;
    const _procRead = options.procFs?.readFile || require('fs').promises.readFile;

    /** PIDs of every dockerd running on this machine, lowest first. */
    async function findLocalDockerds() {
        const entries = await _readdir('/proc');
        const pids = entries.map(String).filter((e) => /^\d+$/.test(e)).sort((a, b) => Number(a) - Number(b));
        const found = [];
        for (const pid of pids) {
            try {
                const comm = await _procRead(`/proc/${pid}/comm`, 'utf8');
                if (String(comm).trim() === 'dockerd') found.push(pid);
            } catch {
                // the process ended or is not readable; keep looking
            }
        }
        return found;
    }

    async function isWsl() {
        if (_env.WSL_DISTRO_NAME) return true;
        try {
            return /microsoft/i.test(String(await _procRead('/proc/version', 'utf8')));
        } catch {
            return false;
        }
    }

    /**
     * The release compose mounts / and /mnt with rslave propagation, which needs
     * "/" to be shared or slave in the Docker daemon's mount namespace. A private
     * root (WSL2 default) leaves the containers stuck in Created. Only a dockerd
     * on this machine can be checked; Docker Desktop, a remote daemon, macOS and
     * Windows skip it and never fail.
     */
    async function checkRootMountPropagation(dockerHost) {
        const name = 'root_mount_propagation';
        const skipped = (why) => ({ name, passed: true, skipped: true, detail: `Root mount check skipped — ${why}.` });
        if (system.platform !== 'linux') return skipped('only Linux hosts are checked');
        if (dockerHost.remote) return skipped(`the Docker daemon runs on ${dockerHost.host}`);
        let pids;
        try {
            pids = await findLocalDockerds();
        } catch (err) {
            console.error(`[check_prerequisites] could not scan /proc: ${err.message}`);
            return skipped('the process list could not be read');
        }
        // With several daemons (for example a system one and a rootless one) the
        // one behind the Docker endpoint cannot be told from the process list.
        if (pids.length > 1) return skipped(`${pids.length} Docker daemon processes run on this machine (PIDs ${pids.join(', ')}), so the one this install uses cannot be picked`);
        const pid = pids.length === 1 ? pids[0] : null;
        if (pid === null) return skipped('no Docker daemon process runs on this machine (Docker Desktop or a remote daemon keeps its own mounts)');
        // Only the daemon's own mountinfo says what its mount namespace looks like;
        // another process (PID 1) can sit in a different namespace.
        let mountinfo = null;
        try {
            mountinfo = await _procRead(`/proc/${pid}/mountinfo`, 'utf8');
        } catch (err) {
            console.error(`[check_prerequisites] could not read /proc/${pid}/mountinfo: ${err.message}`);
        }
        const state = mountinfo === null ? null : rootPropagation(mountinfo);
        if (state === null) return skipped('the root mount could not be read');
        if (state !== 'private') {
            return { name, passed: true, detail: `The root mount is ${state} for the Docker daemon, as the Relayer compose needs` };
        }
        const wslNote = (await isWsl())
            ? ' WSL resets this on every restart, so run it again after wsl --shutdown or a reboot, before each docker compose up.'
            : '';
        return {
            name,
            passed: false,
            detail: 'The root mount (/) is private for the Docker daemon, so the Relayer containers would stay stuck in "Created" and the install would never become healthy',
            remediation: `Make / shared in the Docker daemon's mount namespace: ${makeRootSharedCommand(pid)} — then run the install again.${wslNote}`,
        };
    }

    /**
     * install_relayer is fresh-install only; an existing xns-relayer container
     * (running or stopped, any channel) would fail it with a name conflict.
     * A RUNNING one (e.g. the one the install script started) is ready to use,
     * so its remediation never says to stop or remove it.
     */
    async function checkExistingInstall(dockerState) {
        if (dockerState === 'denied') {
            return { name: 'existing_install', passed: true, skipped: true, detail: `Existing-install check skipped — ${advice.accessRefused.note}.` };
        }
        // findContainer finds nothing in a Docker that can't be asked, and one that
        // held `docker info` open would hold this call open too.
        if (dockerState !== 'ok') {
            return { name: 'existing_install', passed: true, skipped: true, detail: `Existing-install check skipped — ${NOT_ASKED}.` };
        }
        let existing;
        try {
            existing = await docker.findContainer(RELAYER_CONTAINER);
        } catch {
            return { name: 'existing_install', passed: true, detail: 'Existing-install check skipped (Docker not reachable)' };
        }
        if (!existing) {
            return { name: 'existing_install', passed: true, detail: 'No existing xns-relayer container — ready for a fresh install' };
        }
        const detail = `An existing 'xns-relayer' container was found (status: ${existing.status}; image: ${existing.image}).`;
        if (existing.running) {
            return {
                name: 'existing_install',
                passed: true,
                warning: true,
                detail,
                remediation: 'This Relayer is already installed and running, and install_relayer performs fresh installs only, so skip install_relayer and continue onboarding with check_relayer_health against it.',
            };
        }
        const folder = otherInstallDir(existing.folder, system);
        const install = folder ? `run install_relayer with install_path ${folder}, the folder it is in now` : 'install';
        return {
            name: 'existing_install',
            passed: true,
            warning: true,
            detail,
            remediation: `install_relayer performs fresh installs only. To replace the existing deployment: docker stop xns-relayer, then docker rm xns-relayer (data directory is preserved), then ${install}. To keep it, skip install_relayer and continue onboarding against the existing deployment.`,
        };
    }

    /**
     * The remote Docker host this user's Docker is aimed at, or null when the
     * daemon is local or the host cannot be named (then the port checks run here
     * instead of being skipped for a host nobody can name).
     */
    async function remoteHostOf() {
        try {
            const raw = await docker.getDockerHost();
            const host = typeof raw?.host === 'string' ? raw.host.trim() : '';
            if (!raw?.remote || host === '' || host === 'localhost') return null;
            return { remote: true, host, endpoint: redactEndpoint(raw.endpoint) };
        } catch {
            return null;
        }
    }

    /** Containers named prometheus/alertmanager that are not known to be this Relayer's. */
    async function checkFixedNames(dockerState, dockerHost) {
        const name = 'fixed_container_names';
        if (dockerState !== 'ok' || dockerHost.remote) {
            return { name, passed: true, skipped: true, detail: 'Container-name check skipped — Docker is not readable on this machine.' };
        }
        // A Relayer installed in a folder of another name has that name as its project.
        const relayerProject = await docker.containerProject(RELAYER_CONTAINER);
        const ownProject = relayerProject || RELAYER_PROJECT;
        const foreign = [];
        const projects = new Set();
        for (const containerName of FIXED_CONTAINER_NAMES) {
            const project = await docker.containerProject(containerName);
            if (project === null || project === ownProject) continue;
            foreign.push(containerName);
            projects.add(project);
        }
        if (foreign.length === 0) {
            return { name, passed: true, detail: 'No other container is named prometheus or alertmanager' };
        }
        // With xns-relayer itself removed, as when it is being replaced, nothing says whose
        // these are: a Relayer's from a folder of another name, or another program's.
        const [project] = projects;
        if (relayerProject === null && projects.size === 1 && project !== '') {
            return {
                name,
                passed: false,
                detail: `${foreign.join(' and ')} already ${foreign.length === 1 ? 'exists' : 'exist'}, from the Compose project ${project}; the Relayer needs those names`,
                remediation: `If you installed a Relayer in a folder named ${project}, these are its own: pass that folder to install_relayer as install_path. If not, rename each one (docker rename ${foreign[0]} ${foreign[0]}-old), then re-run check_prerequisites.`,
            };
        }
        return {
            name,
            passed: false,
            detail: `A container named ${foreign.join(' and ')} already exists and is not part of the Relayer; the Relayer needs those names`,
            remediation: `Rename it (docker rename ${foreign[0]} ${foreign[0]}-old) or remove it, then re-run check_prerequisites.`,
        };
    }

    /** One filesystem leg of the disk check. */
    async function diskLeg(which, target) {
        try {
            const { path: fsPath, freeBytes } = await freeBytesAt(_statfs, paths, target);
            return { which, path: fsPath, free_bytes: freeBytes, passed: freeBytes >= MIN_FREE_BYTES };
        } catch (err) {
            console.error(`[check_prerequisites] statfs ${target} failed: ${err.message}`);
            return { which, path: target, passed: true, skipped: true, detail: `Free space on the ${which} could not be read` };
        }
    }

    /** The Docker root leg: only for a local daemon whose `docker info` answered. */
    async function dockerRootLeg(dockerState, dockerHost, operatingSystem) {
        const which = 'Docker root';
        if (dockerHost.remote) {
            return { which, passed: true, skipped: true, detail: `Docker root check skipped — the Docker daemon runs on ${dockerHost.host}, so its disk must be checked there` };
        }
        if (runsDockerDesktop(system.platform, operatingSystem)) {
            return { which, passed: true, skipped: true, detail: 'Docker root check skipped — that folder is inside Docker Desktop\'s virtual machine' };
        }
        if (dockerState !== 'ok') {
            return { which, passed: true, skipped: true, detail: 'Docker root check skipped — docker info is not readable' };
        }
        let rootDir = '';
        try {
            const { stdout } = await docker.docker(['info', '--format', '{{.DockerRootDir}}']);
            rootDir = String(stdout).trim();
        } catch (err) {
            console.error(`[check_prerequisites] docker info DockerRootDir failed: ${err.message}`);
        }
        if (!paths.isAbsolute(rootDir)) {
            return { which, passed: true, skipped: true, detail: 'Docker root check skipped — docker info gave no Docker root directory' };
        }
        return diskLeg(which, rootDir);
    }

    async function checkDisk(dockerState, dockerHost, operatingSystem) {
        const filesystems = [
            await dockerRootLeg(dockerState, dockerHost, operatingSystem),
            await diskLeg('install dir', defaultInstallDir(system)),
        ];
        const measured = filesystems.filter((f) => !f.skipped);
        if (measured.length === 0) {
            return { name: 'disk', passed: true, skipped: true, detail: 'Disk check skipped — free space could not be read', filesystems };
        }
        const short = measured.filter((f) => !f.passed);
        if (short.length === 0) {
            return { name: 'disk', passed: true, detail: advice.disk.passed(measured), filesystems };
        }
        const where = short.map((f) => `${formatGb(f.free_bytes)} free on the ${f.which} (${f.path})`).join(' and ');
        return {
            name: 'disk',
            passed: false,
            detail: `Not enough disk space: ${where}; the Relayer needs at least 10 GB free on each`,
            remediation: advice.disk.remediation(short),
            filesystems,
        };
    }

    server.registerTool(
        'check_prerequisites',
        {
            title: 'Check prerequisites',
            description: 'Check system prerequisites for XNS Relayer installation: Docker installed and its daemon running (local or remote via DOCKER_HOST / ssh:// context), the Docker compose plugin, docker group access for this user, required ports (8888, 9000, 9443; a port held by the running xns-relayer container passes), no container from another project named prometheus or alertmanager, an existing xns-relayer installation, at least 10 GB free on the Docker root and the install directory, and network connectivity to console.xns.tech and auth.xns.tech. Also fails the check when the Docker daemon is on another machine (install_file_location), because install_relayer refuses in that case; run the MCP on the Docker host instead. Run this first before any other relayer tool.',
            inputSchema: {
                /* no parameters */
            },
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async () => {
            const checks = [];
            let allPassed = true;

            // 1. Docker available — and WHERE it runs. With DOCKER_HOST or an
            // ssh:// context (e.g. Claude Code on a jump host), the daemon is
            // on another machine and the local checks below must adapt.
            // dockerState is readDockerInfo's: 'ok', 'missing', 'stopped', 'denied',
            // 'not_answering', 'failed' or 'windows_containers'.
            const { state, operatingSystem, error: dockerError } = await readDockerInfo(docker);
            let dockerState = state;
            const remote = dockerState === 'missing' ? null : await remoteHostOf();
            const dockerHost = remote || { remote: false, host: 'localhost', endpoint: null };
            const answered = dockerState === 'ok' || dockerState === 'windows_containers';
            if (remote && answered) {
                dockerState = 'ok';
                checks.push({
                    name: 'docker',
                    passed: true,
                    detail: `Docker is running on a remote host (${remote.host}, via ${remote.endpoint})`,
                });
            } else if (remote) {
                // DECISION: a failing `docker info` against an ssh:// or tcp://
                // DOCKER_HOST is a problem with that host, not with this user's
                // docker group, and the daemon-stopped command would be run on
                // the wrong machine. Name the host; the remote checks that
                // follow (install_file_location, ports skipped) then apply.
                dockerState = 'stopped';
                allPassed = false;
                checks.push({
                    name: 'docker',
                    passed: false,
                    detail: `The Docker daemon on ${remote.host} (via ${remote.endpoint}) could not be reached`,
                    remediation: `Check the connection and that Docker is running on ${remote.host}, and that your user there can use it (docker group on ${remote.host}, not on this machine). Or unset DOCKER_HOST / switch to the default Docker context to use this machine.`,
                });
            } else if (dockerState === 'ok') {
                checks.push({ name: 'docker', passed: true, detail: 'Docker is running' });
            } else if (dockerState === 'denied') {
                // The daemon answered and refused this user: Docker is fine,
                // the docker_group check below carries the one failure.
                checks.push({
                    name: 'docker',
                    passed: true,
                    detail: 'Docker is installed and its daemon is running, but the Docker socket refuses this user',
                });
            } else {
                const { detail, check: remediation } = {
                    missing: advice.dockerMissing,
                    stopped: advice.dockerStopped,
                    not_answering: advice.dockerNotAnswering,
                    failed: dockerError && advice.dockerFailed(dockerErrorLine(dockerError)),
                    windows_containers: advice.windowsContainers,
                }[dockerState];
                allPassed = false;
                checks.push({ name: 'docker', passed: false, detail, remediation });
            }

            // 1a. Compose plugin. `docker compose version` needs no daemon, so it
            // runs when the daemon is down or the socket refuses; only a missing
            // docker CLI skips it (Docker-missing is then the one failure).
            if (dockerState === 'missing') {
                checks.push({ name: 'docker_compose', passed: true, skipped: true, detail: advice.composeMissing.skipped });
            } else {
                try {
                    await docker.docker(['compose', 'version']);
                    checks.push({ name: 'docker_compose', passed: true, detail: 'The Docker compose plugin is installed' });
                } catch {
                    allPassed = false;
                    checks.push({
                        name: 'docker_compose',
                        passed: false,
                        detail: 'The Docker compose plugin is missing',
                        remediation: advice.composeMissing.remediation,
                    });
                }
            }

            // 1b. docker group. Decided by `docker info` itself: only a denied
            // socket is a group problem (root and rootless Docker answer without
            // the group). /etc/group then tells "not added" from "added, but this
            // session predates it".
            if (dockerState === 'denied') {
                allPassed = false;
                // os.userInfo() throws when the UID has no passwd entry (arbitrary-UID
                // containers); fall back to $USER rather than failing the whole tool.
                // With no name at all, '$USER' goes into the command as written:
                // the user's own shell expands it.
                let username = process.env.USER || '$USER';
                try {
                    username = _userInfo().username || username;
                } catch (err) {
                    console.error(`[check_prerequisites] userInfo failed: ${err.message}`);
                }
                const listed = advice.accessRefused.readsGroupFile && await isInDockerGroup(_readFile, username);
                checks.push({ name: 'docker_group', passed: false, ...advice.accessRefused.check(username, listed) });
            } else if (dockerState === 'ok' || dockerState === 'windows_containers') {
                checks.push({ name: 'docker_group', passed: true, detail: 'This user can reach the Docker daemon' });
            } else {
                checks.push({ name: 'docker_group', passed: true, skipped: true, detail: 'Docker group check skipped — the Docker daemon is not reachable' });
            }

            // 1b. install_relayer refuses when the daemon is on another machine
            // (it writes docker-compose.yml and .env on THIS machine). Fail here
            // so a passing check is never followed by a refused install.
            if (dockerHost.remote) {
                allPassed = false;
                checks.push({
                    name: 'install_file_location',
                    passed: false,
                    detail: `The Docker daemon is on ${dockerHost.host}, not this machine. install_relayer will refuse: it writes docker-compose.yml and .env on this machine, not on ${dockerHost.host}.`,
                    remediation: `Run the MCP on ${dockerHost.host} (install Node.js 24 there and point your MCP client at it), then run check_prerequisites and install_relayer from there. Or unset DOCKER_HOST / switch to the default Docker context to install on this machine.`,
                });
            }

            // 2-3. Required ports. The bind-probe runs on THIS machine — when
            // the Docker daemon is remote, the containers (and their port
            // bindings) live on the remote host, so a local probe would test
            // the wrong machine. Report skipped instead of a false answer.
            const requiredPorts = [
                { port: 8888, name: 'port_8888', service: 'the Relayer UI', inUseRemediation: 'Port 8888 is required for the Relayer UI. Stop the service using this port, or install with a different port via install_relayer ui_port.' },
                { port: 9000, name: 'port_9000', service: 'the S3 gateway', inUseRemediation: 'Port 9000 is required for the S3 gateway. Stop the service using this port (common conflict: another S3-compatible service), or install with a different port via install_relayer s3_port.' },
                // The release compose publishes the S3 HTTPS port too. install_relayer
                // has no parameter for it, so the only fix is to free it.
                { port: 9443, name: 'port_9443', service: 'the S3 HTTPS port', inUseRemediation: 'Port 9443 is required for the S3 HTTPS port. Stop the service using this port; install_relayer ui_port and s3_port do not move it.' },
            ];
            // The install script leaves its own xns-relayer holding 8888/9000.
            // Those ports are "in use" by the Relayer itself: a pass, not a
            // conflict. Looked up once, only when a bind-probe finds a port held.
            let ownPorts = null;
            const relayerHostPorts = async () => {
                if (ownPorts) return ownPorts;
                ownPorts = [];
                const container = await docker.findContainer(RELAYER_CONTAINER);
                if (container?.running) {
                    // containerHostPorts answers [] on any docker failure.
                    ownPorts = await docker.containerHostPorts(RELAYER_CONTAINER);
                }
                return ownPorts;
            };
            for (const { port, name, inUseRemediation } of requiredPorts) {
                if (dockerState === 'denied') {
                    // Who holds the port cannot be read through a refused socket,
                    // and right after the install script it is our own Relayer.
                    checks.push({ name, passed: true, skipped: true, detail: `Port ${port} check skipped — ${advice.accessRefused.note}.` });
                    continue;
                }
                if (dockerHost.remote) {
                    checks.push({
                        name,
                        passed: true,
                        skipped: true,
                        detail: `Port ${port} check skipped — the Docker daemon runs on ${dockerHost.host}, so port availability must be checked there${advice.port.onRemoteHost(port)}.`,
                    });
                    continue;
                }
                // A Docker that runs but can't be asked may hold the port for our own Relayer.
                if (['not_answering', 'failed', 'windows_containers'].includes(dockerState)) {
                    checks.push({ name, passed: true, skipped: true, detail: `Port ${port} check skipped — ${NOT_ASKED}.` });
                    continue;
                }
                try {
                    const available = await _checkPort(port);
                    if (available) {
                        checks.push({ name, passed: true, detail: `Port ${port} is available` });
                    } else if (dockerState === 'ok' && (await relayerHostPorts()).includes(port)) {
                        checks.push({ name, passed: true, detail: `Port ${port} is in use by the running ${RELAYER_CONTAINER} container (this Relayer), which is expected` });
                    } else {
                        allPassed = false;
                        checks.push({ name, passed: false, detail: `Port ${port} is already in use`, remediation: inUseRemediation });
                    }
                } catch (err) {
                    allPassed = false;
                    checks.push({ name, passed: false, detail: `Could not check port ${port} (${err.code})`, remediation: advice.port.cannotCheck });
                }
            }

            // 3a. The release compose fixes the names prometheus and alertmanager.
            // A container of that name from another Compose project stops the install.
            const fixedNames = await checkFixedNames(dockerState, dockerHost);
            if (!fixedNames.passed) allPassed = false;
            checks.push(fixedNames);

            // 3a-2. A private root mount leaves the containers stuck in Created.
            const rootMount = await checkRootMountPropagation(dockerHost);
            if (!rootMount.passed) allPassed = false;
            checks.push(rootMount);

            // 3b. Existing installation — warn early, here.
            checks.push(await checkExistingInstall(dockerState));

            // 3c. Ephemeral environment — finding, never a failure.
            try {
                const probe = _environmentProbe();
                if (probe.ephemeral) {
                    const remoteDocker = dockerHost.remote;
                    checks.push({
                        name: 'ephemeral_environment',
                        passed: true,
                        warning: true,
                        detail: remoteDocker
                            ? `This environment appears to be ephemeral (${probe.signals.join('; ')}), but Docker targets a remote host (${dockerHost.host}). Persistence depends on the remote Docker host.`
                            : `This environment appears to be ephemeral (${probe.signals.join('; ')}). A Relayer installed here will be lost when the container exits.`,
                        remediation: remoteDocker
                            ? `install_relayer will refuse while Docker targets ${dockerHost.host}. Run the MCP on ${dockerHost.host} (a persistent Docker host) instead of from this ephemeral environment.`
                            : 'Install on a persistent Docker host instead. If you are running from a sandbox or CI, run the MCP on a persistent Docker host rather than here.',
                    });
                } else {
                    checks.push({ name: 'ephemeral_environment', passed: true, detail: 'Environment appears persistent — install will survive restarts' });
                }
            } catch {
                checks.push({ name: 'ephemeral_environment', passed: true, detail: 'Ephemeral-environment check skipped (probe error)' });
            }

            // 4. Disk space: at least 10 GB free on BOTH the Docker root (images
            // land there; often its own volume) and the install dir's filesystem.
            const diskCheck = await checkDisk(dockerState, dockerHost, operatingSystem);
            if (!diskCheck.passed) allPassed = false;
            checks.push(diskCheck);

            // 5-6. Network connectivity
            const connectivityChecks = [
                { url: 'https://console.xns.tech/health', name: 'connectivity_console', host: 'console.xns.tech' },
                { url: 'https://auth.xns.tech/auth/realms/scprime/.well-known/openid-configuration', name: 'connectivity_auth', host: 'auth.xns.tech' },
                // The registry install_relayer pulls from (release channel, anonymous).
                // /v2/ is the registry version probe — 200 without credentials.
                { url: 'https://releases.xns.tech/v2/', name: 'connectivity_registry', host: 'releases.xns.tech' },
            ];
            for (const { url, name, host } of connectivityChecks) {
                try {
                    const { status } = await http.get(url, { timeout: 10000 });
                    if (status >= 200 && status < 500) {
                        checks.push({ name, passed: true, detail: `${host} is reachable` });
                    } else {
                        allPassed = false;
                        checks.push({ name, passed: false, detail: `${host} returned HTTP ${status}`, remediation: `Ensure outbound HTTPS (port 443) to ${host} is allowed. Check DNS resolution and firewall rules.` });
                    }
                } catch (err) {
                    allPassed = false;
                    checks.push({ name, passed: false, detail: `Cannot reach ${host}: ${err.message}`, remediation: `Ensure outbound HTTPS (port 443) to ${host} is allowed. Check DNS resolution and firewall rules.` });
                }
            }

            const result = {
                success: allPassed,
                checks,
                summary: allPassed
                    ? 'All prerequisites met. Ready to proceed with Relayer setup.'
                    : `${checks.filter((c) => !c.passed).length} prerequisite(s) failed. Review the checks above for details and remediation steps.`,
            };

            return {
                content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            };
        },
    );
};
