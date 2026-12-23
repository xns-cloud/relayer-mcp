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

// The S3 port answers only once the Relayer is claimed, so the claim comes before the address.
const LOCAL_NEXT_STEPS = [
    'Open http://localhost:8888 (on a server, use its address in place of localhost), sign in with your XNS account and claim the Relayer.',
    'Your S3 address is then http://localhost:9000 on that machine, and http://<its address>:9000 from others on your network. Create an access key in the dashboard and connect your tools.',
    'For https, use the dashboard\'s Certificates page. The https address is on port 9443.',
];

const CLOUD_NEXT_STEPS = [
    'In your provider\'s firewall, allow ports 22 and 8888 from your own address. Allow ports 80 and 443 if you set a domain, or port 9443 if you did not.',
    'Give the server a few minutes to install, then open http://<server address>:8888, sign in with your XNS account and claim the Relayer.',
    'With a domain, your S3 address is https://<your domain>. Without one, turn on https on the dashboard\'s Certificates page, and it is https://<server address>:9443.',
    'Create an access key in the dashboard and connect your tools.',
];

const CLOUD_BEFORE = 'Want an https S3 address from the start? Replace __RELAYER_DOMAIN__ in the text with a domain that points to the new server. Otherwise paste it as it is.';

// One entry per kind of machine. Every line of commands runs as it stands, so a whole block can
// be pasted at once; anything a person reads or clicks is in intro or link.
function localWays() {
    return [
        {
            system: 'Ubuntu 24.04 or Debian 12',
            intro: 'One command. It installs Docker if it is missing, starts the Relayer and tells you when the dashboard is up. If you use Claude Code on that machine, it also adds the XNS plugin there, and Node.js 24 if yours is older.',
            commands: [`curl -fsSL ${INSTALL_SCRIPT_URL} | sh`],
        },
        {
            system: 'Mac',
            intro: 'Install Docker Desktop and start it, then paste this into Terminal.',
            link: { label: 'Get Docker', url: DOCKER_URL },
            commands: [
                'mkdir -p ~/xns-relayer && cd ~/xns-relayer',
                `curl -fsSL -o docker-compose.yml ${QUICKSTART_COMPOSE_URL}`,
                'docker compose up -d',
            ],
        },
        {
            system: 'Windows',
            intro: 'Install Docker Desktop and start it, then paste this into PowerShell.',
            link: { label: 'Get Docker', url: DOCKER_URL },
            commands: [
                'mkdir $HOME\\xns-relayer',
                'cd $HOME\\xns-relayer',
                `curl.exe -fsSL -o docker-compose.yml ${QUICKSTART_COMPOSE_URL}`,
                'docker compose up -d',
            ],
        },
        {
            system: 'Other Linux',
            intro: 'Install Docker and start it, then paste this into a terminal.',
            link: { label: 'Get Docker', url: DOCKER_URL },
            commands: [
                'mkdir -p ~/xns-relayer && cd ~/xns-relayer',
                `curl -fsSL -o docker-compose.yml ${RELEASE_COMPOSE_URL}`,
                `curl -fsSL -o .env ${RELEASE_ENV_URL}`,
                'chmod 600 .env',
                'docker compose up -d',
            ],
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
                : { target, ways: localWays(), nextSteps: LOCAL_NEXT_STEPS };
            // The page shows the same steps when a person asks to do it themselves.
            return { ...jsonResult(bundle), structuredContent: bundle };
        }
    );
};

module.exports.CLOUD_INIT_FILE = CLOUD_INIT_FILE;
module.exports.loadCloudInit = loadCloudInit;
