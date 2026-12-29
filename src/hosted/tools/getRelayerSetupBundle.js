'use strict';

const fs = require('fs');
const path = require('path');
const { z } = require('zod');
const { jsonResult, READ_ONLY_CLOSED } = require('./results');

const DATA_DIR = path.join(__dirname, '..', 'data');
const CLOUD_INIT_FILE = 'cloud-init.yaml';

// The same release files the local install_relayer tool downloads.
const RELEASE_COMPOSE_URL = 'https://releases.xns.tech/relayer/release/docker-compose.yml';
const RELEASE_ENV_URL = 'https://releases.xns.tech/relayer/release/.env';

// One container and no folders of the host mounted. The release file above mounts / and /mnt with
// rslave propagation, which Docker Desktop can refuse, so Mac and Windows get this one.
const QUICKSTART_COMPOSE_URL = 'https://raw.githubusercontent.com/xns-cloud/relayer-quickstart/main/docker-compose.yml';
const INSTALL_SCRIPT_URL = 'https://releases.xns.tech/relayer/install.sh';
const DOCKER_URL = 'https://docs.docker.com/get-started/get-docker/';

// Reaches a server's dashboard and S3 port over SSH, so neither has to be open to the internet.
// It stops with an error when a Relayer on the person's own computer already holds the ports.
const TUNNEL = 'ssh -o ExitOnForwardFailure=yes -L 8888:localhost:8888 -L 9000:localhost:9000 <user>@<server address>';

// The console asks an account with no free tier for a card when it claims a Relayer.
const CLAIM = 'sign in with your XNS account and claim the Relayer. XNS Flow asks for a card at this step; a new XNS Hold account starts without one.';

const CLOSE_PORTS = 'close ports 8888 and 9000 in your provider\'s firewall. Docker opens ports past the server\'s own firewall.';
const LOCAL_BEFORE = `On a server with a public address, first ${CLOSE_PORTS}`;

// Cloudflare's proxy does not carry port 9443, so the record has to point straight at the server.
const DNS_ONLY = 'On Cloudflare, set the record to DNS only.';
const CERTIFICATE = 'Then set the domain up on the dashboard\'s Certificates page (automatic for a domain on Cloudflare, or upload your own certificate) and open port 9443.';

// The S3 port answers only once the Relayer is claimed, so the claim comes before the address.
const LOCAL_NEXT_STEPS = [
    `Open http://localhost:8888 (for a server on your own network, use its address in place of localhost), ${CLAIM}`,
    `For a server with a public address, keep ports 8888 and 9000 closed. Run ${TUNNEL} on your computer (stop any Relayer running there first), leave it running and open http://localhost:8888 there.`,
    'Your S3 address is then http://localhost:9000 on that machine, and http://<its address>:9000 from others on your network. Create an access key in the dashboard and connect your tools.',
    `For https, point a domain you own at that machine with a DNS record. ${DNS_ONLY} ${CERTIFICATE} The address is then https://<your domain>:9443.`,
];

const CLOUD_NEXT_STEPS = [
    'In your provider\'s firewall, open port 22 to your own address, and ports 80 and 443 to everyone if you set a domain. Keep the other ports closed.',
    `If you set a domain, add a DNS A record that points it to the server's address. ${DNS_ONLY}`,
    `Give the server a few minutes to install. Then run ${TUNNEL} on your computer (stop any Relayer running there first), leave it running, open http://localhost:8888, ${CLAIM}`,
    'If the dashboard does not open, see how the install went on the server: sudo tail -n 50 /var/log/cloud-init-output.log',
    'With a domain, your S3 address is https://<your domain>. Without one, it is http://localhost:9000, on the server itself and on your computer while that SSH connection is open.',
    `To add https later, point a domain you own at the server with a DNS A record. ${DNS_ONLY} ${CERTIFICATE} The address is then https://<your domain>:9443.`,
    'Create an access key in the dashboard and connect your tools.',
];

const CLOUD_BEFORE = `Before you create the server, ${CLOSE_PORTS} Want an https S3 address from the start? Replace __RELAYER_DOMAIN__ in the text with a domain you own, in lower case and without https://, for example s3.example.com. Otherwise paste the text as it is.`;

// Bash and zsh read on after a trailing &&, so a pasted block stops at the first line that fails.
function chained(commands) {
    return commands.map((command, i) => (i < commands.length - 1 ? `${command} &&` : command));
}

// Downloads beside the target, so a cut-off download never replaces a working file.
function download(file, url) {
    return `curl -fsSL -o ${file}.new ${url} && mv ${file}.new ${file}`;
}

// One entry per kind of machine. A whole block can be pasted at once; anything a person reads or
// clicks is in intro or link.
function localWays() {
    return [
        {
            system: 'Ubuntu 24.04 or Debian 12',
            intro: 'One command, run as your own user with sudo. Signed in as root? Switch to a user first: apt-get update && apt-get install -y sudo curl && { id xns || adduser xns; } && usermod -aG sudo xns && su - xns. If curl is missing, run sudo apt-get update && sudo apt-get install -y curl. The command installs Docker if it is missing, adds your user to the docker group (which can control the whole machine), starts the Relayer and tells you when the dashboard is up. If you use Claude Code on that machine, it also adds the XNS plugin there, and Node.js 24 if yours is older.',
            // Downloaded first: piped into sh, a failed download would look like a finished install.
            commands: [`curl -fsSL -o ~/install-xns.sh ${INSTALL_SCRIPT_URL} && sh ~/install-xns.sh`],
        },
        {
            system: 'Mac',
            intro: 'Install Docker Desktop and start it, then paste this into Terminal.',
            link: { label: 'Get Docker', url: DOCKER_URL },
            commands: chained([
                'mkdir -p ~/xns-relayer && cd ~/xns-relayer',
                download('docker-compose.yml', QUICKSTART_COMPOSE_URL),
                'docker compose up -d',
            ]),
        },
        {
            system: 'Windows',
            intro: 'Install Docker Desktop and start it, then paste this into PowerShell.',
            link: { label: 'Get Docker', url: DOCKER_URL },
            commands: [
                'mkdir -Force $HOME\\xns-relayer',
                'cd $HOME\\xns-relayer',
                // The full path makes this fail, and nothing start, when the folder could not be made.
                `curl.exe -fsSL -o $HOME\\xns-relayer\\docker-compose.new ${QUICKSTART_COMPOSE_URL}`,
                'if ($?) { move -Force docker-compose.new docker-compose.yml -ErrorAction Stop; docker compose up -d }',
            ],
        },
        {
            system: 'Other Linux',
            intro: 'Install Docker, start it and add your user to the docker group, which can control the whole machine (sudo usermod -aG docker $USER, then log out and back in). Then paste this into a terminal.',
            link: { label: 'Get Docker', url: DOCKER_URL },
            // A second paste keeps the .env, which is where people put their own settings.
            commands: chained([
                'mkdir -p ~/xns-relayer && cd ~/xns-relayer',
                download('docker-compose.yml', RELEASE_COMPOSE_URL),
                `{ [ -f .env ] || { ${download('.env', RELEASE_ENV_URL)}; }; }`,
                'chmod 600 .env',
                'docker compose up -d',
            ]),
        },
    ];
}

const cloudInitCache = new Map();
function loadCloudInit(dataDir = DATA_DIR) {
    if (!cloudInitCache.has(dataDir)) {
        cloudInitCache.set(dataDir, fs.readFileSync(path.join(dataDir, CLOUD_INIT_FILE), 'utf8'));
    }
    return cloudInitCache.get(dataDir);
}

/**
 * Tool: get_relayer_setup_bundle. Returns text to paste; it installs and contacts nothing.
 * The cloud-init text is a copy of the published quickstart template, returned unchanged.
 */
module.exports = function registerGetRelayerSetupBundle(server, options = {}) {
    const cloudInit = loadCloudInit(options.dataDir || DATA_DIR);

    server.registerTool(
        'get_relayer_setup_bundle',
        {
            title: 'Get Relayer setup bundle',
            description: 'Get ready-to-paste setup text for an XNS Relayer. target "cloud" returns cloud-init user-data for a fresh Ubuntu 24.04 server; target "local" returns the commands for a machine you already have, one set per system (Ubuntu or Debian, Mac, Windows, other Linux). This tool installs and contacts nothing itself.',
            inputSchema: {
                target: z.enum(['cloud', 'local']).describe('"cloud" for a new Ubuntu 24.04 cloud server, "local" for a computer or server you already have.'),
            },
            annotations: { ...READ_ONLY_CLOSED, title: 'Get Relayer setup bundle' },
        },
        async ({ target }) => {
            const bundle = target === 'cloud'
                ? {
                    target,
                    format: 'cloud-init user-data (paste into the server\'s user-data field)',
                    before: CLOUD_BEFORE,
                    userData: cloudInit,
                    nextSteps: CLOUD_NEXT_STEPS,
                }
                : { target, before: LOCAL_BEFORE, ways: localWays(), nextSteps: LOCAL_NEXT_STEPS };
            // The page shows the same steps when a person asks to do it themselves.
            return { ...jsonResult(bundle), structuredContent: bundle };
        }
    );
};

module.exports.chained = chained;
module.exports.CLOUD_INIT_FILE = CLOUD_INIT_FILE;
module.exports.loadCloudInit = loadCloudInit;
