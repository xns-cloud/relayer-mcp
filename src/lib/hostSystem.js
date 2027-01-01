'use strict';

// What differs between Linux, a Mac and Windows: the default install folder, where
// the docker command lives, which mounts Docker accepts, and the words that tell a
// person what to do. This is the only file that reads process.platform.
//
// nodeVersion.js loads this file on old Node versions, before the version check, so
// the syntax stays conservative here too (no ?. and no ??).

const fs = require('fs');
const os = require('os');
const path = require('path');

const FOLDER_NAME = 'xns-relayer';
const LINUX_PARENT_DIR = '/opt';
const LINUX_INSTALL_DIR = '/opt/xns-relayer';

// The one-command install (installs Docker, the compose plugin and the Relayer).
const INSTALL_COMMAND = 'curl -fsSL https://releases.xns.tech/relayer/install.sh | sh';

/** os.homedir() throws for a user with no home and no passwd entry. */
function homeFolder() {
    try {
        return os.homedir();
    } catch (err) {
        return path.parse(process.cwd()).root;
    }
}

/** The path rules of a system: a Windows path is joined with backslashes. */
function pathsOf(platform) {
    return platform === 'win32' ? path.win32 : path.posix;
}

/**
 * Whether this user can create files in a folder.
 *
 * @returns {boolean|undefined} undefined when there is no such folder
 */
function canWriteTo(dir, access) {
    try {
        (access || fs.accessSync)(dir, fs.constants.W_OK | fs.constants.X_OK);
        return true;
    } catch (err) {
        return err.code === 'ENOENT' ? undefined : false;
    }
}

/**
 * The system to answer for: what the caller passes in, else this machine.
 *
 * @param {object} [options]
 * @param {string} [options.platform] - 'linux', 'darwin' or 'win32'
 * @param {string} [options.homedir]
 * @param {function} [options.canWrite] - see canWriteTo
 */
function hostSystem(options) {
    const given = options || {};
    return {
        platform: given.platform || process.platform,
        homedir: given.homedir || homeFolder(),
        canWrite: given.canWrite || canWriteTo,
    };
}

/**
 * Where the Relayer goes when nobody names a folder: xns-relayer in the home folder.
 * On Linux it is /opt/xns-relayer, the folder the one-command install uses, when this
 * user can write there.
 */
function defaultInstallDir(options) {
    const { platform, homedir, canWrite } = hostSystem(options);
    if (platform !== 'darwin' && platform !== 'win32') {
        const existing = canWrite(LINUX_INSTALL_DIR);
        if (existing === undefined ? canWrite(LINUX_PARENT_DIR) : existing) return LINUX_INSTALL_DIR;
    }
    return pathsOf(platform).join(homedir, FOLDER_NAME);
}

/** The folder a person asked for, with a leading ~ as their home folder, or the default one. */
function resolveInstallDir(installPath, options) {
    if (!installPath) return defaultInstallDir(options);
    const { platform, homedir } = hostSystem(options);
    if (installPath === '~') return homedir;
    const inHome = platform === 'win32' ? /^~[\\/]/ : /^~\//;
    return inHome.test(installPath) ? pathsOf(platform).join(homedir, installPath.slice(2)) : installPath;
}

/**
 * How to install over the Relayer that is there. That goes into its own folder: its data is
 * there, and its network, which it leaves behind, can't be there twice. A folder this system
 * can't name, such as one in WSL seen from Windows, is no help.
 *
 * @param {string|null|undefined} folder - from findContainer
 * @param {string} installDir - where the install goes as things are
 * @returns {{first: string, into: string}} what goes before and after "run install_relayer"
 */
function replaceSteps(folder, installDir, options) {
    const { platform, canWrite } = hostSystem(options);
    const fullPath = platform === 'win32' ? /^(?:[a-z]:\\|\\\\)/i : /^\//;
    if (!folder || !fullPath.test(folder)) return { first: '', into: '' };
    const refused = platform !== 'win32' && canWrite(folder) === false;
    return {
        first: refused ? `make its folder yours, which this user can't write to (sudo chown "$USER" "${folder}" "${folder}/docker-compose.yml" "${folder}/.env"), then ` : '',
        into: folder === installDir ? '' : ` with install_path ${folder}, the folder it is in now`,
    };
}

/** The key an environment uses for a name, whatever its case. Node keeps the first one in sort order on Windows. */
function envKey(env, name) {
    return Object.keys(env).filter((key) => key.toUpperCase() === name.toUpperCase()).sort()[0];
}

function dockerFolders(platform, homedir, env) {
    // Homebrew's folder on Apple silicon: its docker works with colima, without Docker Desktop.
    if (platform === 'darwin') return ['/usr/local/bin', '/opt/homebrew/bin', path.posix.join(homedir, '.docker/bin')];
    const localAppData = env[envKey(env, 'LOCALAPPDATA')];
    const programFiles = env[envKey(env, 'ProgramFiles')];
    return [
        localAppData && path.win32.join(localAppData, 'Programs\\DockerDesktop\\resources\\bin'),
        programFiles && path.win32.join(programFiles, 'Docker\\Docker\\resources\\bin'),
    ].filter(Boolean);
}

/**
 * The environment to start docker with on a Mac or on Windows: the folders docker is
 * installed in go to the end of PATH. An app that was open before Docker Desktop was
 * installed still has the old PATH, and an app started from the Mac's Dock never
 * gets the shell's.
 *
 * @returns {object|null} null on Linux, where the environment is left alone
 */
function dockerEnv(env, options) {
    const { platform, homedir } = hostSystem(options);
    if (platform !== 'darwin' && platform !== 'win32') return null;
    const key = platform === 'win32' ? envKey(env, 'PATH') || 'PATH' : 'PATH';
    const separator = pathsOf(platform).delimiter;
    const present = (env[key] || '').split(separator).filter(Boolean);
    const added = dockerFolders(platform, homedir, env).filter((dir) => present.indexOf(dir) === -1);
    return Object.assign({}, env, { [key]: present.concat(added).join(separator) });
}

// The systems whose Docker runs in Docker Desktop's own virtual machine, which has no
// /mnt of the person's and refuses rslave. To give a system the release compose file
// as published, take its line out.
const RUNS_DOCKER_DESKTOP = {
    darwin: () => true,
    win32: () => true,
    linux: (operatingSystem) => operatingSystem === 'Docker Desktop',
};

/** Whether Docker runs in Docker Desktop's virtual machine. operatingSystem is `docker info`'s. */
function runsDockerDesktop(platform, operatingSystem) {
    const check = RUNS_DOCKER_DESKTOP[platform];
    return check ? check(operatingSystem) : false;
}

const TIME_LIMIT = 'The download is taking longer than five minutes. Try again: what has arrived is kept. If install_relayer then finds an xns-relayer container, remove the leftover container with docker rm xns-relayer and run install_relayer again.';
const WINDOWS_CONTAINERS = {
    detail: 'Docker is set to Windows containers, and the Relayer runs in Linux containers',
    check: 'Docker is set to Windows containers. Switch Docker Desktop to Linux containers, then try again.',
    install: 'Docker is set to Windows containers. Switch Docker Desktop to Linux containers, then try again.',
};

const DOCKER_MISSING = 'Docker is not installed on this machine';
const DOCKER_STOPPED = 'Docker is installed, but the Docker daemon is not running';
const DOCKER_SILENT = 'Docker is installed, but it does not answer';

/** The same sentence from check_prerequisites and install_relayer. */
function both(detail, sentence) {
    return { detail, check: sentence, install: sentence };
}

/** For an error of Docker's that has no advice of its own: Docker's words say what is wrong. */
function dockerFailed(errorLine) {
    return both('Docker is installed, but docker info gives an error', `Docker gives an error. When docker info works in a terminal, try again. Docker says: ${errorLine}`);
}

function diskFull(freeUp) {
    return (dir) => `No space is left on the disk that holds ${dir}, so nothing was started. ${freeUp}, then run install_relayer again.`;
}

const ON_DOCKER_DESKTOP = 'With Docker Desktop, open it instead, and in WSL turn on its WSL integration.';

const LINUX = {
    dockerMissing: {
        detail: DOCKER_MISSING,
        check: `Run the one-command install, which installs Docker, the compose plugin and the Relayer: ${INSTALL_COMMAND} (Ubuntu 24.04 or Debian 12). To install on a different persistent machine, run this MCP on that machine (a Docker host with Node.js 24) rather than pointing at it remotely.`,
        install: `${DOCKER_MISSING}. Run the one-command install, which installs Docker, the compose plugin and the Relayer: ${INSTALL_COMMAND} (Ubuntu 24.04 or Debian 12).`,
    },
    dockerStopped: {
        detail: DOCKER_STOPPED,
        check: `Start the Docker daemon: sudo systemctl start docker. ${ON_DOCKER_DESKTOP}`,
        install: `Docker is not running on this machine. Start it with sudo systemctl start docker, then run install_relayer again. ${ON_DOCKER_DESKTOP}`,
    },
    dockerNotAnswering: both(DOCKER_SILENT, `Docker isn't answering. See why with sudo systemctl status docker, then try again. ${ON_DOCKER_DESKTOP}`),
    dockerFailed,
    windowsContainers: WINDOWS_CONTAINERS,
    accessRefused: {
        note: 'the Docker socket refuses this user until the docker group applies (see docker_group)',
        readsGroupFile: true,
        install: 'The Docker socket refused this user, so nothing was written and nothing was started. Add the user to the docker group (sudo usermod -aG docker $USER), then log out and back in (or reboot) and run install_relayer again.',
        check: (username, listed) => (listed
            ? {
                detail: `${username} is in the docker group, but this session started before the group was added, so the Docker socket still refuses it`,
                remediation: 'Your session predates the group change: log out and back in (or reboot), then re-run check_prerequisites. Nothing needs reinstalling.',
            }
            : {
                detail: `${username} is not in the docker group, so the Docker socket refuses it`,
                remediation: `Add yourself to the docker group: sudo usermod -aG docker ${username} — then log out and back in and re-run check_prerequisites.`,
            }),
    },
    composeMissing: {
        skipped: 'Compose plugin check skipped — Docker is not installed (the one-command install adds both)',
        remediation: "Install it from Docker's apt repository: sudo apt-get install docker-compose-plugin",
    },
    disk: {
        passed: (measured) => `At least 10 GB is free on ${measured.map((f) => `the ${f.which}`).join(' and ')}`,
        remediation: (short) => `Free up space until at least 10 GB is free on ${short.map((f) => `${f.path} (${f.which})`).join(' and ')}, then re-run check_prerequisites. Check with: df -h ${short.map((f) => f.path).join(' ')}`,
        whilePulling: 'Docker ran out of disk space while pulling the Relayer images. Free disk space on the filesystem holding the Docker root (docker info --format {{.DockerRootDir}} shows where it is), then run install_relayer again.',
        whileWriting: diskFull('Free up space there (df -h shows what is left)'),
    },
    port: {
        onRemoteHost: (port) => ` (e.g. ss -tlnp | grep ${port} on that host)`,
        cannotCheck: 'Ensure you have permission to bind ports. On Linux, non-root users may need to use ports above 1024.',
        reserved: '',
    },
    timeLimit: TIME_LIMIT,
    composeFileUrl: 'file:///home/you/docker-compose.yml',
    node: [
        "Ubuntu's default apt repository only ships Node 18. Install Node 24 with nvm:",
        '',
        '  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash',
        '  \\. "$HOME/.nvm/nvm.sh" && nvm install 24',
        '',
        'Or via NodeSource: https://github.com/nodesource/distributions#installation-instructions',
    ],
};

const IMAGES_ON_HOME_DRIVE = 'Docker Desktop keeps its images there, unless they were moved in its settings.';

const MAC = {
    dockerMissing: both(DOCKER_MISSING, "Docker isn't installed. Install Docker Desktop from https://docs.docker.com/desktop/, open it, then try again."),
    dockerStopped: both(DOCKER_STOPPED, "Docker isn't running. Open Docker Desktop, wait until it says it is running, then try again."),
    dockerNotAnswering: both(DOCKER_SILENT, "Docker isn't answering yet. Wait until Docker Desktop says it is running, or resume it if it is paused, then try again."),
    dockerFailed,
    windowsContainers: WINDOWS_CONTAINERS,
    accessRefused: refusedByDockerDesktop('Quit Docker Desktop, open it again as the user you are signed in as, then try again.'),
    composeMissing: {
        skipped: 'Compose plugin check skipped — Docker is not installed (Docker Desktop brings both)',
        remediation: 'Update Docker Desktop to its current version, which brings the compose plugin, then try again.',
    },
    disk: {
        passed: (measured) => `At least 10 GB is free on the home drive (${measured[0].path}). ${IMAGES_ON_HOME_DRIVE}`,
        remediation: (short) => `Free up space until at least 10 GB is free on the home drive (${short[0].path}), then re-run check_prerequisites. ${IMAGES_ON_HOME_DRIVE}`,
        whilePulling: 'Docker ran out of disk space while pulling the Relayer images. Free disk space on your home drive, or raise the disk limit in Docker Desktop under Settings, Resources, then run install_relayer again.',
        whileWriting: diskFull('Free up space there'),
    },
    port: {
        onRemoteHost: () => '',
        cannotCheck: 'Ensure this app is allowed to open ports on this machine, then re-run check_prerequisites.',
        reserved: '',
    },
    timeLimit: TIME_LIMIT,
    composeFileUrl: 'file:///Users/you/docker-compose.yml',
    node: ['Install Node.js 24 from https://nodejs.org/en/download, then open your AI client again.'],
};

const WINDOWS_RESERVED = 'netsh interface ipv4 show excludedportrange protocol=tcp lists the ports Windows keeps.';

const WINDOWS = Object.assign({}, MAC, {
    accessRefused: refusedByDockerDesktop('Add your account to the docker-users group (Computer Management, Local Users and Groups), sign out and back in, open Docker Desktop, then try again.'),
    port: Object.assign({}, MAC.port, {
        cannotCheck: `${MAC.port.cannotCheck} Windows may have reserved the port: ${WINDOWS_RESERVED}`,
        reserved: ` ${WINDOWS_RESERVED}`,
    }),
    composeFileUrl: 'file:///C:/Users/you/docker-compose.yml',
});

function refusedByDockerDesktop(fix) {
    return {
        note: 'Docker Desktop refuses this user (see docker_group)',
        readsGroupFile: false,
        install: `Docker Desktop refused this user, so nothing was installed. ${fix}`,
        check: (username) => ({ detail: `Docker Desktop refuses ${username}`, remediation: fix }),
    };
}

const ADVICE = { darwin: MAC, win32: WINDOWS };

/** What to tell a person on this system, per cause. Any system without its own table reads Linux's. */
function adviceFor(platform) {
    return ADVICE[platform] || LINUX;
}

module.exports = {
    hostSystem,
    pathsOf,
    canWriteTo,
    defaultInstallDir,
    resolveInstallDir,
    replaceSteps,
    dockerEnv,
    runsDockerDesktop,
    adviceFor,
};
