'use strict';

const { READ_ONLY_CLOSED } = require('./results');
const { loadData, comparison } = require('./estimateStorageCost');
const { plansFrom, DEMO_URL } = require('./setUpXnsAccount');
const { PAGE_META } = require('../concierge');

const TOOL_NAME = 'welcome_to_xns';
const TITLE = 'Welcome to XNS';
const TERMS_URL = 'https://xns.tech/tos/';

const REASONS = [
    {
        title: 'Works with what you already use',
        text: 'It is S3. Point boto3, the AWS SDKs and CLI, rclone or your agent at your own address and keys, and keep your code.',
    },
    {
        title: 'Your data stays yours',
        text: 'Your files go through a Relayer you run, your own S3 address, straight to the storage network. XNS runs no gateway that holds your files or your storage keys.',
    },
    {
        title: 'Running in minutes',
        text: 'Set up your account here, then start your Relayer on your computer, a server you have or a new cloud server.',
    },
];

const WHY_ACCOUNT = 'Your XNS account is what your storage is billed to, and you sign in with it to claim your Relayer. Setting it up takes a sign-in and a plan choice; nothing is installed.';

const NEXT = 'Pick a plan to set up your account. People new to XNS register on the XNS sign-in page that opens.';

function planLine(plan) {
    const start = plan.start ? `${plan.start}. ` : '';
    return `- ${plan.name}, ${plan.price}. ${plan.fits}. ${start}${plan.terms.join('; ')}.`;
}

function welcomeText(welcome) {
    const lines = [
        `${welcome.headline} ${welcome.pitch}`,
        `${welcome.comparison.title}:`,
        ...welcome.comparison.rows.map((row) => `- ${row.name}: ${row.price}, ${row.extra}`),
        welcome.comparison.source,
        `Plans (${welcome.unit.replace(/\.$/, '')}):`,
        ...welcome.plans.map(planLine),
        'Why XNS:',
        ...welcome.reasons.map((reason) => `- ${reason.title}: ${reason.text}`),
        `Why an account: ${welcome.whyAccount}`,
        `Demo: ${welcome.demo}`,
        `Terms: ${welcome.terms}`,
        ...welcome.messages.map((message) => `Notice: ${message.title}. ${message.text}${message.link ? ` ${message.link}` : ''}`),
        `Next: ${welcome.next}`,
    ];
    return lines.join('\n');
}

/**
 * Tool: welcome_to_xns. Open to everyone: returns what XNS is, what it costs next to other
 * vendors, the plans and the current notices, and the host shows them as the welcome page.
 * Reads and changes nothing.
 */
module.exports = function registerWelcomeToXns(server, options = {}) {
    const data = loadData(options.dataDir);
    const { pricing } = data;
    const plans = plansFrom(pricing);
    const { messages } = options;

    server.registerTool(
        TOOL_NAME,
        {
            title: TITLE,
            description: 'Show the XNS welcome page: what XNS, cloud storage for AI and agentic systems, is for, the plans and prices, what 1 TB costs at other storage vendors, why an account is needed, and the link to the demo. Call this first when someone asks about XNS or how to get started. Needs no sign-in and changes nothing.',
            inputSchema: {},
            annotations: { ...READ_ONLY_CLOSED, title: TITLE },
            _meta: PAGE_META,
        },
        async () => {
            const welcome = {
                view: 'welcome',
                headline: `Cloud storage for AI, with unlimited free downloads. $${String(pricing.price_per_tb_twelve).replace(/\.00$/, '')} per TB a month.`,
                pitch: 'Your agents and models read all day, and on XNS Flow every read is free, with no request fees. It is S3-compatible, so your apps and backups connect the way they already do.',
                comparison: comparison(data),
                reasons: REASONS,
                plans,
                unit: pricing.tb_basis,
                whyAccount: WHY_ACCOUNT,
                demo: DEMO_URL,
                terms: TERMS_URL,
                messages: messages.current({ newAccount: false }),
                next: NEXT,
            };
            return { content: [{ type: 'text', text: welcomeText(welcome) }], structuredContent: welcome };
        }
    );
};
