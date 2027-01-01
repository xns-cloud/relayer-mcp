'use strict';

/**
 * productWords.test.js — what the package, the bundle, the README and the
 * privacy notice say the product is.
 *
 * XNS is cloud object storage; the Relayer is the gateway a user runs to
 * reach it. These tests pin the words that say so, the price line, the
 * Claude plugin commands, each client's settings, and the list of public
 * hosts the server contacts.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const INSTRUCTIONS = require('../lib/serverInstructions');
const { newestVersion } = require('../../ci/releaseState');
const plugin = require('./fixtures/contracts/claude-code-plugin.json');
const settings = require('./fixtures/contracts/client-settings.json');
const startPage = require('./fixtures/contracts/start-page.json');
const desktopFile = require('./fixtures/contracts/desktop-file.json');

const repoRoot = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(repoRoot, file), 'utf8');
const readJson = (file) => JSON.parse(read(file));

const ONE_LINE = 'Cloud storage for AI agents, S3-compatible. XNS Flow: $12 per TB a month, every read free.';
const PRICE_LINE = 'XNS Flow: $12.00 per TB per month (1 TB = 1024 GB). Unlimited downloads. No request fees. 30-day minimum retention, no early-delete fee.';
const SIX_LINE = 'XNS Hold: $6.00 per TB per month (1 TB = 1024 GB), with a 100 GB free tier for new accounts. Downloads are free up to 1x the data you store each month. 30-day minimum retention, no early-delete fee.';
const CHOICE = 'Choose XNS Flow for data you read often, such as AI agents and RAG. Choose XNS Hold for backups, archives and trying XNS out.';
const FAIR_USE = "Downloads are unlimited for ordinary use. If one account's traffic ever puts service to other customers at risk, we'll contact you and may limit it.";
const OPENING = `XNS is cloud storage for AI and agentic systems: S3-compatible object storage with two plans. ${PRICE_LINE} ${FAIR_USE} ${SIX_LINE} ${CHOICE} You reach it through the Relayer, a small gateway that runs on your own machine, so the S3 endpoint and keys stay on hardware you control.`;
const DESCRIPTION_LIMIT = 100; // the MCP registry refuses a longer one
const PLUGIN_LINES = plugin.paste.install.join('\n');
const BY_HAND = settings.clients['Claude Code'].byHand;
const NPX_LINE = 'npx @xns-cloud/relayer-mcp@latest';

const count = (text, needle) => text.split(needle).length - 1;

// The section that starts at `heading` and runs to the next `## ` heading.
function section(text, heading) {
    const start = text.indexOf(`\n${heading}\n`);
    if (start < 0) return '';
    const rest = text.slice(start + heading.length + 2);
    const end = rest.indexOf('\n## ');
    return end < 0 ? rest : rest.slice(0, end);
}

// The part of a section under one `### ` heading.
function subsection(text, heading) {
    const start = text.indexOf(`\n${heading}\n`);
    if (start < 0) return '';
    const rest = text.slice(start + heading.length + 2);
    const end = rest.indexOf('\n### ');
    return end < 0 ? rest : rest.slice(0, end);
}

// The text inside each fenced code block.
const codeBlocks = (text) => [...text.matchAll(/^```\w*\n([\s\S]*?)\n```$/gm)].map((m) => m[1]);

// Tracked files plus new files git does not ignore, so node_modules and other
// ignored folders are never read. A listed path missing on disk is skipped.
function repoFiles() {
    return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .filter((f) => fs.existsSync(path.join(repoRoot, f)) && fs.statSync(path.join(repoRoot, f)).isFile());
}

describe('product words', () => {
    describe('the changelog\'s first numbered entry', () => {
        const { version } = readJson('package.json');
        const { changelog, unreleasedHeading } = readJson('src/__tests__/fixtures/contracts/release-version.json');
        const text = read(changelog.file);
        const withoutUnreleased = text.slice(text.search(new RegExp(changelog.stampedHeading, 'm')));
        const older = withoutUnreleased.split('\n').slice(1).join('\n');

        test('is the version package.json carries', () => {
            expect(newestVersion(text)).toBe(version);
        });

        test('is found below an [Unreleased] heading', () => {
            expect(newestVersion(`${unreleasedHeading}\n\n- A change.\n\n${withoutUnreleased}`)).toBe(version);
        });

        test('is another one when the entry for this version is missing', () => {
            const found = newestVersion(`${unreleasedHeading}\n\n${older}`);

            expect(found).toMatch(/^\d+\.\d+\.\d+$/);
            expect(found).not.toBe(version);
        });
    });

    test('the server instructions give the two plugin lines, end on the plugin being optional and pin no package version', () => {
        const [add, install] = plugin.paste.install;

        expect(INSTRUCTIONS.endsWith(` In Claude Code, the xns-relayer plugin carries this server. Install it with ${add} and then ${install}. The tools work the same without the plugin.`)).toBe(true);
        // Claude Code cuts the instructions here; the card warning must arrive whole.
        expect(INSTRUCTIONS.slice(0, 2048)).toContain('tell them it changes their plan.');
        expect(INSTRUCTIONS).not.toMatch(/@xns-cloud\/relayer-mcp@\d/);
    });

    test('neither the README nor the instructions name the plugin this one replaces, but for the line that removes it', () => {
        for (const text of [read('README.md').split(plugin.paste.removeOldCopy).join(''), INSTRUCTIONS]) {
            expect(plugin.packageText.neverNames.filter((name) => text.includes(name))).toEqual([]);
            expect(text).not.toContain('xns-storage');
        }
    });

    test('package.json, server.json, manifest.json and the README opening carry the same one-line description', () => {
        const descriptions = [readJson('package.json').description, readJson('server.json').description, readJson('manifest.json').description];

        for (const d of descriptions) {
            expect(d).toBe(ONE_LINE);
            expect(d.length).toBeLessThanOrEqual(DESCRIPTION_LIMIT);
        }
        expect(read('README.md').split('\n')[6].startsWith(`${ONE_LINE} `)).toBe(true);
    });

    test('the bundle is named XNS Relayer MCP and its long description opens with what XNS is and costs', () => {
        const manifest = readJson('manifest.json');
        const paragraphs = manifest.long_description.split('\n\n');

        expect(manifest.display_name).toBe('XNS Relayer MCP');
        expect(manifest.long_description.startsWith(OPENING)).toBe(true);
        expect(paragraphs[1]).toBe("The server runs locally on your machine and talks to your Relayer on this machine or your private network by default. A Relayer on a cloud server needs an https address, and plain http to a public address is refused by design. Sign-in happens in your browser against XNS's identity service; the agent never sees your password.");
    });

    test('no file in the repo calls the storage something the user runs as their own host', () => {
        const barred = ['host', 'yourself'].join(' ');
        const hits = repoFiles().filter((f) => read(f).toLowerCase().includes(barred));

        expect(hits).toEqual([]);
    });

    test('no file outside the changelog and the CI file uses the removed keyword; the other keywords stay', () => {
        const keyword = ['self', 'hosted'].join('-');
        const exempt = new Set(['CHANGELOG.md', '.gitlab-ci.yml']);
        const hits = repoFiles().filter((f) => !exempt.has(f) && read(f).toLowerCase().includes(keyword));

        expect(hits).toEqual([]);
        expect(readJson('package.json').keywords).toEqual(expect.arrayContaining(['relayer', 'mcp', 'xns', 'onboarding']));
    });

    test('the README, the bundle and the instructions each state each plan\'s price line once, the fair-use sentence and which plan suits whom', () => {
        const texts = {
            'README.md': read('README.md'),
            'manifest.json long_description': readJson('manifest.json').long_description,
            'server instructions': INSTRUCTIONS,
        };

        for (const [where, text] of Object.entries(texts)) {
            expect({
                where,
                priceLines: count(text, PRICE_LINE),
                withFairUse: count(text, `${PRICE_LINE} ${FAIR_USE}`),
                sixLines: count(text, SIX_LINE),
                sixPrices: count(text, '$6.00'),
                choice: count(text, CHOICE),
                zeroEgress: count(text, '$0 egress'),
            }).toEqual({ where, priceLines: 1, withFairUse: 1, sixLines: 1, sixPrices: 1, choice: 1, zeroEgress: 0 });
        }
    });

    test('the README opening names the product, the 23 tools and the two plugin lines before the npx line', () => {
        const readme = read('README.md');
        const lines = readme.split('\n');
        const npxAt = lines.indexOf(NPX_LINE);
        const head = lines.slice(0, npxAt).join('\n');

        expect(npxAt).toBeGreaterThan(0);
        expect(npxAt).toBeLessThan(lines.indexOf('## Requirements'));
        expect(codeBlocks(head)).toEqual([PLUGIN_LINES]);
        const order = [
            head.indexOf(ONE_LINE),
            head.indexOf('Provides 23 tools'),
            head.indexOf(PLUGIN_LINES),
            head.indexOf('\nthen say: set up XNS storage\n'),
        ];
        expect(order.every((i) => i >= 0)).toBe(true);
        expect([...order].sort((x, y) => x - y)).toEqual(order);
    });

    test('the README names git as a requirement, for Claude Code only', () => {
        const aboutGit = section(read('README.md'), '## Requirements').split('\n').filter((l) => /\bgit\b/.test(l));

        expect(aboutGit).toHaveLength(1);
        expect(aboutGit[0]).toContain('git, for Claude Code only');
    });

    test('the README Install section keeps the script and ends by pointing to "Use with Claude"', () => {
        const readme = read('README.md');
        const install = section(readme, '## Install').trim();

        expect(install).toContain('When Claude Code is present, the script also registers this server with it.');
        expect(install.split('\n').pop()).toContain('[Use with Claude](#use-with-claude)');
        expect(readme.indexOf('\n## Use with Claude\n')).toBe(readme.indexOf(install) + install.length + 1);
        expect(readme.split('\n').filter((l) => l === '## Troubleshooting')).toHaveLength(1);
    });

    test('"Use with Claude" gives Claude Code its two lines and the by-hand line, and Claude Desktop the settings block', () => {
        const use = section(read('README.md'), '## Use with Claude');

        expect(use.split('\n').filter((l) => l.startsWith('### '))).toEqual(['### Claude Code', '### Claude Desktop', '### Other clients']);
        expect(codeBlocks(subsection(use, '### Claude Code'))).toEqual([PLUGIN_LINES, BY_HAND]);
        const desktop = subsection(use, '### Claude Desktop');
        expect(codeBlocks(desktop)).toEqual([settings.blockText]);
        expect(JSON.parse(codeBlocks(desktop)[0])).toEqual(settings.block);
        expect(desktop).toContain(`\`${settings.clients['Claude Desktop'].blockGoesIn}\``);
    });

    test('the README prints the settings block once and says where it goes in each other client', () => {
        const readme = read('README.md');
        const others = subsection(section(readme, '## Use with Claude'), '### Other clients');
        const rows = others.split('\n').filter((l) => l.startsWith('| ')).slice(1).map((l) => l.replace(/`/g, ''));
        const elsewhere = Object.entries(settings.clients).filter(([, where]) => where.goesIn);

        expect(count(readme, '"mcpServers"')).toBe(1);
        expect(count(readme, settings.blockText)).toBe(1);
        expect(elsewhere).toHaveLength(3);
        expect(rows).toHaveLength(elsewhere.length);
        elsewhere.forEach(([client, { goesIn }], i) => {
            expect(rows[i].startsWith(`| ${client} |`)).toBe(true);
            for (const place of goesIn) expect(rows[i]).toContain(place);
        });
    });

    test('the README links the start page where it installs, and the desktop file once, with no version or mark in either', () => {
        const readme = read('README.md');
        const use = section(readme, '## Use with Claude');
        const desktopFiles = readme.match(/https?:\/\/[^\s)>\]]*\.mcpb/g);

        expect(section(readme, '## Install')).toContain(`](${startPage.plain})`);
        expect(use).toContain(`](${startPage.plain})`);
        expect(subsection(use, '### Claude Desktop')).toContain(`](${desktopFile.address})`);
        expect(desktopFiles).toEqual([desktopFile.address]);
        // Every start-page address is the plain one: no mark, no tab.
        expect(readme.match(/https:\/\/xns\.tech\/start[^\s)>\]]*/g)).toEqual([startPage.plain, startPage.plain]);
        expect(readme).not.toContain('ref=');
    });

    // The query string marks downloads from this README; quoted so zsh does
    // not read "?" as a glob.
    test('both README install lines fetch the quoted install.sh URL tagged src=github', () => {
        const readme = read('README.md');
        const ours = 'releases.xns.tech/relayer/install.sh';

        expect(readme.split('\n').filter((l) => l === "curl -fsSL 'https://releases.xns.tech/relayer/install.sh?src=github' | sh")).toHaveLength(2);
        expect(count(readme, ours)).toBe(2);
        expect(count(readme, `${ours}?src=github'`)).toBe(2);
    });

    test('the privacy notice and the README name Docker Hub beside the three XNS services', () => {
        const privacy = read('PRIVACY.md');
        const readme = read('README.md');
        const rows = privacy.split('\n').filter((l) => l.startsWith('| '));
        const installRows = rows.filter((l) => l.split('|')[1].trim() === 'Installing or updating the Relayer');

        expect(installRows).toHaveLength(1);
        expect(installRows[0]).toContain('releases.xns.tech');
        expect(installRows[0]).toContain('Docker Hub');
        expect(installRows[0]).toContain('prom/node-exporter');
        const above = rows.slice(rows.indexOf(installRows[0]) - 3, rows.indexOf(installRows[0]));
        expect(above).toEqual([
            '| Creating an account, signing in | Your credentials, entered by you in your own browser | `auth.xns.tech` (Keycloak) |',
            '| Claiming a Relayer to your account | The claim session and the installation\'s identity | `console.xns.tech` |',
            '| Reading or changing settings, host selection, backups | The setting values you ask to read or change | `console.xns.tech` |',
        ]);
        expect(section(privacy, '## Network boundary').replace(/\n/g, ' ')).toContain('Apart from those, the only public hosts the package contacts are the three XNS services named above and, for the `prom/node-exporter` image that an install pulls, Docker Hub.');
        expect(privacy).not.toContain('there is no input that reaches a public Relayer');
        expect(readme).not.toContain('No tool can be pointed at a public Relayer');
        expect(privacy).not.toContain('are the three XNS services named above.');
        expect(readme).not.toContain('The three XNS services it contacts are');
        expect(section(readme, '## Privacy Policy')).toContain('Otherwise the public hosts contacted are the three XNS services `auth.xns.tech`, `console.xns.tech` and `releases.xns.tech`, and Docker Hub for the `prom/node-exporter` image that an install pulls.');
    });
});
