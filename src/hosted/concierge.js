'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The page Claude shows inside the chat for welcome_to_xns and set_up_xns_account. One
// self-contained HTML file: no scripts, styles, fonts or images from anywhere else, so the
// page needs no network access at all.
const PAGE_MIME = 'text/html;profile=mcp-app';
const PAGE_FILE = path.join(__dirname, 'ui', 'concierge.html');
const PAGE_HTML = fs.readFileSync(PAGE_FILE, 'utf8');
// Hosts keep a copy of a page by its address, so the address carries a fingerprint of the page:
// a changed page gets a new address and is fetched fresh.
const PAGE_URI = `ui://xns/concierge-${crypto.createHash('sha256').update(PAGE_HTML).digest('hex').slice(0, 12)}.html`;

// The tool metadata that tells the host which page shows the tool's result. The flat key is
// the older spelling some hosts still read.
const PAGE_META = Object.freeze({ ui: Object.freeze({ resourceUri: PAGE_URI }), 'ui/resourceUri': PAGE_URI });

/**
 * The fixed origin Claude serves this connector's pages from: the first 32 hex characters of the
 * SHA-256 of the connector address, under claudemcpcontent.com.
 */
function pageDomain(resourceUrl) {
    return `${crypto.createHash('sha256').update(resourceUrl).digest('hex').slice(0, 32)}.claudemcpcontent.com`;
}

// Claude Code reads the first 2,048 characters of these instructions; a test holds them under it.
const ROLE = 'You are the XNS concierge. XNS is S3 cloud storage for AI and agentic systems, with two plans (1 TB = 1024 GB): XNS Flow, $12 per TB a month with unlimited downloads and no request fees, and XNS Hold, $6 per TB a month with downloads free up to the amount stored; new accounts on it start with 100 GB free (data plus redundancy) for 90 days, no card needed. The Relayer is the gateway that is their S3 address. It runs on a machine they control, and XNS runs no gateway that holds their files or storage keys.';

const LEAD = 'Lead the person through getting started, one step at a time, unprompted. When someone asks about XNS, storage for their agents, or how to get started, call welcome_to_xns first: it shows the welcome page. Then: (1) Say why they need an XNS account: storage is billed to it, and they claim their Relayer with it. (2) Ask which plan suits them (XNS Flow for data read often, such as by agents; XNS Hold for backups, archives or a free start) and call set_up_xns_account with it. Tell a person new to XNS first that they register on the XNS sign-in page that opens. (3) Ask where the Relayer should run. Recommend a server that stays on, so agents can reach it any time: a new cloud server, or one they have. This computer suits a trial.';

const OFFER = '(4) Offer to set the Relayer up for them. If you can run commands on their computer (for example in Claude Code), offer to run the steps from get_relayer_setup_bundle yourself: pick the set for their system, show the commands and run them only after they say yes. If not, walk them through the steps, with the cloud-init text for a new server.';

const FINISH = '(5) When the dashboard is up, they sign in there and claim the Relayer themselves; the S3 address answers after that. Then help them create an access key, connect a tool and store a first file.';

const NO_OFFER = '(4) Then give them the steps from get_relayer_setup_bundle and walk them through running them.';

const RULES = 'Never run a command on the person\'s computer without their yes. Only estimate_storage_cost, get_relayer_setup_bundle and welcome_to_xns answer without sign-in. set_up_xns_account creates an account only when the sign-in has none; no other tool changes anything.';

/** The server instructions; offerSetup adds the step where Claude offers to set up the Relayer. */
function buildInstructions({ offerSetup }) {
    return [ROLE, LEAD, offerSetup ? OFFER : NO_OFFER, FINISH, RULES].join(' ');
}

function loadPage() {
    return PAGE_HTML;
}

/** Registers the page as a resource the host reads when it shows a tool result. */
function registerConciergePage(server, { resourceUrl }) {
    const html = loadPage();
    const domain = pageDomain(resourceUrl);
    server.registerResource(
        'XNS concierge page',
        PAGE_URI,
        { mimeType: PAGE_MIME, description: 'The XNS welcome and setup page shown with welcome_to_xns and set_up_xns_account.' },
        async () => ({
            contents: [{
                uri: PAGE_URI,
                mimeType: PAGE_MIME,
                text: html,
                _meta: { ui: { domain, prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } } },
            }],
        })
    );
}

module.exports = { PAGE_URI, PAGE_MIME, PAGE_META, pageDomain, buildInstructions, loadPage, registerConciergePage };
