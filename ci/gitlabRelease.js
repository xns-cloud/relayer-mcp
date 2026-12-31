'use strict';

// Makes the GitLab release of a tag, with the desktop file the bundle job built.
//
//   node ci/gitlabRelease.js vX.Y.Z
//
// It needs BUNDLE_JOB_ID, the id of the bundle job, and a sign-in: CI_JOB_TOKEN, which
// every job has, or GITLAB_TOKEN when a person runs it. Run again, it adds what is
// missing and leaves the rest as it is.
//
// DECISION: a script and not the `release:` keyword, which fails when the release is
// already there. And not `glab`: its sign-in in a script could not be tried before a tag.
//
// The file's address names the job, never the tag: GitLab serves an address by tag only
// once the whole pipeline has passed, and the pipeline waits for the GitHub Release,
// which is made from this file.

const { request, checkTag, fileName, GITLAB_PROJECT, GITLAB_API } = require('./releaseState');

function signIn({ CI_JOB_TOKEN, GITLAB_TOKEN }) {
    if (CI_JOB_TOKEN) return { 'JOB-TOKEN': CI_JOB_TOKEN };
    if (GITLAB_TOKEN) return { 'PRIVATE-TOKEN': GITLAB_TOKEN };
    throw new Error('No sign-in to GitLab: set GITLAB_TOKEN.');
}

async function main([tag], { env = process.env, fetch, log = console.log, error = console.error } = {}) {
    try {
        checkTag(tag);
        if (!/^\d+$/.test(env.BUNDLE_JOB_ID || '')) {
            throw new Error('BUNDLE_JOB_ID is not set, so the release would have no file. It is the id of the bundle job.');
        }
        const auth = signIn(env);
        const post = (url, body) => request(url, {
            fetch, method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }).then((answer) => { if (!answer) throw new Error(`${url} answered 404.`); });

        const link = {
            name: fileName(tag),
            url: `${GITLAB_PROJECT}/-/jobs/${env.BUNDLE_JOB_ID}/artifacts/raw/${fileName(tag)}`,
            link_type: 'package',
        };
        const release = await request(`${GITLAB_API}/releases/${tag}`, { fetch, headers: auth });
        if (!release) {
            await post(`${GITLAB_API}/releases`, {
                tag_name: tag,
                name: tag,
                description: `MCPB desktop-extension bundle for ${tag}. Install it in Claude Desktop; see CHANGELOG.md for what changed. npm: @xns-cloud/relayer-mcp@${tag}`,
                assets: { links: [link] },
            });
            log(`Made the release ${tag} with ${link.url}`);
        } else if ((await release.json()).assets.links.some(({ name }) => name === link.name)) {
            log(`The release ${tag} is already there with its file.`);
        } else {
            await post(`${GITLAB_API}/releases/${tag}/assets/links`, link);
            log(`The release ${tag} was there without its file; added ${link.url}`);
        }
        return 0;
    } catch (err) {
        error(err.message);
        return 1;
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main };
