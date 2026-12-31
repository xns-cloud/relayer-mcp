'use strict';

const { z } = require('zod');
const os = require('os');
const path = require('path');
const net = require('net');
const { createDockerUtil, redactEndpoint, classifyDockerFailure, dockerErrorLine, readDockerInfo } = require('../lib/dockerUtil');
const { hostSystem, pathsOf, resolveInstallDir, replaceSteps, runsDockerDesktop, adviceFor } = require('../lib/hostSystem');
const { validateHostAllowlist } = require('../lib/hostAllowlist');

const BIND_ADDRESS_HELP = 'bind_address must be empty (all interfaces), an IPv4 address (e.g. "127.0.0.1"), or a bracketed IPv6 address (e.g. "[::1]") — the Compose ports host component is an IP address, not a hostname';

const USES_BIND_ADDRESS = /\$\{BIND_ADDRESS\b/;

/** A YAML line with its comment cut off ('#' starts no ${...} expansion). */
function stripComment(line) {
    const at = line.search(/(^|\s)#/);
    return at === -1 ? line : line.slice(0, at);
}

/**
 * Whether every port a compose file publishes uses ${BIND_ADDRESS...} in the
 * short syntax, so a bind_address narrows all of them. Reads each `ports:`
 * block, block or flow form. A port without it, a long-syntax item (the .env
 * value carries a trailing colon, which is no valid host_ip), or a file with no
 * published port at all gives false: the caller stops before writing anything.
 * Comments and other keys (environment) never count.
 *
 * @param {string} text - compose file text
 * @returns {boolean}
 */
function everyPortUsesBindAddress(text) {
    const lines = text.split(/\r?\n/);
    const items = [];
    for (let i = 0; i < lines.length; i++) {
        const key = /^([ \t]*)(?:-[ \t]+)?ports:(.*)$/.exec(stripComment(lines[i]));
        if (!key) continue;
        const keyIndent = key[1].length;
        const rest = key[2].trim();
        if (rest) {
            // Flow form: ports: ["a", "b"]. Anything else is unreadable here.
            const flow = /^\[(.*)\]$/.exec(rest);
            if (!flow) return false;
            items.push(...flow[1].split(',').map((item) => item.trim()).filter(Boolean));
            continue;
        }
        let itemIndent = null;
        let current = null;
        for (let j = i + 1; j < lines.length; j++) {
            const line = stripComment(lines[j]);
            if (!line.trim()) continue;
            const indent = /^[ \t]*/.exec(line)[0].length;
            const dash = /^[ \t]*-(\s|$)/.test(line);
            if (itemIndent === null) {
                if (!dash || indent < keyIndent) break;
                itemIndent = indent;
            }
            if (indent < itemIndent || (indent === itemIndent && !dash)) break;
            if (indent === itemIndent) {
                current = { text: line };
                items.push(current);
            } else {
                current.text += `\n${line}`;
            }
            i = j;
        }
    }
    const LONG_SYNTAX = /^[ \t]*-[ \t]+[A-Za-z_]+:(\s|$)/;
    return items.length > 0 && items.every((item) => {
        const text = typeof item === 'string' ? item : item.text;
        return USES_BIND_ADDRESS.test(text) && (typeof item === 'string' || !LONG_SYNTAX.test(text));
    });
}

/** What the response says about bind_address, per compose source. */
function bindAddressApplied(source, bindAddress) {
    if (source === 'channel' && bindAddress) {
        return 'yes — the channel compose uses BIND_ADDRESS on every published port (checked before install)';
    }
    if (source === 'channel') {
        return 'not needed — no bind_address was set, so ports are published on all interfaces';
    }
    return 'unknown — the compose_url compose may or may not reference BIND_ADDRESS in its port declarations; this installer does not read that file';
}

// R5 input boundary: this value is written verbatim into the .env the installer
// authors, and Compose auto-loads that file. An unvalidated newline injects
// further KEY=VALUE lines — including a second UI_PORT, which wins last-value
// and silently republishes on a port this tool then misreports in its own
// success JSON. A charset-only guard stops that but still accepts values Docker
// cannot bind (`[`, `999.999.999.999`, `127.0.0.1:`, raw IPv6, hostnames), which
// produce an invalid port mapping at `compose up` instead of a clear error here.
// So each documented form is validated whole.
//
// Hostnames are NOT accepted: the Compose ports short syntax defines the host
// component as an IP address (docs.docker.com/reference/compose-file/services).
// "localhost:8888:8888" is not a resolvable-then-bound mapping — it is a
// malformed one. Rejecting here is a clear error instead of a compose failure.
function isValidBindAddress(value) {
    if (value === '') return true;                 // default: all interfaces
    if (net.isIPv4(value)) return true;
    // Raw (unbracketed) IPv6 is ambiguous against the host:container port
    // separator — Docker requires brackets.
    if (value.startsWith('[') && value.endsWith(']')) {
        return net.isIPv6(value.slice(1, -1));
    }
    return false;
}

// Canonical released install — the full release channel bundle (relayer +
// monitoring stack), published on the XNS releases registry and served
// login-free. THE default install source. Its .env (COMPOSE_PROFILES and the
// rest of the release settings) sits beside it and is fetched on every run.
// src=mcp counts this download by source; the .env URL built from it drops the query.
const CHANNEL_COMPOSE_URL = 'https://releases.xns.tech/relayer/release/docker-compose.yml?src=mcp';
const CHANNEL_ENV_FILE = '.env';

const RELEASES_HOST = 'releases.xns.tech';
const MAX_OVERRIDE_BYTES = 1048576;

/**
 * Decide whether a compose_url override may be downloaded and run.
 * Allowed: https on releases.xns.tech, a file:// URL (a file on this machine), or
 * a loopback / private-network / .local host over http or https.
 *
 * DECISION: no opt-in flag for other hosts. The compose file runs as root through
 * docker compose, and a flag is one more input a planted instruction could set.
 *
 * @param {string} url
 * @returns {{ allowed: boolean, host: string }}
 */
function isComposeFilePath(pathname) {
    let decoded;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return false;
    }
    return /\.ya?ml$/i.test(decoded);
}

function checkComposeUrl(url) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return { allowed: false, host: '(unreadable URL)' };
    }
    const hostname = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'file:') {
        const local = hostname === '' || hostname === 'localhost';
        if (!local) return { allowed: false, host: hostname };
        // curl would copy any readable file (or read /dev/zero without end) into the
        // install folder, so only a compose file by name is accepted.
        if (!isComposeFilePath(parsed.pathname)) {
            return { allowed: false, host: 'this machine', reason: 'file-extension' };
        }
        return { allowed: true, host: 'this machine' };
    }
    if (parsed.protocol === 'https:' && hostname === RELEASES_HOST) return { allowed: true, host: hostname };
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { allowed: false, host: hostname || parsed.protocol };
    // Only plain DNS names and IP literals. Node accepts characters such as "{" in a
    // hostname that curl reads as syntax, so the host curl contacts could differ.
    if (!/^([a-z0-9-]+\.)*[a-z0-9-]+$|^\[[0-9a-f:.]+\]$/.test(hostname)) return { allowed: false, host: hostname };
    // The compose runs as root: host.docker.internal is not accepted here.
    return { allowed: validateHostAllowlist(url).allowed, host: hostname };
}

function composeFileRefusedMessage(advice) {
    return `compose_url file:// path must be a .yml or .yaml file, so nothing was written and nothing was downloaded. Pass the path of your docker-compose.yml, for example ${advice.composeFileUrl}.`;
}

function composeHostRefusedMessage(host, advice) {
    return `compose_url host ${host} is not allowed, so nothing was written and nothing was downloaded. A custom compose runs as root through Docker, so it may only come from https://${RELEASES_HOST}, a file:// URL, or a loopback, private-network or .local host. To use your own compose file, download it to this machine and pass a file:// URL (for example ${advice.composeFileUrl}), or serve it from your private network.`;
}

// Where a release .env that stops short is reported.
const BUGS_URL = require('../../package.json').bugs.url;

// container_name in the release compose. Docker container names are unique
// per daemon, so ANY existing container with this name — running or stopped,
// any channel — makes `docker compose up` fail with a name conflict.
const CONTAINER_NAME = 'xns-relayer';

// Owner read/write only for the .env this tool writes.
const ENV_FILE_MODE = 0o600;

// The machine running this MCP and the machine running the Docker daemon can
// differ (DOCKER_HOST=ssh://..., tcp://..., or an ssh Docker context). This tool
// writes docker-compose.yml and .env on THIS machine, while compose up runs on
// the Docker host, so with a remote daemon it refuses before writing anything.
const LOCAL_DOCKER_HOST = Object.freeze({ remote: false, host: 'localhost', endpoint: null });

/**
 * Resolve which machine the Docker daemon runs on, defensively.
 *
 * The result gates the install: a remote daemon makes install_relayer refuse.
 * A detection failure (missing helper, throwing helper) or incomplete metadata
 * ("remote" without a nameable host) still falls back to local and installs,
 * because refusing on a machine we cannot name would block installs on a guess
 * and give the user nothing to act on.
 */
async function resolveDockerHost(docker) {
    if (!docker || typeof docker.getDockerHost !== 'function') return LOCAL_DOCKER_HOST;
    try {
        const raw = await docker.getDockerHost();
        const host = typeof raw?.host === 'string' ? raw.host.trim() : '';
        const endpoint = raw?.endpoint ?? null;
        // Report the endpoint even when local — check_prerequisites does, and a
        // response saying "local" with no endpoint reads like detection failed.
        if (!raw?.remote || host === '' || host === 'localhost') return { ...LOCAL_DOCKER_HOST, endpoint };
        return { remote: true, host, endpoint };
    } catch {
        return LOCAL_DOCKER_HOST;
    }
}

// Caught error text never goes back to the MCP client (.coderabbit.yaml path
// rule): execFile and OS messages can carry paths and system detail. A failure
// this file raises is marked userSafe (same convention as verifyStorage.js) and
// its cause is logged to stderr.
function safeError(message, cause) {
    return Object.assign(new Error(message, { cause }), { userSafe: true });
}

// The four reasons a default install stops before it touches the install
// folder. Each names the cause and what to do; curl and OS text go to the
// server log only.
function downloadFailedMessage(host, file) {
    return `The Relayer release files could not be downloaded from ${host} (the ${file} download failed), so nothing was installed. Check that this machine reaches https://${host}, then run install_relayer again.`;
}

function incompleteEnvMessage(host) {
    return `The release .env downloaded from ${host} has no COMPOSE_PROFILES line, so the download was cut short or the published release is incomplete, and nothing was installed. Run install_relayer again; if it stops here again, report it at ${BUGS_URL}.`;
}

function bindUnsupportedMessage(bindAddress) {
    return `bind_address ${bindAddress} was requested, but the release compose file does not use BIND_ADDRESS on every published port, so the ports would be published on all interfaces. Nothing was installed. Run install_relayer again without bind_address, or pass compose_url pointing at a compose file whose ports use \${BIND_ADDRESS}.`;
}

function tempFolderMessage(tmpDir) {
    return `The release files could not be prepared on this machine: the temporary folder under ${tmpDir} could not be created, written or read. Nothing was installed. Check that the folder is writable and the disk is not full, then run install_relayer again.`;
}

// The folder's name matters: Compose takes it as the project's name, which the
// containers and the volumes that hold the data carry.
function folderRefusedMessage(dir) {
    return `The folder ${dir} can't be written to, so nothing was started. Run install_relayer again with install_path set to a folder you can write to that ends in xns-relayer.`;
}

// The disk is full, or this user's share of it is.
const DISK_FULL_CODES = ['ENOSPC', 'EDQUOT'];

// curl's exit code when it can't write what it downloaded.
const CURL_CANNOT_WRITE = 23;

// A mount in the short syntax: the dash, a quote if there is one, then source:target
// and its options. The rest of the line (closing quote, comment) stays as it is.
const HOST_MNT_LINE = /^[ \t]*-[ \t]+["']?\/mnt:\/mnt(?![^\s"':])/;
const RSLAVE_OPTION = /^([ \t]*-[ \t]+["']?[^\s"'#]+:\/[^\s"':]*:)([a-z,]*\brslave\b[a-z,]*)/i;

/**
 * The release compose for Docker Desktop: without the /mnt:/mnt mount, and without
 * rslave on the others. Docker Desktop runs containers in a virtual machine that has
 * no /mnt of the person's to pass on, and it refuses rslave. Every other line stays
 * as published.
 *
 * DECISION: done here, in the copy this package writes. The published file keeps both
 * for Linux, where a disk plugged in later has to show up inside the container.
 */
function withDockerDesktopMounts(composeText) {
    return composeText
        .split('\n')
        .filter((line) => !HOST_MNT_LINE.test(line))
        .map((line) => line.replace(RSLAVE_OPTION, (whole, mount, options) => {
            const kept = options.split(',').filter((option) => option !== 'rslave').join(',');
            return kept ? mount + kept : mount.slice(0, -1);
        }))
        .join('\n');
}

// The subnet the release compose gives the Relayer's network.
const RELAYER_SUBNET = '172.28.0.0/24';

// Fixed sentences per classified Docker failure (dockerUtil FAILURE_PATTERNS).
// They never quote Docker's text: that goes to the server log only.
// The two port causes, address_missing and name_taken are not here: their sentences depend
// on what Docker named or the caller passed (portSentence, addressSentence, nameTakenSentence).
const failureSentences = (advice) => ({
    permission_denied: advice.accessRefused.install,
    daemon_stopped: advice.dockerStopped.install,
    out_of_disk: advice.disk.whilePulling,
    network_taken: `Docker already has a network on the addresses of the Relayer's own network (${RELAYER_SUBNET}). If you installed a Relayer before in another folder, run install_relayer again with that folder as install_path. If not, find that network with docker network ls and docker network inspect, remove it, then run install_relayer again.`,
    pull_refused: 'The Relayer images could not be pulled from releases.xns.tech. Check that this machine reaches https://releases.xns.tech and that no stale registry login is stored (docker logout releases.xns.tech), then run install_relayer again.',
});

// The release compose also publishes the S3 HTTPS port. No install_relayer
// parameter moves it.
const S3_TLS_PORT = 9443;

// Port in use or refused: name the port, the parameter that moves it, and the leftover
// Created container compose leaves behind, which a retry would collide with.
function portSentence({ key, port }, { ui_port, s3_port }, advice) {
    const retry = `remove the leftover container with docker rm -f ${CONTAINER_NAME} and run install_relayer again`;
    // DECISION: no new parameter for the 9443 port. Appending S3_TLS_PORT to the
    // .env would fix one install only (the channel .env is re-fetched each run)
    // and the schema has no other per-port knob for a port the Relayer does not
    // serve plain traffic on. The sentence says to free it.
    const [state, more] = key === 'port_in_use'
        ? ['is already in use on this machine', '']
        : ["can't be opened on this machine: another program uses it, or the system has reserved it", advice.port.reserved];
    if (port === S3_TLS_PORT) return `Port ${port} (the S3 HTTPS port) ${state}. Free it, ui_port and s3_port do not move it, then ${retry}.${more}`;
    if (port === ui_port) return `Port ${port} ${state}. Free it or pass a different ui_port, then ${retry}.${more}`;
    if (port === s3_port) return `Port ${port} ${state}. Free it or pass a different s3_port, then ${retry}.${more}`;
    return `A port this install publishes ${state}. Free it or pass a different ui_port / s3_port, then ${retry}.${more}`;
}

function addressSentence(bindAddress) {
    return `${bindAddress ? `bind_address ${bindAddress}` : 'The address the ports are opened on'} is not an address of this machine. Remove the leftover container with docker rm -f ${CONTAINER_NAME}, then run install_relayer again with an address this machine has, or with bind_address 0.0.0.0, which opens the ports on all of them.`;
}

// A container of that name is there already: from a Relayer in another folder, whose
// Compose project has that folder's name, or from something else. By then compose has made
// this install's own network and maybe xns-relayer, which would stop the next try.
function nameTakenSentence({ container }, composePath) {
    return `A container named ${container} is already on this machine, and the Relayer needs that name. First take out what this try left: docker compose -f "${composePath}" down. Then, if ${container} is from a Relayer you installed in another folder, run install_relayer again with that folder as install_path. If not, rename it (docker rename ${container} ${container}-old) and run install_relayer again.`;
}

// The client-facing reason for a caught failure: this file's own message when
// marked userSafe, a fixed cause sentence when Docker's stderr names one, else
// the generic line.
function failureReason(err, { ports, bindAddress, composePath }, advice) {
    if (err.userSafe) return err.message;
    const cause = classifyDockerFailure(err);
    if (['port_in_use', 'port_refused'].includes(cause?.key)) return portSentence(cause, ports, advice);
    if (cause?.key === 'address_missing') return addressSentence(bindAddress);
    if (cause?.key === 'name_taken') return nameTakenSentence(cause, composePath);
    if (cause) return failureSentences(advice)[cause.key];
    return 'See server log for detail.';
}

function errorResponse(error) {
    return {
        content: [{ type: 'text', text: JSON.stringify({ success: false, error }) }],
        isError: true,
    };
}

// Set by the Dockerfile. A container has no Docker daemon of its own, and the host's
// socket is normally not mounted into it, so a missing daemon here is expected.
const IN_CONTAINER_ENV = 'RELAYER_MCP_IN_CONTAINER';

const DOCKER_SOCKET_PATH = '/var/run/docker.sock';

// WHY is what this process saw; it is named so the sentence matches the case it fires on.
function inContainerSentence(why) {
    return `This MCP server is running inside a container, and the Docker daemon is not reachable from here (${why}), so nothing was written and nothing was started. install_relayer sets up the Relayer on the machine that runs this server, so run the Relayer on the host: call install_relayer, check_relayer_health and setup_cli_credentials from an MCP server started directly on the host (npx -y @xns-cloud/relayer-mcp@latest), or install the Relayer there yourself. Once it runs, verify_storage works from this container with the access keys setup_cli_credentials saved in ~/.xns/credentials on the host: pass access_key_id, secret_access_key and endpoint as http://host.docker.internal:<s3_port>. That needs the container started with --add-host=host.docker.internal:host-gateway, and a Relayer that listens on an address the host gateway reaches (not bind_address 127.0.0.1).`;
}

/**
 * The socket path of the Docker endpoint this process would use, when that path
 * is missing; otherwise null. DOCKER_HOST wins, then the active Docker context's
 * endpoint, then the default socket. An endpoint that is not a unix:// path (tcp,
 * ssh) exists as far as this check can tell, so it is never "absent".
 */
function absentDockerSocket(env, socketExists, contextEndpoint) {
    const selected = env.DOCKER_HOST || contextEndpoint || null;
    if (selected && !selected.startsWith('unix://')) return null;
    const socketPath = selected ? selected.slice('unix://'.length) : DOCKER_SOCKET_PATH;
    return socketExists(socketPath) ? null : socketPath;
}

/**
 * The reason to give for "run the Relayer on the host", or null when the old
 * advice (start Docker) fits better.
 *
 * - The image flag is certain: any unreachable daemon gets the host advice.
 * - A container only guessed from /.dockerenv or the cgroup may be docker-in-docker
 *   whose daemon has not started, or an LXC machine with systemd, where starting
 *   Docker is the right advice. It gets the host advice only when the docker
 *   command is missing, or the daemon is down and its socket is absent.
 */
function hostAdviceReason({ certain, probed, probe, socketAbsent }) {
    if (!probe.unreachable) return null;
    if (certain) return probe.noCli ? 'no docker command' : 'the Docker daemon refused the connection';
    if (!probed) return null;
    if (probe.noCli) return 'no docker command';
    const absent = socketAbsent();
    return absent ? `no ${absent}` : null;
}

/**
 * One `docker info` call, read once (see readDockerInfo for its states). Adds
 * errorLine, Docker's error in one line, and the two facts the container advice needs:
 * unreachable, when there is no daemon to talk to, and noCli, when there is no docker
 * command either.
 */
async function probeDocker(docker) {
    if (typeof docker.docker !== 'function') return { state: 'ok', operatingSystem: '', unreachable: false, noCli: false };
    const { state, operatingSystem, error } = await readDockerInfo(docker);
    if (error) console.error(`[install_relayer] docker info preflight: ${error.message}`);
    return { state, operatingSystem, errorLine: error && dockerErrorLine(error), unreachable: state === 'missing' || state === 'stopped', noCli: state === 'missing' };
}

// Append the three port lines to a fetched .env, keeping every fetched line.
function withPortLines(fetchedEnv, portLines) {
    if (fetchedEnv === '' || fetchedEnv.endsWith('\n')) return `${fetchedEnv}${portLines}`;
    return `${fetchedEnv}\n${portLines}`;
}

/** The BIND_ADDRESS compose reads from an .env (the last one counts), without the colon behind it. '' when there is none to use. */
function bindAddressIn(envText) {
    const lines = (envText || '').match(/^BIND_ADDRESS=.*$/gm) || [''];
    const value = lines.pop().replace('BIND_ADDRESS=', '').replace(/\s+#.*$/, '').trim().replace(/^(["'])(.*)\1$/, '$2').replace(/:$/, '');
    return isValidBindAddress(value) ? value : '';
}

/** A file's text, or null when it isn't there. */
async function readIfThere(fsp, file) {
    try {
        return await fsp.readFile(file, 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
        throw safeError(`${file} is there but can't be read, so it can't be saved before it is replaced. Nothing was changed. Let this user read it, then run install_relayer again.`, err);
    }
}

/** Save a file's text beside it as .bak, or as .bak2 and so on when an earlier one is there. */
async function saveBeside(fsp, file, text) {
    for (let n = 1; ; n += 1) {
        const saved = `${file}.bak${n === 1 ? '' : n}`;
        try {
            await fsp.writeFile(saved, text, { mode: ENV_FILE_MODE, flag: 'wx' });
            return saved;
        } catch (err) {
            if (err.code !== 'EEXIST') throw err;
        }
    }
}

function savedSentence(saved, whenToPutBack) {
    if (saved.length === 0) return '';
    return ` What was in the folder is saved as ${saved.join(' and ')}. The new files have none of the owner's own settings: put any back from there, ${whenToPutBack}.`;
}

/**
 * Tool 4: install_relayer
 * AC-12: confirms "containers starting"; no manual shell.
 * TP-30: uses execFile, no shell (security non-negotiable).
 *
 * A first-time user has never heard of a Relayer and cannot supply a compose
 * file or a .env. So by default this tool authors both for them: it fetches
 * the CANONICAL release channel bundle (relayer, the Prometheus + Grafana +
 * node-exporter monitoring stack that powers the dashboards under Monitoring in
 * the web UI, Alertmanager, and the Loki + Alloy + audit-logrotate audit-log
 * pipeline) and its .env, then appends the two ports and the bind address to
 * that .env. Both files are downloaded into a temporary folder and checked
 * there first. If either cannot be downloaded or used, the tool stops with the
 * cause and the fix, and the install folder is left exactly as it was.
 *
 * `compose_url` stays as an optional override for internal/custom installs;
 * when given, the old download-a-URL behavior is preserved.
 */
module.exports = function registerInstallRelayer(server, options = {}) {
    const docker = options.dockerUtil || createDockerUtil(options);
    const _execFile = options.execFile;
    const env = options.env || process.env;
    // Certain: the image flag (or a caller that says so). Probed: a container guessed
    // from /.dockerenv or the cgroup, which includes the certain case.
    const inContainer = options.inContainer ?? env[IN_CONTAINER_ENV] === '1';
    const containerProbed = inContainer || options.containerProbed === true;
    const socketExists = options.socketExists || require('fs').existsSync;
    const fsp = options.fs || require('fs').promises;
    const system = hostSystem(options);
    const systemPath = pathsOf(system.platform);
    const advice = adviceFor(system.platform);
    const channelComposeUrl = options.channelComposeUrl || CHANNEL_COMPOSE_URL;
    // The .env lives beside the compose it configures.
    const channelEnvUrl = new URL(CHANNEL_ENV_FILE, channelComposeUrl).href;

    server.registerTool(
        'install_relayer',
        {
            title: 'Install the Relayer',
            description: 'Install and start the XNS Relayer. By default fetches the canonical release channel bundle — relayer + the Prometheus/Grafana monitoring stack — and its .env from releases.xns.tech (anonymous pull), appends the ports to that .env, then runs docker compose up -d — the user does NOT need to author any file. A docker-compose.yml or .env that is already in the folder is saved beside it as .bak before it is replaced, and the answer names the copy. If the release files cannot be downloaded or used, it stops, says why and what to do, and installs nothing. A failure names its cause (port in use, image pull refused, Docker stopped, out of disk, Docker socket permission) and the command that fixes it. Pass compose_url only to override with a custom compose; it must be https on releases.xns.tech, a file:// URL, or a loopback, private-network or .local host (any other host is refused before anything is downloaded).\n\nIMPORTANT — two machines: this tool writes docker-compose.yml and .env on the machine running the MCP, then starts the containers on whichever machine the Docker daemon is on. When DOCKER_HOST or an ssh:// Docker context points at a daemon on another machine, the tool refuses: it writes nothing and starts nothing, and returns an error naming the Docker host. Run the MCP on the Docker host (Node.js 24 there) and install from there.\n\nExposure decisions on this surface:\n\n1. BINDING — bind_address controls which host network interface Docker publishes ports on. Default: empty (all interfaces — the dashboard answers from any machine on the LAN with zero configuration). Set to "127.0.0.1" for loopback-only, or a specific interface IP. The value is passed to docker compose via env as BIND_ADDRESS; it takes effect only if the compose file used for the install references BIND_ADDRESS in its port declarations. When bind_address is set and the release compose does not use BIND_ADDRESS on every published port, the tool stops before installing anything and says so. A compose_url override is fetched remotely and may not honor it. The prerequisite check (check_prerequisites) probes port availability by binding 0.0.0.0 regardless of this setting.\n\n2. UI TLS — ui_tls_enabled describes whether the admin UI listens on HTTPS in addition to HTTP. Default: false (off). This switch is described here for decision visibility; it is NOT wired to behavior in this version — setting it to true is accepted but has no effect until a future release ships the listener. Cost when enabled: requires a TLS certificate and key provisioned on the host.\n\n3. S3 TLS — s3_tls_enabled describes whether the S3 gateway listens on HTTPS in addition to HTTP. Default: false (off). This switch is described here for decision visibility; it is NOT wired to behavior in this version — setting it to true is accepted but has no effect until a future release ships the listener. Cost when enabled: requires a TLS certificate and key provisioned on the host; S3 clients must be configured to use the HTTPS endpoint.',
            inputSchema: {
                install_path: z.string().optional().describe('Folder to install the compose file into. Leave it out for the default: xns-relayer in the home folder on a Mac and on Windows; on Linux /opt/xns-relayer where this user can write there, else xns-relayer in the home folder. A leading ~ is the home folder.'),
                ui_port: z.number().int().min(1).max(65535).optional().default(8888).describe('Host port for the Relayer admin/customer UI (container 8888). Docker publishes this port on the interface chosen by bind_address.'),
                s3_port: z.number().int().min(1).max(65535).optional().default(9000).describe('Host port for the S3 API (container 9000). Docker publishes this port on the interface chosen by bind_address.'),
                compose_url: z.string().url().optional().describe('OPTIONAL override: URL to a custom docker-compose.yml. Allowed: https on releases.xns.tech, a file:// URL (a .yml or .yaml compose file on this machine), or a loopback, private-network or .local host; any other host is refused. Omit for the normal released install. When provided, bind_address is passed to docker compose via env but the downloaded compose must use the BIND_ADDRESS variable in its port declarations for it to take effect.'),
                // R5 input boundary — see isValidBindAddress above for why each
                // documented address form is validated whole rather than by charset.
                bind_address: z.string().max(255).refine(isValidBindAddress, BIND_ADDRESS_HELP).optional().default('').describe('Host network interface for Docker port publication. Default: empty string (all interfaces — reachable from any machine on the LAN), or the address in the .env that is already in the folder. Set to "127.0.0.1" for loopback-only access, or a specific interface IP to restrict reachability. Accepted forms: empty, an IPv4 address, or a bracketed IPv6 address (e.g. "[::1]"). Hostnames are rejected — the Compose ports host component is an IP address. This value is passed to docker compose via env, and on the default path it is also written into the .env this installer authors (the compose_url override path writes no .env). On the default path the installer checks the fetched channel compose for BIND_ADDRESS and stops, installing nothing, when it is absent. On the compose_url path the fetched compose must reference the BIND_ADDRESS variable in its port declarations for the setting to take effect — this installer cannot verify that.'),
                ui_tls_enabled: z.boolean().optional().default(false).describe('Whether the admin UI should listen on HTTPS in addition to HTTP. Default: false (off — HTTP only). NOT WIRED in this version: accepted but has no effect until a future release ships the TLS listener. Cost when enabled: requires a TLS certificate and key provisioned on the host.'),
                s3_tls_enabled: z.boolean().optional().default(false).describe('Whether the S3 gateway should listen on HTTPS in addition to HTTP. Default: false (off — HTTP only). NOT WIRED in this version: accepted but has no effect until a future release ships the TLS listener. Cost when enabled: requires a TLS certificate and key provisioned on the host; S3 clients must be configured to use the HTTPS endpoint.'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                openWorldHint: true,
            },
        },
        async ({ install_path, ui_port, s3_port, compose_url, bind_address, ui_tls_enabled, s3_tls_enabled }) => {
            let composePath;
            let bindAddress = bind_address;
            const saved = [];
            try {
                const { execFile: nodeExecFile } = require('child_process');
                const execFileFn = _execFile || nodeExecFile;
                // Before any lookup, mkdir or download: the override compose runs
                // as root, so its host is checked first.
                const composeCheck = compose_url ? checkComposeUrl(compose_url) : null;
                if (composeCheck && !composeCheck.allowed) {
                    return errorResponse(`Relayer installation failed: ${composeCheck.reason === 'file-extension' ? composeFileRefusedMessage(advice) : composeHostRefusedMessage(composeCheck.host, advice)}`);
                }
                const installDir = resolveInstallDir(install_path, system);
                composePath = systemPath.join(installDir, 'docker-compose.yml');
                const envPath = systemPath.join(installDir, '.env');

                // Gate first: before any lookup, mkdir, download or write. The
                // files would land on this machine, not on the Docker host.
                const dockerHost = await resolveDockerHost(docker);
                if (dockerHost.remote) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: `The Docker daemon is on ${dockerHost.host}, not this machine. install_relayer would write docker-compose.yml and .env on this machine instead of on ${dockerHost.host}, so nothing was written and nothing was started.`,
                                docker_host: dockerHost.host,
                                docker_endpoint: redactEndpoint(dockerHost.endpoint),
                                remediation: `Run the MCP on ${dockerHost.host} (install Node.js 24 there and point your MCP client at it), then run install_relayer again. Or, to install on this machine, unset DOCKER_HOST or switch to the default Docker context.`,
                            }, null, 2),
                        }],
                        isError: true,
                    };
                }

                // A socket that refuses this user would make the existing-install
                // lookup below read "no container" and the install fail later at
                // compose up. Name the cause now, before anything is written.
                const dockerProbe = await probeDocker(docker);
                if (dockerProbe.state === 'denied') {
                    return errorResponse(`Relayer installation failed: ${advice.accessRefused.install}`);
                }

                // Inside a container with no reachable daemon: say what to do instead.
                const hostAdvice = hostAdviceReason({
                    certain: inContainer,
                    probed: containerProbed,
                    probe: dockerProbe,
                    socketAbsent: () => absentDockerSocket(env, socketExists, dockerHost.endpoint),
                });
                if (hostAdvice) {
                    return errorResponse(`Relayer installation failed: ${inContainerSentence(hostAdvice)}`);
                }

                // Nothing below works without a Docker that answers and runs Linux
                // containers, so say what to do before anything is downloaded.
                const dockerAdvice = {
                    missing: advice.dockerMissing,
                    stopped: advice.dockerStopped,
                    not_answering: advice.dockerNotAnswering,
                    failed: advice.dockerFailed(dockerProbe.errorLine),
                    windows_containers: advice.windowsContainers,
                }[dockerProbe.state];
                if (dockerAdvice) {
                    return errorResponse(`Relayer installation failed: ${dockerAdvice.install}`);
                }

                // Preflight: install_relayer is for FRESH installs only — it does
                // not upgrade an existing deployment in place. An existing
                // container (running or stopped, any channel) owns the name and
                // would make compose up fail with a confusing name conflict.
                const existing = await docker.findContainer(CONTAINER_NAME);
                if (existing) {
                    const { first, into } = replaceSteps(existing.folder, installDir, system);
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: `An existing '${CONTAINER_NAME}' container was found (status: ${existing.status}; image: ${existing.image}). install_relayer performs fresh installs only — it does not upgrade an existing deployment in place.`,
                                existing_container: existing,
                                remediation: `To replace it with this install: 1) stop the existing container: docker stop ${CONTAINER_NAME}; 2) remove it: docker rm ${CONTAINER_NAME} (this does NOT delete its data directory); 3) ${first}run install_relayer again${into}. To keep the existing deployment instead, skip install_relayer and continue with check_relayer_health against it.`,
                            }, null, 2),
                        }],
                        isError: true,
                    };
                }

                // A folder that is there and belongs to someone else passes mkdir and
                // refuses the write, so both end in the same sentence. What was written is
                // removed only from a folder this run made: any other may hold a
                // Relayer's own files.
                let madeFolder;
                const inInstallDir = async (step) => {
                    try {
                        return await step();
                    } catch (err) {
                        if (madeFolder) {
                            for (const file of [composePath, envPath]) await fsp.rm(file, { force: true }).catch(() => {});
                        }
                        const message = DISK_FULL_CODES.includes(err.code) ? advice.disk.whileWriting : folderRefusedMessage;
                        throw safeError(message(installDir), err);
                    }
                };
                const makeInstallDir = async () => {
                    madeFolder = await inInstallDir(() => fsp.mkdir(installDir, { recursive: true }));
                };

                // curl -fsSL -o <outPath> <url> (execFile, no shell) for the release
                // channel. Rejects with curl's own error; each caller chooses the message.
                // -q must be the first argument: it keeps curl from reading ~/.curlrc.
                // -g: curl must not expand {a,b} or [1-9] patterns into other URLs.
                const curlTo = (url, outPath) => new Promise((resolve, reject) => {
                    execFileFn('curl', ['-q', '-fsSL', '-g', '-o', outPath, url], { timeout: 60000 }, (err) => {
                        if (err) return reject(err);
                        resolve();
                    });
                });

                // The override download: no redirects (a redirect would reach a host the
                // check never saw), http, https or a local file only, and at most
                // MAX_OVERRIDE_BYTES. curl writes to stdout and Node stops it past the
                // cap, because --max-filesize does not stop a transfer of unknown length
                // before curl 8.4.0. Only then is the file written.
                const curlOverride = (url) => new Promise((resolve, reject) => {
                    const args = ['-q', '-fsS', '-g', '--proto', '=http,https,file', '--max-filesize', String(MAX_OVERRIDE_BYTES), url];
                    execFileFn('curl', args, { timeout: 60000, maxBuffer: MAX_OVERRIDE_BYTES, encoding: 'buffer' }, (err, stdout) => {
                        if (err) return reject(err);
                        resolve(stdout ?? '');
                    });
                });

                // Download the release compose and .env into an owner-only
                // temporary folder, read them and run the two checks. The folder
                // is removed whatever happens; a failed removal is logged and
                // never replaces the result.
                const stageReleaseFiles = async (bindAddress) => {
                    const host = new URL(channelComposeUrl).host;
                    const tmpDir = os.tmpdir();
                    const downloadError = (file) => (err) => {
                        const message = err.code === CURL_CANNOT_WRITE ? tempFolderMessage(tmpDir) : downloadFailedMessage(host, file);
                        throw safeError(message, err);
                    };
                    const readStaged = (file) => fsp.readFile(file, 'utf8').catch((err) => {
                        throw safeError(tempFolderMessage(tmpDir), err);
                    });
                    let stage;
                    try {
                        stage = await fsp.mkdtemp(path.join(tmpDir, 'xns-relayer-install-'));
                    } catch (err) {
                        throw safeError(tempFolderMessage(tmpDir), err);
                    }
                    try {
                        const stagedCompose = path.join(stage, 'docker-compose.yml');
                        await curlTo(channelComposeUrl, stagedCompose).catch(downloadError('docker-compose.yml'));
                        const composeText = await readStaged(stagedCompose);
                        // A bind_address the release compose ignores would publish
                        // the ports on every interface.
                        if (bindAddress && !everyPortUsesBindAddress(composeText)) {
                            throw safeError(bindUnsupportedMessage(bindAddress));
                        }
                        const stagedEnv = path.join(stage, CHANNEL_ENV_FILE);
                        await curlTo(channelEnvUrl, stagedEnv).catch(downloadError(CHANNEL_ENV_FILE));
                        const fetchedEnv = await readStaged(stagedEnv);
                        // The publisher always ships this line, so its absence means a
                        // truncated or empty download. Without it no audit sidecar starts.
                        if (!/^COMPOSE_PROFILES=/m.test(fetchedEnv)) {
                            throw safeError(incompleteEnvMessage(host));
                        }
                        return { composeText, fetchedEnv };
                    } finally {
                        try {
                            await fsp.rm(stage, { recursive: true, force: true });
                        } catch (rmErr) {
                            console.error(`[install_relayer] could not remove ${stage}: ${rmErr.message}`);
                        }
                    }
                };

                // What an earlier install left here. Its files are saved before they are replaced,
                // and a Relayer that was open on one address only doesn't open on all of them.
                const oldCompose = await readIfThere(fsp, composePath);
                const oldEnv = await readIfThere(fsp, envPath);
                bindAddress = bind_address || bindAddressIn(oldEnv);
                const saveIfReplaced = async (file, oldText, newText) => {
                    if (oldText !== null && oldText !== String(newText)) saved.push(await saveBeside(fsp, file, oldText));
                };
                const writeCompose = async (body) => {
                    await saveIfReplaced(composePath, oldCompose, body);
                    await fsp.writeFile(composePath, body);
                };

                const bindPrefix = bindAddress ? `${bindAddress}:` : '';
                const desktopMounts = !compose_url && runsDockerDesktop(system.platform, dockerProbe.operatingSystem);
                let source;
                if (compose_url) {
                    // Override path: make the folder, then download a custom
                    // compose and write it into it.
                    await makeInstallDir();
                    // DECISION: curl gets the serialized URL that was checked, not the
                    // raw string. Node and curl parse a backslash before "@" differently,
                    // so the raw string could name another host than the one allowed.
                    const body = await curlOverride(new URL(compose_url).href).catch((err) => {
                        if (err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
                            throw safeError(`Failed to download compose file: it is larger than ${MAX_OVERRIDE_BYTES} bytes, so nothing was written`, err);
                        }
                        throw safeError('Failed to download compose file', err);
                    });
                    await inInstallDir(() => writeCompose(body));
                    source = 'compose_url';
                } else {
                    // Default path: download the release compose and its .env
                    // into a temporary folder and check them there. Only when
                    // every check passes is the install folder made and written,
                    // so a stop leaves it exactly as it was.
                    const portLines = `UI_PORT=${ui_port}\nS3_PORT=${s3_port}\nBIND_ADDRESS=${bindPrefix}\n`;
                    const { composeText, fetchedEnv } = await stageReleaseFiles(bindAddress);
                    await makeInstallDir();
                    // The .env first: a stop after it leaves the owner's settings in both places.
                    const envText = withPortLines(fetchedEnv, portLines);
                    await inInstallDir(() => saveIfReplaced(envPath, oldEnv, envText));
                    await inInstallDir(() => writeCompose(desktopMounts ? withDockerDesktopMounts(composeText) : composeText));
                    // The .env holds webhook/SMTP secrets: owner-only. The mode on
                    // writeFile covers a new file; chmod covers one that existed.
                    await inInstallDir(() => fsp.writeFile(envPath, envText, { mode: ENV_FILE_MODE }));
                    await inInstallDir(() => fsp.chmod(envPath, ENV_FILE_MODE));
                    source = 'channel';
                }

                // Run docker compose up -d. cwd + env so ${UI_PORT}/${S3_PORT}
                // interpolation and the ./data bind resolve in the install dir,
                // regardless of where the MCP process was launched.
                // The .env written above owns COMPOSE_PROFILES, aliased to RELAYER_AUDIT_MODE.
                // Compose lets the process environment beat .env, so an inherited value
                // would leave the audit sink on with no sidecars to tail and rotate it.
                // compose_url writes no .env, so there the caller's value stands.
                const { COMPOSE_PROFILES: _inheritedProfiles, ...withoutProfiles } = process.env;
                await docker.composeUp(composePath, {
                    cwd: installDir,
                    env: { ...(compose_url ? process.env : withoutProfiles), UI_PORT: String(ui_port), S3_PORT: String(s3_port), BIND_ADDRESS: bindPrefix },
                }).catch((err) => {
                    throw err.killed ? safeError(advice.timeLimit, err) : err;
                });

                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: true,
                            message: 'XNS Relayer containers are starting. Use check_relayer_health to monitor when all services are ready.' + savedSentence(saved, `then run docker compose -f "${composePath}" up -d`),
                            compose_path: composePath,
                            install_path: installDir,
                            source,
                            docker_desktop_mounts: desktopMounts,
                            compose_host: composeCheck ? composeCheck.host : new URL(channelComposeUrl).host,
                            // D5/W5: state the binding at install time, out-of-band, so a
                            // refused connection is explainable later. Two statements, never
                            // merged (PRD §7): `composed_from` is what this installer asserts
                            // it composed; `reachability` is only CONFIGURED — this process
                            // cannot verify the host actually published it, so it says so and
                            // points at `docker port` (the host-side source of truth) instead
                            // of guessing.
                            // The container ports are known only for the channel compose
                            // this installer fetches. A caller-supplied compose_url may
                            // remap them, and this process never reads that file — so it
                            // says null rather than restating 8888/9000 it cannot stand
                            // behind (correct-or-absent, same rule as the port readout).
                            binding: {
                                bind_address: bindAddress || '0.0.0.0 (all interfaces)',
                                bind_address_applied: bindAddressApplied(source, bindAddress),
                                ...(bindAddress !== bind_address && { bind_address_from: `the .env that was in ${installDir}; pass bind_address 0.0.0.0 to open the ports on all interfaces` }),
                                ui: { host_port: ui_port, container_port: compose_url ? null : 8888 },
                                s3: { host_port: s3_port, container_port: compose_url ? null : 9000 },
                                composed_from: compose_url
                                    ? `UI_PORT=${ui_port}, S3_PORT=${s3_port}, BIND_ADDRESS=${bindPrefix} passed to docker compose (no .env written on the compose_url override path)`
                                    : `UI_PORT=${ui_port}, S3_PORT=${s3_port}, BIND_ADDRESS=${bindPrefix} written to ${envPath}`,
                                reachability: 'configured — not verified from this process; run `docker port xns-relayer` on the host to see actual Docker publication',
                            },
                            tls: {
                                ui_tls_enabled: { requested: ui_tls_enabled, effective: false, note: ui_tls_enabled ? 'Accepted but not wired in this version — no effect until a future release ships the TLS listener.' : 'Off (HTTP only).' },
                                s3_tls_enabled: { requested: s3_tls_enabled, effective: false, note: s3_tls_enabled ? 'Accepted but not wired in this version — no effect until a future release ships the TLS listener.' : 'Off (HTTP only).' },
                            },
                        }, null, 2),
                    }],
                };
            } catch (err) {
                console.error(`[install_relayer] ${err.message}${err.cause ? `: ${err.cause.message}` : ''}`);
                return errorResponse(`Relayer installation failed: ${failureReason(err, { ports: { ui_port, s3_port }, bindAddress, composePath }, advice)}${savedSentence(saved, 'once the install works')}`);
            }
        },
    );
};
