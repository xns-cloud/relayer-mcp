'use strict';

/**
 * releaseState.test.js — whether a version is already out, and what the pipeline's
 * publishing jobs do with the answer.
 */

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const releaseState = require('../../ci/releaseState');
const contract = require('./fixtures/contracts/release-version.json');
const { web } = require('./helpers/releaseStandIns');

const ROOT = path.join(__dirname, '..', '..');
const TAG = 'v0.24.0';

async function ask(argv, world = web(), more = {}) {
    const code = await releaseState.main(argv, { ...world.options, ...more });
    return { code, said: world.lines.log, failed: world.lines.error.join('\n') };
}

describe('is the version there?', () => {
    const PLACES = [
        ['npm', 'npm', 'https://registry.npmjs.org/%40xns-cloud%2Frelayer-mcp/0.24.0'],
        ['package-entry', 'registry', 'https://registry.modelcontextprotocol.io/v0.1/servers/tech.xns%2Frelayer/versions/0.24.0'],
        ['connector-entry', 'registry', 'https://registry.modelcontextprotocol.io/v0.1/servers/tech.xns%2Fcloud-storage/versions/0.24.0'],
    ];

    describe.each(PLACES)('%s', (place, service, address) => {
        test.each([[200, 'present'], [404, 'absent']])('answers %i → %s', async (status, state) => {
            const world = web({ [service]: status });

            expect(await ask([place, TAG], world)).toEqual({ code: 0, said: [state], failed: '' });
            expect(world.calls.map(({ url }) => url)).toEqual([address]);
        });

        test.each([500, 'none'])('answers %s → exit 1, and neither present nor absent', async (status) => {
            const { code, said, failed } = await ask([place, TAG], web({ [service]: status }));

            expect(code).toBe(1);
            expect(said).toEqual([]);
            expect(failed).not.toBe('');
        });
    });
});

describe('is the change log ready for the tag?', () => {
    const entry = (version) => `## [${version}] — 2026-12-30`;
    const changelog = (...headings) => `# Changelog\n\n${headings.map((h) => `${h}\n\n- A change.\n`).join('\n')}`;

    test.each([
        ['[Unreleased]', 1, [contract.unreleasedHeading, entry('0.24.0')]],
        ['0.24.0', 0, [entry('0.24.0'), entry('0.23.2')]],
        ['0.25.0', 1, [entry('0.25.0'), entry('0.24.0')]],
    ])('topped by %s → exit %i for v0.24.0', async (_top, expected, headings) => {
        const { code, failed } = await ask(['ready', TAG], web(), { changelog: changelog(...headings) });

        expect(code).toBe(expected);
        expect(failed.includes(TAG)).toBe(expected === 1);
    });
});

// The jobs' own script lines, run in bash as the runner does. `node ci/releaseState.js`
// answers what the test says; npm, curl and the publisher only write down that they ran.
describe('the publishing jobs', () => {
    const pipeline = yaml.load(fs.readFileSync(path.join(ROOT, '.gitlab-ci.yml'), 'utf8'));
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    let dir;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-jobs-'));
        for (const file of ['package.json', 'server.json', 'manifest.json', 'hosted/server.json']) {
            fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
            fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
        }
        const bin = path.join(dir, 'bin');
        const program = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
        const ran = 'echo "$(basename "$0") $1" >> "$RAN"';
        fs.mkdirSync(bin);
        program('node', `if [ "$1" != ci/releaseState.js ]; then exec "${process.execPath}" "$@"; fi
echo "asked $2 $3" >> "$RAN"
[ "$STATE" = failed ] && exit 1
echo "$STATE"`);
        program('npm', ran);
        program('npx', ran);
        program('curl', ran);
        program('sha256sum', 'cat > /dev/null');
        program('publisher', 'echo "mcp-publisher $1 in $(basename "$PWD")" >> "$RAN"');
        program('tar', 'cp "$(dirname "$0")/publisher" mcp-publisher');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    function run(job, state) {
        const ran = path.join(dir, 'ran.txt');
        fs.writeFileSync(ran, '');
        const { status } = spawnSync('bash', ['-eo', 'pipefail', '-c', pipeline[job].script.flat(Infinity).join('\n')], {
            cwd: dir,
            env: {
                PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
                RAN: ran,
                STATE: state,
                CI_COMMIT_TAG: `v${version}`,
                MCP_REGISTRY_KEY: 'a-key',
                ...pipeline[job].variables,
            },
        });
        return { status, ran: fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean) };
    }

    const JOBS = [
        ['publish', 'npm', 'npm publish'],
        ['mcp-registry', 'package-entry', 'mcp-publisher publish in release-jobs'],
        ['connector-registry', 'connector-entry', 'mcp-publisher publish in hosted'],
    ];
    const published = (lines) => lines.filter((line) => line.includes(' publish'));

    test.each(JOBS)('%s: already there → ends green right there', (job, place) => {
        const { status, ran } = run(job, 'present');

        expect(status).toBe(0);
        expect(ran.at(-1)).toBe(`asked ${place} v${version}`);
    });

    test.each(JOBS)('%s: not there → publishes once, after asking', (job, place, publish) => {
        const { status, ran } = run(job, 'absent');

        expect(status).toBe(0);
        const asked = ran.indexOf(`asked ${place} v${version}`);
        expect(published(ran.slice(0, asked))).toEqual([]);
        expect(published(ran.slice(asked))).toEqual([expect.stringContaining(publish)]);
    });

    test.each(JOBS)('%s: no clear answer → fails right there', (job, place) => {
        const { status, ran } = run(job, 'failed');

        expect(status).not.toBe(0);
        expect(ran.at(-1)).toBe(`asked ${place} v${version}`);
    });

    test('bundle asks first whether the change log is ready, and stops there when it is not', () => {
        const { status, ran } = run('bundle', 'failed');

        expect(status).not.toBe(0);
        expect(ran).toEqual([`asked ready v${version}`]);
    });
});

test('the script answers through its exit code when it runs as a program', () => {
    const program = path.join(ROOT, 'ci', 'releaseState.js');
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

    expect(spawnSync(process.execPath, [program, 'ready', 'v0.0.1']).status).toBe(1);
    expect(() => execFileSync(process.execPath, [program, 'npm', `${version}`], { stdio: 'pipe' })).toThrow('is not a version tag');
});
