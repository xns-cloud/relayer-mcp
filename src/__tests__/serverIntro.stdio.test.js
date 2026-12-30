'use strict';

/**
 * serverIntro.stdio.test.js — the running server introduces itself.
 *
 * Starts `node src/index.js`, sends initialize and tools/list over stdio, one
 * request per line, and reads the two replies.
 */

const path = require('path');
const { spawn } = require('child_process');
const INSTRUCTIONS = require('../lib/serverInstructions');

const repoRoot = path.resolve(__dirname, '..', '..');

const INITIALIZE = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };
const TOOLS_LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };

function talkToServer(requests, expectedReplies) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(repoRoot, 'src', 'index.js')], { cwd: repoRoot, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`no reply in time; stdout: ${out} stderr: ${err}`));
        }, 15000);
        child.stdout.on('data', (chunk) => {
            out += chunk;
            // A large reply can arrive in pieces: parse only complete lines.
            const lines = out.slice(0, out.lastIndexOf('\n') + 1).split('\n').filter(Boolean);
            if (lines.length >= expectedReplies) {
                clearTimeout(timer);
                child.kill();
                resolve(lines.map((l) => JSON.parse(l)));
            }
        });
        child.stderr.on('data', (chunk) => { err += chunk; });
        child.on('error', reject);
        child.stdin.write(requests.map((r) => JSON.stringify(r)).join('\n') + '\n');
    });
}

describe('server introduction over stdio', () => {
    let replies;
    beforeAll(async () => {
        replies = await talkToServer([INITIALIZE, TOOLS_LIST], 2);
    }, 20000);

    test('initialize returns the instructions (what XNS is, the price, the first tool and the plugin) and version 0.23.0', () => {
        const { instructions } = replies[0].result;

        expect(instructions).toBe(INSTRUCTIONS);
        expect(instructions).toContain('cloud storage for AI and agentic systems');
        expect(instructions).toContain('XNS Hold: $6.00 per TB per month (1 TB = 1024 GB), with a 100 GB free tier for new accounts.');
        expect(instructions).toContain('XNS Flow: $12.00 per TB per month (1 TB = 1024 GB).');
        expect(instructions).toContain('Start with check_prerequisites. Before the user opens the sign-up link, explain both plans and ask which one they want, unless they have already said; do not choose for them. Pass their answer, plan: "six" or plan: "twelve", to both start_registration and start_claim, even when a skill\'s steps do not mention it. XNS Flow has no free tier: if the claim page shows "Payment method required", the user adds a card, then returns to the claim page. Before a user with an existing free-tier account adds one, tell them it changes their plan.');
        expect(instructions.endsWith('The tools work the same without the plugin.')).toBe(true);
        // Claude Code cuts the instructions here; the card warning must arrive whole.
        expect(instructions.slice(0, 2048)).toContain('tell them it changes their plan.');
        expect(instructions).toContain('xns-storage');
        expect(instructions).toContain('set-up-xns-storage');
        expect(instructions).toContain('use-xns-storage');
        const add = instructions.indexOf('/plugin marketplace add xns-cloud/xns-storage-plugin');
        const install = instructions.indexOf('/plugin install xns-storage@xns-cloud');
        expect(add).toBeGreaterThanOrEqual(0);
        expect(install).toBeGreaterThan(add);
        expect(replies[0].result.serverInfo.version).toBe('0.24.0');
    });

    test('tools/list returns 23 tools, each with a title in plain words', () => {
        const { tools } = replies[1].result;

        expect(tools).toHaveLength(23);
        for (const tool of tools) {
            expect(typeof tool.title).toBe('string');
            expect(tool.title).not.toContain('_');
        }
    });

    test('tools/list tells the assistant to ask which plan before start_registration', () => {
        const { description } = replies[1].result.tools.find((tool) => tool.name === 'start_registration');

        expect(description).toContain('ask the user which one they want, then pass plan: "six" or plan: "twelve"');
    });

    test.each(['start_registration', 'start_claim'])('tools/list offers %s an optional plan, six or twelve', (name) => {
        const { inputSchema } = replies[1].result.tools.find((tool) => tool.name === name);

        expect(inputSchema.properties.plan).toMatchObject({ type: 'string', enum: ['six', 'twelve'] });
        expect(inputSchema.properties.plan).not.toHaveProperty('default');
        expect(inputSchema.properties.plan.description).toContain('ask, do not choose for them');
        expect(inputSchema.required ?? []).not.toContain('plan');
    });
});
