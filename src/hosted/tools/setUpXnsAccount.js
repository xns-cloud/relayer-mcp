'use strict';

const { z } = require('zod');
const { jsonResult, READ_ONLY_CLOSED } = require('./results');
const { loadData } = require('./estimateStorageCost');

const TOOL_NAME = 'set_up_xns_account';
const TITLE = 'Set up XNS account';

const DEMO_URL = 'https://xns.tech/demo';
const CLI_RELEASE_URL = 'https://releases.xns.tech/xns-cli/release';

const RELAYER_OPTIONS = [
    {
        id: 'this_computer',
        where: 'The computer you are working on.',
        needs: 'Docker Engine with the compose plugin.',
        fits: 'Trying XNS, or apps that run on the same machine.',
        setupTarget: 'local',
    },
    {
        id: 'existing_server',
        where: 'A server or always-on machine you already have.',
        needs: 'Docker Engine with the compose plugin.',
        fits: 'Backup tools and apps on your own network.',
        setupTarget: 'local',
    },
    {
        id: 'new_cloud_server',
        where: 'A new cloud server.',
        needs: 'A fresh Ubuntu 24.04 server that accepts cloud-init user-data.',
        fits: 'Agents and pipelines that run in the cloud and need an https S3 address.',
        setupTarget: 'cloud',
    },
];

const CLI_PLATFORMS = ['linux-amd64', 'linux-arm64', 'darwin-amd64', 'darwin-arm64', 'windows-amd64'];

// Plan names, prices, terms and sign-up links come from the same copy of pricing.json the cost
// tool reads, so the two tools cannot disagree.
function planFrom(id, entry) {
    const spec = entry.priceSpecification;
    const plan = {
        id,
        name: entry.name,
        price: `$${spec.price} per ${spec.unitText}`,
        terms: entry.terms,
        fits: entry.best_for,
        signUpUrl: entry.sign_up_url,
    };
    if (entry.fair_use) plan.fairUse = entry.fair_use;
    return plan;
}

function plansFrom(pricing) {
    return [planFrom('six', pricing.six_dollar_plan), planFrom('twelve', pricing.twelve_dollar_plan)];
}

function relayerStep(location) {
    const options = location ? RELAYER_OPTIONS.filter((option) => option.id === location) : RELAYER_OPTIONS;
    return {
        title: 'Run a Relayer',
        why: 'The Relayer is a gateway you run, and it is your S3 address. Your files go from it straight to the storage network. XNS runs no gateway that holds your files or your storage keys.',
        options,
        how: 'get_relayer_setup_bundle returns the ready-to-paste setup for the setupTarget of the option you pick.',
        after: 'Open the Relayer dashboard on port 8888 of that machine, sign in with your XNS account and claim the Relayer.',
    };
}

function buildSteps(plans, planId, location) {
    const chosen = plans.find((entry) => entry.id === planId);
    return [
        {
            title: 'See how it works',
            text: 'A walk-through of XNS in the browser. No account is needed.',
            link: DEMO_URL,
        },
        {
            title: 'Create your account',
            text: chosen
                ? `Open the link, sign up and confirm the email XNS sends you. The account starts on the ${chosen.name}.`
                : 'Pick a plan, open its signUpUrl, sign up and confirm the email XNS sends you.',
            link: chosen ? chosen.signUpUrl : null,
        },
        relayerStep(location),
        {
            title: 'Connect your tools',
            keys: 'In the Relayer dashboard: Identity & Access, Users, Create User. The access key and secret key are shown once.',
            cli: {
                what: 'xns is the XNS command-line tool: copy, list, sync and remove objects, and make share links.',
                download: `${CLI_RELEASE_URL}/<platform>/xns (xns.exe on Windows), with a .sha256 checksum file beside it.`,
                platforms: CLI_PLATFORMS,
                firstCommands: [
                    'xns auth login --endpoint <your Relayer address> --access-key <your access key>',
                    'xns mb s3://my-bucket',
                    'xns cp ./file.txt s3://my-bucket/',
                    'xns ls s3://my-bucket/',
                ],
            },
            otherApps: 'Any S3 tool works with the same address and keys: boto3, the AWS SDKs and CLI, and rclone.',
        },
    ];
}

/**
 * Tool: set_up_xns_account. Answers without sign-in, for a person who has no account yet.
 * Returns text and links only; it creates, installs and contacts nothing.
 */
module.exports = function registerSetUpXnsAccount(server, options = {}) {
    const { pricing } = loadData(options.dataDir);
    const plans = plansFrom(pricing);

    server.registerTool(
        TOOL_NAME,
        {
            title: TITLE,
            description: 'Get the steps to start using XNS storage from nothing: the link to create an XNS account on the chosen plan, the ways to run a Relayer (the gateway that is your S3 address) with what each needs, and how to connect the xns command-line tool and other S3 apps. Works without sign-in. Returns text and links only; it creates and installs nothing.',
            inputSchema: {
                plan: z.enum(['six', 'twelve']).optional().describe('The plan the account starts on: "six" (the $6 plan) or "twelve" (the $12 plan, with unlimited downloads). Leave out to get both.'),
                relayerLocation: z.enum(RELAYER_OPTIONS.map((option) => option.id)).optional().describe('Where the Relayer will run. Leave out to get every option.'),
            },
            annotations: { ...READ_ONLY_CLOSED, title: TITLE },
        },
        async ({ plan, relayerLocation }) => jsonResult({
            plans,
            unit: pricing.tb_basis,
            pricingVersion: pricing.version,
            steps: buildSteps(plans, plan, relayerLocation).map((step, index) => ({ step: index + 1, ...step })),
            afterSignUp: 'Once the account exists, sign in to this connector: get_account_status shows its plan and charges, and list_my_relayers shows its Relayers.',
        })
    );
};

module.exports.TOOL_NAME = TOOL_NAME;
