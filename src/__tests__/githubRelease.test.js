'use strict';

/**
 * githubRelease.test.js — the GitHub Release of a version tag: the script that makes it
 * from the file GitLab built, and the pipeline's last check that it is complete.
 */

const githubRelease = require('../../ci/githubRelease');
const checkGithubRelease = require('../../ci/checkGithubRelease');
const contract = require('./fixtures/contracts/desktop-file.json');
const { web, desktopFile, sha256, GITHUB_API, GITHUB_UPLOADS, GITHUB_DOWNLOADS } = require('./helpers/releaseStandIns');

const TAG = 'v0.25.0';
const VERSIONED = contract.alsoOnTheRelease.replace('vX.Y.Z', TAG);
const NAMES = [contract.file, VERSIONED];
// The link's address says nothing a script could guess: it has to be read from the release.
const LINK = { name: VERSIONED, url: `https://gitlab.com/scpcorp/relayer-mcp/-/jobs/4711/artifacts/raw/${VERSIONED}` };
const FILE = desktopFile('0.25.0');

const [unchanging, versioned] = NAMES.map((name) => `${GITHUB_DOWNLOADS}/${TAG}/${name}`);
const deleteThese = (names) => [
    `Not the file GitLab built, on the GitHub Release ${TAG}: ${names}`,
    `Delete what is named here at https://github.com/xns-cloud/relayer-mcp/releases/edit/${TAG}, then press Run workflow with ${TAG}: https://github.com/xns-cloud/relayer-mcp/actions/workflows/github-release.yml`,
    'When that run has passed, run the github-release job on GitLab again.',
].join('\n');

const everywhere = { npm: 200, registry: 200, gitlab: [LINK], files: { [LINK.url]: FILE }, tags: [TAG] };
const sent = ({ method, url, body }) => [method, url, body];

async function release(world, env = {}) {
    const code = await githubRelease.main([TAG], { ...world.options, env: { GITHUB_TOKEN: 'the-run-token', ...env } });
    return { code, lastLine: world.lines.error.join('\n').split('\n').pop() };
}

describe('the GitHub Release', () => {
    test('a version that is everywhere else → a draft, the file GitLab built under both names, then published', async () => {
        const world = web(everywhere);

        const { code } = await release(world);

        expect(code).toBe(0);
        const [create, first, second, publish, ...more] = world.writes();
        expect(more).toEqual([]);
        expect([create.method, create.url]).toEqual(['POST', `${GITHUB_API}/releases`]);
        expect(JSON.parse(create.body)).toMatchObject({ tag_name: TAG, draft: true });
        const { id } = world.releases[0];
        expect([first, second].map(({ method, url }) => [method, url])).toEqual(
            NAMES.map((name) => ['POST', `${GITHUB_UPLOADS}/releases/${id}/assets?name=${name}`]),
        );
        expect([first, second].map(({ body }) => sha256(body))).toEqual([sha256(FILE), sha256(FILE)]);
        expect([publish.method, publish.url]).toEqual(['PATCH', `${GITHUB_API}/releases/${id}`]);
        expect(JSON.parse(publish.body)).toEqual({ draft: false, prerelease: contract.release.prerelease, make_latest: contract.release.make_latest });
        for (const { headers } of world.writes()) expect(headers.Authorization).toBe('Bearer the-run-token');
    });

    test.each([
        ['npm', { npm: 404 }],
        ['the MCP Registry', { registry: 404 }],
        ['the GitLab release', { gitlab: 404 }],
        ['the GitLab release', { gitlab: [] }],
    ])('%s without the version until the time limit → nothing written, and the last line names it', async (place, missing) => {
        const world = web({ ...everywhere, ...missing });

        const { code, lastLine } = await release(world, { WAIT_MINUTES: '330' });

        expect(code).toBe(1);
        expect(world.writes()).toEqual([]);
        expect(world.minutes()).toBe(330);
        expect(lastLine).toContain(TAG);
        const named = ['npm', 'the MCP Registry', 'the GitLab release'].filter((name) => lastLine.includes(name));
        expect(named).toEqual([place]);
    });

    describe('a release that is out with both names', () => {
        const assets = NAMES.map((name, i) => ({ id: i + 1, name, state: 'uploaded', size: FILE.length }));
        const isOut = { ...everywhere, releases: [{ id: 77, tag_name: TAG, draft: false, assets }] };
        const byHand = desktopFile('0.25.0-other');

        test('and the file GitLab built under both → passes, nothing written', async () => {
            const world = web({ ...isOut, downloads: { [unchanging]: FILE, [versioned]: FILE } });

            const { code } = await release(world);

            expect(code).toBe(0);
            expect(world.writes()).toEqual([]);
        });

        test.each([
            [NAMES.join(', '), { [unchanging]: byHand, [versioned]: byHand }],
            [VERSIONED, { [unchanging]: FILE, [versioned]: byHand }],
        ])('and other bytes in %s → fails, says what to delete, and writes nothing', async (names, downloads) => {
            const world = web({ ...isOut, downloads });

            const { code } = await release(world);

            expect(code).toBe(1);
            expect(world.lines.error).toEqual([deleteThese(names)]);
            expect(world.writes()).toEqual([]);
        });
    });

    test('a draft with one file and one broken upload → the same draft, both files anew, then published', async () => {
        const assets = [
            { id: 1, name: contract.file, state: 'uploaded', size: 10 },
            { id: 2, name: VERSIONED, state: 'starter', size: 0 },
        ];
        const world = web({
            ...everywhere,
            releases: [
                { id: 76, tag_name: 'v0.24.9', draft: true, assets: [] },
                { id: 77, tag_name: TAG, draft: true, assets, upload_url: `${GITHUB_UPLOADS}/releases/77/assets{?name,label}` },
            ],
        });

        const { code } = await release(world);

        expect(code).toBe(0);
        expect(world.writes().map(sent)).toEqual([
            ['DELETE', `${GITHUB_API}/releases/assets/1`, undefined],
            ['DELETE', `${GITHUB_API}/releases/assets/2`, undefined],
            ['POST', `${GITHUB_UPLOADS}/releases/77/assets?name=${NAMES[0]}`, FILE],
            ['POST', `${GITHUB_UPLOADS}/releases/77/assets?name=${NAMES[1]}`, FILE],
            ['PATCH', `${GITHUB_API}/releases/77`, expect.stringContaining('"draft":false')],
        ]);
    });

    test('a tag that is not on GitHub → no release, because GitHub would make the tag from the default branch', async () => {
        const world = web({ ...everywhere, tags: ['v0.24.9'] });

        const { code, lastLine } = await release(world);

        expect(code).toBe(1);
        expect(world.writes()).toEqual([]);
        expect(lastLine).toContain(`The tag ${TAG} is not on GitHub`);
    });

    test('a file that holds another version → an earlier draft stays a draft', async () => {
        const draft = { id: 77, tag_name: TAG, draft: true, assets: [], upload_url: `${GITHUB_UPLOADS}/releases/77/assets{?name,label}` };
        const world = web({ ...everywhere, files: { [LINK.url]: desktopFile('0.24.0') }, releases: [draft] });

        const { code, lastLine } = await release(world);

        expect(code).toBe(1);
        expect(world.releases).toEqual([expect.objectContaining({ id: 77, draft: true })]);
        expect(world.writes()).toEqual([]);
        expect(lastLine).toContain('holds version 0.24.0');
    });
});

describe("the pipeline's check of the GitHub Release", () => {
    const check = async (world) => ({
        code: await checkGithubRelease.main([TAG], world.options),
        said: world.lines.error.join('\n'),
    });

    test('both files are the one behind the GitLab release\'s link → passes, and only reads', async () => {
        const world = web({ ...everywhere, downloads: { [unchanging]: FILE, [versioned]: FILE } });

        expect((await check(world)).code).toBe(0);
        expect(world.writes()).toEqual([]);
    });

    test.each([
        [contract.file, { [unchanging]: desktopFile('0.24.0'), [versioned]: FILE }],
        [VERSIONED, { [unchanging]: FILE, [versioned]: desktopFile('0.24.0') }],
    ])('%s holds other bytes → fails, names it and says to delete it', async (name, downloads) => {
        const { code, said } = await check(web({ ...everywhere, downloads }));

        expect(code).toBe(1);
        expect(said).toBe(deleteThese(name));
    });

    test.each([
        ['neither file', {}],
        ['one file', { [unchanging]: FILE }],
    ])('%s there until the time limit → fails, with the page and what to do there', async (_label, downloads) => {
        const world = web({ ...everywhere, downloads });

        const { code, said } = await check(world);

        expect(code).toBe(1);
        expect(world.minutes()).toBe(30);
        expect(said).toContain('https://github.com/xns-cloud/relayer-mcp/actions/workflows/github-release.yml');
        expect(said).toContain(`If a run for ${TAG} is still going there, wait for it. If not, press Run workflow with ${TAG}. Then run this job again.`);
    });

    test('a tag that is not on GitHub → fails at once and names the mirror', async () => {
        const world = web({ ...everywhere, tags: [] });

        const { code, said } = await check(world);

        expect(code).toBe(1);
        expect(world.minutes()).toBe(0);
        expect(said).toContain('mirror');
    });
});
