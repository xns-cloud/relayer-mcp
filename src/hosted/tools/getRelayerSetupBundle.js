'use strict';

const { z } = require('zod');
const { jsonResult, READ_ONLY_CLOSED } = require('./results');

const TITLE = 'Get Relayer setup guide';

// The commands live on these pages, for the person to read and run. This tool never returns one:
// a command in a tool's answer is a command the assistant could run without anyone reading it.
const LOCAL_GUIDE = { label: 'Open the setup guide', url: 'https://xns.tech/docs/getting-started' };
const CLOUD_GUIDE = { label: 'Open the cloud server guide', url: 'https://github.com/xns-cloud/relayer-quickstart#run-on-a-cloud-server' };

// The console asks an account with no free tier for a card when it claims a Relayer.
const CLAIM = 'sign in with your XNS account and claim the Relayer. XNS Flow asks for a card at this step; a new XNS Hold account starts without one.';

const CLOSE_PORTS = 'close ports 8888 and 9000 in your provider\'s firewall. Docker opens ports past the server\'s own firewall.';

// Both use port 8888, so with one already running here localhost opens the wrong dashboard.
const STOP_LOCAL = 'If a Relayer is running on your own computer, stop it first.';

// Cloudflare's proxy does not carry port 9443, so the record has to point straight at the server.
const DNS_ONLY = 'On Cloudflare, set the record to DNS only.';
const CERTIFICATE = 'Then set the domain up on the dashboard\'s Certificates page (automatic for a domain on Cloudflare, or upload your own certificate) and open port 9443.';
const ADD_HTTPS = `point a domain you own at that machine with a DNS A record. ${DNS_ONLY} ${CERTIFICATE} The address is then https://<your domain>:9443.`;

// The S3 port answers only once the Relayer is claimed, so the claim comes before the address.
const GUIDES = {
    local: {
        guide: LOCAL_GUIDE,
        about: 'For Ubuntu, Debian, Mac, Windows and other Linux. On Ubuntu 24.04 or Debian 12 it is one line to paste, signed in as your own user, not root. On everything else the guide has you install Docker, then gives you the files.',
        before: `On a server with a public address, first ${CLOSE_PORTS}`,
        nextSteps: [
            `Open http://localhost:8888 (for a server on your own network, use its address in place of localhost), ${CLAIM}`,
            `For a server with a public address, keep ports 8888 and 9000 closed and open the dashboard over SSH. ${STOP_LOCAL} The cloud server guide shows how: ${CLOUD_GUIDE.url}`,
            'Your S3 address is then http://localhost:9000 on that machine, and http://<its address>:9000 from others on your network. Create an access key in the dashboard and connect your tools.',
            `For https, ${ADD_HTTPS}`,
        ],
    },
    cloud: {
        guide: CLOUD_GUIDE,
        about: 'For a new Ubuntu 24.04 server at any cloud provider. The guide has a setup file to paste into the server\'s user-data field when you create it, and Terraform examples for Hetzner, DigitalOcean, AWS and Google Cloud.',
        before: `Before you create the server, ${CLOSE_PORTS} Want an https S3 address from the start? Have a domain you own ready; the guide shows where it goes.`,
        nextSteps: [
            'In your provider\'s firewall, open port 22 to your own address, and ports 80 and 443 to everyone if you set a domain. Keep the other ports closed.',
            `If you set a domain, add a DNS A record that points it to the server's address. ${DNS_ONLY}`,
            `Give the server a few minutes to install. ${STOP_LOCAL} Then open the dashboard over SSH, as the guide shows, ${CLAIM}`,
            'If the dashboard does not open, the guide shows where to read the install log.',
            'With a domain, your S3 address is https://<your domain>. Without one, it is http://localhost:9000 on the server itself.',
            `To add https later, ${ADD_HTTPS}`,
            'Create an access key in the dashboard and connect your tools.',
        ],
    },
};

/**
 * Tool: get_relayer_setup_bundle. Returns the link to the published setup guide for the chosen
 * kind of machine, with what to know before and after. It installs, runs and contacts nothing,
 * and its answer holds no commands or scripts.
 */
module.exports = function registerGetRelayerSetupBundle(server) {
    server.registerTool(
        'get_relayer_setup_bundle',
        {
            title: TITLE,
            description: 'Get the setup guide for an XNS Relayer: a link to the published steps, what to do before them, and what comes after. target "cloud" is for a new Ubuntu 24.04 cloud server; target "local" is for a computer or server you already have (Ubuntu or Debian, Mac, Windows, other Linux). The person follows the guide themselves. This tool returns no commands and installs nothing.',
            inputSchema: {
                target: z.enum(['cloud', 'local']).describe('"cloud" for a new Ubuntu 24.04 cloud server, "local" for a computer or server you already have.'),
            },
            annotations: { ...READ_ONLY_CLOSED, title: TITLE },
        },
        async ({ target }) => {
            const answer = { target, ...GUIDES[target] };
            // The page shows the same steps when a person asks for them.
            return { ...jsonResult(answer), structuredContent: answer };
        }
    );
};
