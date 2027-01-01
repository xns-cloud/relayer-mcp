'use strict';

/**
 * gitlabRelease.test.js — the GitLab release of a version tag and its link to the
 * desktop file, on a first run and when the job runs again.
 */

const gitlabRelease = require('../../ci/gitlabRelease');
const { web, GITLAB_API } = require('./helpers/releaseStandIns');

const TAG = 'v0.25.0';
const FILE_NAME = `relayer-mcp-${TAG}.mcpb`;
const LINK = {
    name: FILE_NAME,
    url: `https://gitlab.com/scpcorp/relayer-mcp/-/jobs/4711/artifacts/raw/${FILE_NAME}`,
    link_type: 'package',
};
const JOB = { CI_JOB_TOKEN: 'the-job-token', BUNDLE_JOB_ID: '4711' };

const run = (world, env = JOB) => gitlabRelease.main([TAG], { ...world.options, env });
const writes = (world) => world.writes().map(({ method, url, body }) => ({ method, url, body: JSON.parse(body) }));

describe('the GitLab release', () => {
    test('not there → made in one request, with the link to the file the bundle job built', async () => {
        const world = web({ gitlab: 404 });

        expect(await run(world)).toBe(0);
        expect(writes(world)).toEqual([{
            method: 'POST',
            url: `${GITLAB_API}/releases`,
            body: {
                tag_name: TAG,
                name: TAG,
                description: `MCPB desktop-extension bundle for ${TAG}. Install it in Claude Desktop; see CHANGELOG.md for what changed. npm: @xns-cloud/relayer-mcp@${TAG}`,
                assets: { links: [LINK] },
            },
        }]);
    });

    test('there with its link → left as it is', async () => {
        const world = web({ gitlab: [{ id: 5, ...LINK }] });

        expect(await run(world)).toBe(0);
        expect(world.writes()).toEqual([]);
    });

    describe('there with a link to another job\'s file', () => {
        const elsewhere = { id: 5, ...LINK, url: LINK.url.replace('4711', '4242') };

        test('→ the link is changed to the file the bundle job built', async () => {
            const world = web({ gitlab: [{ id: 4, name: 'notes', url: 'https://example.com/notes' }, elsewhere] });

            expect(await run(world)).toBe(0);
            expect(writes(world)).toEqual([{ method: 'PUT', url: `${GITLAB_API}/releases/${TAG}/assets/links/5`, body: LINK }]);
        });

        test.each([403, 404])('that GitLab does not let it change (%i) → fails and says which link to delete, and where', async (linkChange) => {
            const world = web({ gitlab: [elsewhere], linkChange });

            expect(await run(world)).toBe(1);
            expect(world.lines.error.at(-1)).toBe(`The release ${TAG} still leads to ${elsewhere.url}. Delete the link ${FILE_NAME} at https://gitlab.com/scpcorp/relayer-mcp/-/releases/${TAG}/edit, then run this again.`);
        });
    });

    test('there without its link → the link alone is added', async () => {
        const world = web({ gitlab: [{ name: 'notes', url: 'https://example.com/notes' }] });

        expect(await run(world)).toBe(0);
        expect(writes(world)).toEqual([{ method: 'POST', url: `${GITLAB_API}/releases/${TAG}/assets/links`, body: LINK }]);
    });

    test('GitLab answers 500 → fails and writes nothing', async () => {
        const world = web({ gitlab: 500 });

        expect(await run(world)).toBe(1);
        expect(world.writes()).toEqual([]);
        expect(world.lines.error.join()).toContain('answered 500');
    });

    test.each([['', JOB], [undefined, JOB]])('BUNDLE_JOB_ID %p → fails before any request, so no release goes out without its file', async (id, env) => {
        const world = web({ gitlab: 404 });

        expect(await run(world, { ...env, BUNDLE_JOB_ID: id })).toBe(1);
        expect(world.calls).toEqual([]);
        expect(world.lines.error.join()).toContain('BUNDLE_JOB_ID');
    });

    test.each([404, []])('every request signs in with the job\'s own token (release: %p)', async (gitlab) => {
        const world = web({ gitlab });

        await run(world);

        expect(world.calls).toHaveLength(2);
        for (const { headers } of world.calls) expect(headers['JOB-TOKEN']).toBe('the-job-token');
    });
});
