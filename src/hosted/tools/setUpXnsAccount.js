'use strict';

const { z } = require('zod');
const { AccountServiceError } = require('../consoleClient');
const { jsonResult, failureResult, ACCOUNT_SETUP } = require('./results');
const { shapeAccount, UNEXPECTED_ANSWER } = require('./accountShape');
const { loadData } = require('./estimateStorageCost');
const { chained } = require('./getRelayerSetupBundle');
const { PAGE_META } = require('../concierge');

const TOOL_NAME = 'set_up_xns_account';
const TITLE = 'Set up XNS account';

const ACCOUNT_SETUP_PATH = '/api/mcp/account-setup';
const DEMO_URL = 'https://xns.tech/demo';
const CLI_RELEASE_URL = 'https://releases.xns.tech/xns-cli/release';

// In the order they are recommended: agents need a Relayer that stays on.
const RELAYER_OPTIONS = [
    {
        id: 'new_cloud_server',
        where: 'A new cloud server.',
        needs: 'A new Ubuntu 24.04 server from your cloud provider. You paste one block of text when you create it. Add a domain you own for an https address.',
        fits: 'Agents and pipelines. It stays on, and with a domain they reach it over https from anywhere.',
        setupTarget: 'cloud',
    },
    {
        id: 'existing_server',
        where: 'A server or always-on machine you already have.',
        needs: 'One command on Ubuntu or Debian; Docker on anything else.',
        fits: 'Agents, apps and backup tools on your own network.',
        setupTarget: 'local',
    },
    {
        id: 'this_computer',
        where: 'The computer you are working on.',
        needs: 'Mac, Windows or Linux. The steps cover Docker too.',
        fits: 'Trying XNS, or apps that run on the same machine.',
        setupTarget: 'local',
    },
];

function unixCli(system, platform) {
    return {
        system,
        commands: chained([
            `curl -fL -o xns ${CLI_RELEASE_URL}/${platform}/xns`,
            // install makes root the owner, so only root can change the program later.
            'sudo mkdir -p /usr/local/bin && sudo install -m 755 xns /usr/local/bin/xns && rm xns',
        ]),
    };
}

const CLI_INSTALL = [
    unixCli('Linux', 'linux-amd64'),
    unixCli('Linux on ARM', 'linux-arm64'),
    unixCli('Mac with Apple silicon', 'darwin-arm64'),
    unixCli('Mac with Intel', 'darwin-amd64'),
    // Windows keeps this folder on every user's PATH, so xns runs from anywhere.
    { system: 'Windows (PowerShell)', commands: [
        `curl.exe -fL -o "$env:TEMP\\xns.exe" ${CLI_RELEASE_URL}/windows-amd64/xns.exe`,
        'if ($?) { move -Force "$env:TEMP\\xns.exe" "$env:LOCALAPPDATA\\Microsoft\\WindowsApps\\xns.exe" }',
    ] },
];

// Every new account that starts on XNS Hold gets this (Ken, 2026-12-22, and the console's
// sign-up promotion). It is not in pricing.json, so it is said here.
const HOLD_START = 'New accounts start with 100 GB free for 90 days, no card needed';
// The console's own words for how it counts the free storage (Home.vue, AccountCharges.vue).
const FREE_COUNTED = 'The free 100 GB is counted as network storage (your data plus redundancy)';

// Plan names, prices and terms come from the same copy of pricing.json the cost tool reads, so
// the two tools cannot disagree.
function planFrom(id, entry) {
    const spec = entry.priceSpecification;
    const plan = {
        id,
        name: entry.name,
        price: `$${spec.price} per ${spec.unitText}`,
        terms: entry.terms,
        fits: entry.best_for,
    };
    if (entry.fair_use) plan.fairUse = entry.fair_use;
    if (entry.sign_up_url) plan.signUp = entry.sign_up_url;
    return plan;
}

function plansFrom(pricing) {
    const hold = planFrom('six', pricing.six_dollar_plan);
    const price = String(pricing.six_dollar_plan.priceSpecification.price).replace(/\.00$/, '');
    return [planFrom('twelve', pricing.twelve_dollar_plan), {
        ...hold,
        start: `${HOLD_START}. After that, add a card and pay $${price} per TB a month`,
        terms: [...hold.terms, FREE_COUNTED],
    }];
}

function relayerStep(location) {
    const options = location ? RELAYER_OPTIONS.filter((option) => option.id === location) : RELAYER_OPTIONS;
    return {
        title: 'Run a Relayer',
        why: 'The Relayer is a gateway you run, and it is your S3 address. Your files go from it straight to the storage network. XNS runs no gateway that holds your files or your storage keys.',
        options,
        how: 'get_relayer_setup_bundle returns the ready-to-paste setup: pass the setupTarget of the option you pick as its target.',
        after: 'Open the Relayer dashboard on port 8888 of that machine (over SSH when it has a public address; the setup text has the command), sign in with your XNS account and claim the Relayer.',
    };
}

const CREATED = 'A new XNS storage account was created for this sign-in.';
const CREATED_UNREAD = `${CREATED} Its plan and charges could not be read yet; get_account_status shows them.`;
const ALREADY_THERE = 'This sign-in already had an XNS storage account. Nothing was changed, and the account keeps its plan.';

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The account service lists the caller's accounts. The one answer it gives with an empty list is
// an account it just created and could not read back yet.
function isSetupAnswer(data) {
    if (!isObject(data) || !Array.isArray(data.accounts) || !data.accounts.every(isObject)) return false;
    return data.accounts.length > 0 || data.created === true;
}

function accountReport(data, consoleUrl) {
    const created = data.created === true;
    let summary = ALREADY_THERE;
    if (created) summary = data.accounts.length > 0 ? CREATED : CREATED_UNREAD;
    return {
        created,
        summary,
        accounts: data.accounts.map(shapeAccount),
        console: consoleUrl,
        manage: `Billing and payment details are in the XNS console: ${consoleUrl}. To change plan, open a support ticket there.`,
    };
}

function buildSteps(location) {
    return [
        {
            title: 'See how it works',
            text: 'A walk-through of XNS in the browser.',
            link: DEMO_URL,
        },
        relayerStep(location),
        {
            title: 'Connect your tools',
            keys: 'In the Relayer dashboard: Identity & Access, Users, Create User. The access key and secret key are shown once.',
            cli: {
                what: 'xns is the XNS command-line tool: copy, list, sync and remove objects, and make share links.',
                download: `${CLI_RELEASE_URL}/<platform>/xns (xns.exe on Windows), with a .sha256 checksum file beside it.`,
                install: CLI_INSTALL,
                signIn: 'Put your access key in place of YOUR_ACCESS_KEY. With a domain, put your https address in place of http://localhost:9000. It asks for the secret key next.',
                firstCommands: [
                    'xns auth login --endpoint http://localhost:9000 --access-key YOUR_ACCESS_KEY',
                    'xns mb s3://my-bucket',
                    'echo "Hello from XNS" > hello.txt',
                    'xns cp ./hello.txt s3://my-bucket/',
                    'xns ls s3://my-bucket/',
                ],
            },
            address: 'http://localhost:9000 is the address on the Relayer\'s own machine, and on your computer while the SSH connection from the setup steps is open. From others on the same network, use http://<its address>:9000. With a domain, use your https address.',
            otherApps: 'Any S3 tool works with the same address and keys: boto3, the AWS SDKs and CLI, and rclone.',
        },
    ];
}

/**
 * Tool: set_up_xns_account. Behind sign-in: a person with no XNS sign-in registers on the sign-in
 * page the client opens, and the first call then creates their storage account on the chosen
 * plan. The answer carries the account, the current notices and the steps to a working S3
 * address. It installs nothing and never changes an account that already exists.
 */
module.exports = function registerSetUpXnsAccount(server, options = {}) {
    const { pricing } = loadData(options.dataDir);
    const plans = plansFrom(pricing);
    const { consoleClient, messages, consoleUrl, offerSetup = false } = options;

    server.registerTool(
        TOOL_NAME,
        {
            title: TITLE,
            description: 'Create the signed-in user\'s XNS storage account on the chosen plan if they do not have one yet, then return the account and the steps to start using it: the ways to run a Relayer (the gateway that is your S3 address) with what each needs, and how to connect the xns command-line tool and other S3 apps. A person new to XNS registers on the XNS sign-in page first. An account that already exists is returned unchanged. Installs nothing.',
            inputSchema: {
                plan: z.enum(['six', 'twelve']).optional().describe('The plan a new account starts on: "twelve" (XNS Flow, with unlimited downloads) or "six" (XNS Hold). Leave out to use the plan picked at sign-up, or XNS Hold when none was picked. An existing account keeps its plan.'),
                relayerLocation: z.enum(RELAYER_OPTIONS.map((option) => option.id)).optional().describe('Where the Relayer will run. For agents, suggest a server that stays on. Leave out to get every option.'),
            },
            annotations: { ...ACCOUNT_SETUP, title: TITLE },
            _meta: PAGE_META,
        },
        async ({ plan, relayerLocation }, extra) => {
            try {
                const data = await consoleClient.postJson(ACCOUNT_SETUP_PATH, extra.authInfo.token, plan ? { plan } : {});
                if (!isSetupAnswer(data)) throw new AccountServiceError(UNEXPECTED_ANSWER, 200);
                const account = accountReport(data, consoleUrl);
                const answer = {
                    account,
                    messages: messages.current({ newAccount: account.created }),
                    plans,
                    unit: pricing.tb_basis,
                    pricingVersion: pricing.version,
                    steps: buildSteps(relayerLocation).map((step, index) => ({ step: index + 1, ...step })),
                    later: 'get_account_status shows the plan and charges, and list_my_relayers shows the Relayers claimed by this account.',
                };
                // The page reads the same answer, plus whether to show the "set it up for me" buttons.
                return { ...jsonResult(answer), structuredContent: { ...answer, view: 'setup', offerSetup } };
            } catch (err) {
                if (err instanceof AccountServiceError) return failureResult(err.message);
                throw err;
            }
        }
    );
};

module.exports.plansFrom = plansFrom;
module.exports.DEMO_URL = DEMO_URL;
