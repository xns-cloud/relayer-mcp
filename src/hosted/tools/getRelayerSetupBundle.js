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

const NEXT_STEPS = [
    'Open the Relayer dashboard on port 8888 of the machine.',
    'Sign in with your XNS account and claim the Relayer.',
    'Turn on https from the dashboard\'s Certificates page if you want to reach the S3 API from outside the machine.',
    'Then run diagnose_relayer_endpoint on its https address to check it.',
];

function localSteps() {
    return [
        'Install Docker Engine with the compose plugin.',
        'mkdir -p ~/xns-relayer && cd ~/xns-relayer',
        `curl -fsSL -o docker-compose.yml ${RELEASE_COMPOSE_URL}`,
        `curl -fsSL -o .env ${RELEASE_ENV_URL}`,
        'chmod 600 .env',
        'docker compose up -d',
        'Wait a minute, then open http://localhost:8888 (dashboard). The S3 API answers on port 9000.',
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
            description: 'Get ready-to-paste setup text for an XNS Relayer. target "cloud" returns cloud-init user-data for a fresh Ubuntu 24.04 server; target "local" returns the docker compose steps for a machine you already have. Nothing is installed or contacted; you run it yourself.',
            inputSchema: {
                target: z.enum(['cloud', 'local']).describe('"cloud" for a new Ubuntu 24.04 cloud server, "local" for a machine with Docker.'),
            },
            annotations: { ...READ_ONLY_CLOSED, title: 'Get Relayer setup bundle' },
        },
        async ({ target }) => {
            const bundle = target === 'cloud'
                ? {
                    target,
                    format: 'cloud-init user-data (paste into the server\'s user-data field)',
                    userData: cloudInit,
                    nextSteps: NEXT_STEPS,
                }
                : { target, steps: localSteps(), nextSteps: NEXT_STEPS };
            // The page shows the same steps when a person asks to do it themselves.
            return { ...jsonResult(bundle), structuredContent: bundle };
        }
    );
};

module.exports.CLOUD_INIT_FILE = CLOUD_INIT_FILE;
module.exports.loadCloudInit = loadCloudInit;
