'use strict';

const { z } = require('zod');
const { jsonResult, READ_ONLY_CLOSED } = require('./results');
const { START_PAGE_URL, ROOT_LOGIN } = require('./setUpXnsAccount');

const TITLE = 'Get Relayer setup guide';

// The commands live on this page, for the person to read and run. This tool never returns one:
// a command in a tool's answer is a command the assistant could run without anyone reading it.
const LABEL = 'Open the start page';
const LOCAL_GUIDE = { label: LABEL, url: START_PAGE_URL };
const CLOUD_GUIDE = { label: LABEL, url: `${START_PAGE_URL}#linux-server` };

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
        about: 'The page has a tab each for Claude Code, Claude Desktop on Mac and Windows, other MCP clients, and a Linux server. In the first three your assistant installs the Relayer, once Docker runs on the machine. On Ubuntu 24.04 or Debian 12 it is one line to paste, signed in as your own user, not root.',
        before: `On a server with a public address, first ${CLOSE_PORTS}`,
        nextSteps: [
            `Open http://localhost:8888 (for a server on your own network, use its address in place of localhost), ${CLAIM}`,
            `For a server with a public address, keep ports 8888 and 9000 closed and open the dashboard over SSH. ${STOP_LOCAL} The page's Linux server tab links the steps: ${CLOUD_GUIDE.url}`,
            'Your S3 address is then http://localhost:9000 on that machine, and http://<its address>:9000 from others on your network. Create an access key in the dashboard and connect your tools.',
            `For https, ${ADD_HTTPS}`,
        ],
    },
    cloud: {
        guide: CLOUD_GUIDE,
        about: `For a new Ubuntu 24.04 server at any cloud provider. Create the server, then paste one line from the page's Linux server tab, signed in as your own user, not root. ${ROOT_LOGIN}`,
        before: `Before you create the server, ${CLOSE_PORTS} For an https S3 address, have a domain you own ready.`,
        nextSteps: [
            `In your provider's firewall, open port 22 to your own address. Keep the other ports closed. If you put a domain in the setup file, open ports 80 and 443 to everyone too, and point the domain at the server with a DNS A record. ${DNS_ONLY}`,
            'Give the server a few minutes to install the Relayer.',
            `${STOP_LOCAL} Then open the dashboard over SSH, with the steps the page's Linux server tab links, ${CLAIM}`,
            'Your S3 address is then https://<your domain> if the setup file has one. If not, it is http://localhost:9000 on the server itself.',
            `Without a domain in the setup file, for https, ${ADD_HTTPS}`,
            'Create an access key in the dashboard and connect your tools.',
        ],
    },
};

/**
 * Tool: get_relayer_setup_bundle. Returns the link to the start page, opened at the steps for
 * the chosen kind of machine, with what to know before and after. It installs, runs and contacts nothing,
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
