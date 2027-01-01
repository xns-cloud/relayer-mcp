'use strict';

const net = require('net');
const { execFile: nodeExecFile } = require('child_process');
const { dockerEnv } = require('./hostSystem');

// Where the Relayer image keeps the Muse token it starts its storage services with.
const MUSE_TOKEN_PATH = '/relayer/conf/hostioauth';

// Every loopback spelling a Docker endpoint can carry: localhost, the whole
// 127/8 block, the 0.0.0.0 / [::] wildcards, [::1], and IPv4-mapped 127/8
// ([::ffff:127.0.0.1], which URL normalizes to [::ffff:7f00:1]).
function isLoopbackHost(name) {
    if (['localhost', '0.0.0.0', '[::1]', '[::]'].includes(name)) return true;
    if (net.isIPv4(name)) return name.startsWith('127.');
    const mapped = /^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/.exec(name);
    return Boolean(mapped) && (parseInt(mapped[1], 16) >> 8) === 127;
}

/**
 * Replace the password in an endpoint URL's userinfo with ***. An ssh:// or
 * tcp:// DOCKER_HOST can carry one, and tools echo the endpoint back to the
 * client. The password runs to the LAST '@' before the path, query or
 * fragment, as URL parsers (and Docker's own) read it, so a password
 * containing '@' is fully masked and an '@' after the authority is left alone.
 *
 * @param {string|null|undefined} endpoint
 * @returns {string|null}
 */
function redactEndpoint(endpoint) {
    if (typeof endpoint !== 'string') return endpoint ?? null;
    return endpoint.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:@/?#]*):[^/?#]*@/i, '$1:***@');
}

/**
 * Parse a Docker endpoint URL into { remote, host }.
 *
 * unix:// and npipe:// sockets are local by definition. ssh:// and tcp://
 * point at another machine — unless the hostname is loopback. Anything
 * unparseable falls back to local, matching pre-context behavior.
 *
 * @param {string} endpoint - e.g. 'unix:///var/run/docker.sock', 'ssh://user@host'
 * @returns {{remote: boolean, host: string}}
 */
function parseDockerEndpoint(endpoint) {
    const local = { remote: false, host: 'localhost' };
    if (!endpoint) return local;
    if (endpoint.startsWith('unix://') || endpoint.startsWith('npipe://')) return local;
    try {
        const { hostname } = new URL(endpoint);
        // URL.hostname keeps IPv6 brackets ('tcp://[::1]:2375' → '[::1]') and
        // does not lowercase tcp:// or ssh:// hosts, so compare lowercased.
        // install_relayer refuses a remote daemon, so every loopback form —
        // the whole 127/8 block, the 0.0.0.0 / [::] wildcards — must read local.
        const name = hostname.toLowerCase();
        if (!name || isLoopbackHost(name)) return local;
        return { remote: true, host: hostname };
    } catch {
        return local;
    }
}

// The release compose names its containers, so another one with such a name stops it.
const CONTAINER_NAME_TAKEN = /the container name "\/?([\w.-]+)" is already in use/i;

// Docker failure causes, first match wins (permission denied before daemon
// stopped: a denied socket can also print "Is the docker daemon running?"; pull
// refused before port in use: a pull error may mention a port).
const FAILURE_PATTERNS = [
    // Only a refused connection to the Docker API is a socket denial. Docker 28
    // and older word it "...to the Docker daemon socket", Docker 29 "...to the
    // docker API"; a bind-mount "permission denied" must not match.
    // On Windows the refusal can come from the named pipe itself.
    { key: 'permission_denied', pattern: /permission denied while trying to connect to the docker|open \/\/\.\/pipe\/\S+: Access is denied/i },
    // On Windows a closed Docker Desktop is a named pipe that is not there.
    { key: 'daemon_stopped', pattern: /cannot connect to the docker daemon|is the docker daemon running|failed to connect to the docker API|open \/\/\.\/pipe\/\S+: The system cannot find the file specified/i },
    { key: 'out_of_disk', pattern: /no space left on device/i },
    { key: 'pull_refused', pattern: /pull access denied|requested access to the resource is denied|unauthorized|manifest unknown|failed to resolve reference/i },
    // Compose makes the network before any container.
    { key: 'network_taken', pattern: /pool overlaps with other one on this address space/i },
    { key: 'port_in_use', pattern: /port is already allocated|address already in use|only one usage of each socket address/i },
    // A bind_address this machine doesn't have: Linux, macOS, Windows. A failed download can end
    // in the same words, but it dials and never binds.
    { key: 'address_missing', pattern: /\bbind\b[^\n]*: (?:can(?:not|'t) assign requested address|the requested address is not valid in its context)/i },
    // Docker Desktop puts this before the system's own reason, which on Windows can be a
    // port it has reserved, and is in the system's language.
    { key: 'port_refused', pattern: /ports are not available/i },
    { key: 'name_taken', pattern: CONTAINER_NAME_TAKEN },
];

// The host side of a bind in Docker's text: "0.0.0.0:8888", "[::]:8888",
// "0.0.0.0:9000:172.18.0.2:9000/tcp" (the first address is the host's).
const BIND_HOST_PORT = /(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]*\]):(\d{1,5})\b/i;

/**
 * Classify a rejected docker() call into a known failure cause.
 *
 * Reads ONLY error.stderr (set by docker() below). error.message embeds the
 * command line, so a compose path containing "8888" or "port" would otherwise
 * be mistaken for that cause. The returned key never carries Docker's text.
 *
 * @param {Error|null|undefined} err - Rejection from docker()/composeUp()
 * @returns {{key: string, port?: number|null, container?: string}|null} null when nothing matches
 */
function classifyDockerFailure(err) {
    const stderr = err?.stderr;
    if (typeof stderr !== 'string' || stderr === '') return null;
    const match = FAILURE_PATTERNS.find(({ pattern }) => pattern.test(stderr));
    if (!match) return null;
    if (match.key === 'name_taken') return { key: match.key, container: CONTAINER_NAME_TAKEN.exec(stderr)[1] };
    if (!['port_in_use', 'port_refused'].includes(match.key)) return { key: match.key };
    const bind = BIND_HOST_PORT.exec(stderr);
    return { key: match.key, port: bind ? Number(bind[1]) : null };
}

// A Docker that will answer once it is awake: Docker Desktop starting or paused, or its
// docker command in a WSL system it is not connected to, which says so on stdout.
const NOT_AWAKE = /docker desktop is .*(?:starting|unable to start|paused)|request returned (?:5\d\d|internal server error)|activate the WSL integration/i;

/**
 * Docker's own first error line, fit to show a person: without a password, and cut off
 * where it names an ssh connection.
 *
 * @param {Error} error - Rejection from docker()
 * @returns {string}
 */
function dockerErrorLine(error) {
    const text = [error.stderr, error.stdout, error.message].find((part) => part && part.trim());
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    return (lines.find((line) => !/^warning/i.test(line)) || lines[0])
        .replace(/\bssh[: ].*$/i, 'ssh ***')
        .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, (url) => redactEndpoint(url));
}

// Version, OS type and operating system in one call. A daemon that is starting, or a
// paused Docker Desktop, can hold the call open, so it has its own time limit.
const DOCKER_INFO_ARGS = ['info', '--format', '{{.ServerVersion}}\t{{.OSType}}\t{{.OperatingSystem}}'];
const DOCKER_INFO_TIMEOUT_MS = 30000;

/**
 * Ask Docker once whether it can take an install.
 *
 * state is 'ok', 'missing' (no docker command), 'denied' (the daemon refused this
 * user), 'stopped' (no daemon to talk to), 'windows_containers', 'not_answering'
 * (starting, paused, or silent until the time limit), or 'failed' for every other
 * error, which waiting does not cure. When the daemon itself answers with an error,
 * `docker info` exits 0 all the same: it prints the format with nothing in it, and the
 * error on stderr.
 * Missing is decided by the spawn code, never by message text: a daemon error can
 * say "no such file or directory" too.
 *
 * @param {object} docker - createDockerUtil()'s result
 * @returns {Promise<{state: string, operatingSystem: string, error: Error|null}>}
 */
async function readDockerInfo(docker) {
    try {
        const { stdout, stderr } = await docker.docker(DOCKER_INFO_ARGS, { timeout: DOCKER_INFO_TIMEOUT_MS });
        const [version, osType, operatingSystem = ''] = String(stdout).replace(/[\r\n]+$/, '').split('\t');
        if (version === '' && osType !== undefined) {
            throw Object.assign(new Error(`docker info gave no server version: ${stderr}`), { stderr });
        }
        return { state: osType === 'windows' ? 'windows_containers' : 'ok', operatingSystem, error: null };
    } catch (error) {
        const states = { permission_denied: 'denied', daemon_stopped: 'stopped' };
        const state = error.code === 'ENOENT' ? 'missing' : states[classifyDockerFailure(error)?.key];
        const isNotAwake = error.killed || NOT_AWAKE.test(`${error.stderr}\n${error.stdout}`);
        return { state: state || (isNotAwake ? 'not_answering' : 'failed'), operatingSystem: '', error };
    }
}

/**
 * Docker utility — runs Docker CLI commands using execFile (no shell).
 * Security non-negotiable: NEVER use exec() or spawn({ shell: true }).
 * TP-30 enforced.
 *
 * @param {object} [options]
 * @param {function} [options.execFile] - Injected execFile (testing)
 * @param {object} [options.env] - Injected environment (testing); defaults to process.env
 * @param {string} [options.platform] - Injected system (testing); see hostSystem.js
 * @param {string} [options.homedir] - Injected home folder (testing)
 */
function createDockerUtil(options = {}) {
    const _execFile = options.execFile || nodeExecFile;
    const _env = options.env || process.env;

    /**
     * Run a docker command with args.
     *
     * @param {string[]} args - Docker CLI arguments (e.g. ['compose', '-f', path, 'up', '-d'])
     * @param {object} [execOptions] - Options passed to execFile (cwd, env, timeout, etc.)
     * @returns {Promise<{stdout: string, stderr: string}>}
     */
    function docker(args, execOptions = {}) {
        return new Promise((resolve, reject) => {
            const run = { timeout: 120000, ...execOptions };
            // A caller's own env (composeUp's ports) is the one that gains the folders.
            const env = dockerEnv(run.env || _env, options);
            if (env) run.env = env;
            _execFile('docker', args, run, (err, stdout, stderr) => {
                if (err) {
                    const error = new Error(`docker ${args[0]} failed: ${err.message}`);
                    error.stdout = stdout;
                    error.stderr = stderr;
                    error.code = err.code;
                    error.killed = err.killed === true;
                    return reject(error);
                }
                resolve({ stdout: stdout || '', stderr: stderr || '' });
            });
        });
    }

    /**
     * Run docker compose up -d with a given compose file path.
     *
     * @param {string} composePath - Absolute path to docker-compose file
     * @param {object} [execOptions] - Extra execFile options (cwd, env). Lets the
     *   caller resolve .env interpolation + relative binds in the install dir.
     * @returns {Promise<{stdout: string, stderr: string}>}
     */
    async function composeUp(composePath, execOptions = {}) {
        return docker(['compose', '-f', composePath, 'up', '-d'], { timeout: 300000, ...execOptions });
    }

    /**
     * Check if a container is running by name/partial match.
     *
     * @param {string} name - Container name or partial match
     * @returns {Promise<boolean>}
     */
    async function isContainerRunning(name) {
        try {
            const { stdout } = await docker(['ps', '--filter', `name=${name}`, '--format', '{{.Status}}']);
            return stdout.trim().toLowerCase().includes('up');
        } catch {
            return false;
        }
    }

    /**
     * Find a container by EXACT name — running or stopped. A stopped container
     * still owns its name and still breaks `docker compose up`, so callers
     * doing install preflight must use this, not isContainerRunning.
     *
     * Best-effort: if docker itself is unreachable, returns null and lets the
     * caller's real docker command surface the error.
     *
     * @param {string} name - Exact container name
     * @returns {Promise<{name: string, status: string, image: string, running: boolean}|null>}
     */
    async function findContainer(name) {
        try {
            // docker ps --filter name= treats the value as a regex — escape
            // metacharacters (names may contain '.') so the anchor stays exact.
            const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const { stdout } = await docker([
                'ps', '-a',
                '--filter', `name=^${escaped}$`,
                '--format', '{{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Label "com.docker.compose.project.working_dir"}}',
            ]);
            const line = stdout.trim().split('\n').filter(Boolean)[0];
            if (!line) return null;
            const [foundName, status = '', image = '', folder = ''] = line.split('\t');
            return { name: foundName, status, image, folder: folder.trim() || null, running: status.toLowerCase().startsWith('up') };
        } catch {
            return null;
        }
    }

    /**
     * Host ports a container publishes (`docker port <name>`), e.g.
     * "8888/tcp -> 0.0.0.0:8888" and "8888/tcp -> [::]:8888" give [8888].
     *
     * Best-effort like findContainer: an unreachable daemon or an unknown
     * container gives [], so the caller's port check stands as it was.
     *
     * @param {string} name - Exact container name
     * @returns {Promise<number[]>} unique host ports, in output order
     */
    async function containerHostPorts(name) {
        try {
            const { stdout } = await docker(['port', String(name)]);
            const ports = stdout.split('\n')
                .map((line) => /->\s*\S*:(\d{1,5})\s*$/.exec(line.trim()))
                .filter(Boolean)
                .map((m) => Number(m[1]));
            return [...new Set(ports)];
        } catch {
            return [];
        }
    }

    /**
     * The Compose project a container belongs to, by exact name (the
     * `com.docker.compose.project` label). Returns '' for a container with no
     * label, and null when no such container exists or docker is unreachable.
     *
     * @param {string} name - Exact container name
     * @returns {Promise<string|null>}
     */
    async function containerProject(name) {
        try {
            // The name leads the output so that a container always prints a
            // non-empty line, whatever its label.
            const { stdout } = await docker([
                'inspect', '--type', 'container',
                '-f', '{{.Name}}\t{{index .Config.Labels "com.docker.compose.project"}}',
                String(name),
            ]);
            const line = stdout.trim().split('\n').filter(Boolean)[0];
            if (!line) return null;
            return (line.split('\t')[1] || '').trim();
        } catch {
            return null;
        }
    }

    /**
     * Whether the Relayer in a container holds its Muse token. The image starts
     * HostIO, the gateway and the S3 gateway only once the owner has claimed
     * the Relayer and signed in to its web UI, which writes the token to
     * /relayer/conf/hostioauth; until then those services are waiting, not
     * failing.
     *
     * The answer comes from stdout, so a Docker CLI warning on stderr does
     * not change it.
     *
     * @param {string} name - Exact container name
     * @returns {Promise<boolean|null>} true token present, false not yet,
     *   null unknown (no such container, not running, docker unreachable,
     *   timed out)
     */
    async function hasMuseToken(name) {
        try {
            const { stdout } = await docker(
                ['exec', String(name), 'sh', '-c', `if [ -s ${MUSE_TOKEN_PATH} ]; then echo present; else echo absent; fi`],
                { timeout: 10000 },
            );
            const answer = stdout.trim();
            if (answer === 'present') return true;
            if (answer === 'absent') return false;
            return null;
        } catch {
            return null;
        }
    }

    /**
     * Resolve which machine the Docker daemon actually runs on.
     *
     * Claude Code may run on a management node with the Docker CLI pointed at a
     * separate server (DOCKER_HOST or an ssh:// docker context). Tools that
     * probe ports or hit http://localhost must target THIS host instead.
     *
     * Precedence mirrors the Docker CLI: DOCKER_HOST env var wins, then the
     * active context's endpoint. Unparseable/missing → local.
     *
     * @returns {Promise<{remote: boolean, host: string, endpoint: string|null}>}
     */
    async function getDockerHost() {
        if (_env.DOCKER_HOST) {
            return { ...parseDockerEndpoint(_env.DOCKER_HOST), endpoint: _env.DOCKER_HOST };
        }
        try {
            const { stdout } = await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
            const endpoint = stdout.trim();
            return { ...parseDockerEndpoint(endpoint), endpoint: endpoint || null };
        } catch {
            return { remote: false, host: 'localhost', endpoint: null };
        }
    }

    return { docker, composeUp, isContainerRunning, findContainer, containerHostPorts, containerProject, hasMuseToken, getDockerHost };
}

module.exports = { createDockerUtil, parseDockerEndpoint, redactEndpoint, classifyDockerFailure, dockerErrorLine, readDockerInfo };
