'use strict';

// Checks that the GitHub Release of a tag is out and that both its files are, byte for
// byte, the one behind the GitLab release's link. It only reads, and signs in nowhere.
//
//   node ci/checkGithubRelease.js vX.Y.Z

const { gitlabFile, request, checkTag } = require('./releaseState');
const { fileNames } = require('./githubRelease');

const REPO = 'xns-cloud/relayer-mcp';
const WORKFLOW = `https://github.com/${REPO}/actions/workflows/github-release.yml`;
const MINUTE = 60_000;
const WAIT_MINUTES = 30;

async function main([tag], options = {}) {
    const {
        fetch, log = console.log, error = console.error, now = Date.now,
        sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    } = options;
    const bytes = async (url) => {
        const answer = await request(url, { fetch });
        return answer && Buffer.from(await answer.arrayBuffer());
    };
    // By download address and not through the API, which allows 60 reads an hour without a
    // sign-in. A file that can't be read is asked for again, like one that is not there yet.
    const onGithub = (name) => bytes(`https://github.com/${REPO}/releases/download/${tag}/${name}`)
        .catch((err) => { log(err.message); });

    try {
        checkTag(tag);
        // Only a clear "not there" stops here. Over that limit GitHub answers 403, which says nothing about the tag.
        const ref = await request(`https://api.github.com/repos/${REPO}/git/ref/tags/${tag}`, { fetch })
            .catch((err) => { log(err.message); return true; });
        if (!ref) {
            throw new Error(`The tag ${tag} is not on GitHub. The mirror did not bring it there: read its error in GitLab under Settings, Repository, Mirroring repositories.`);
        }
        const address = await gitlabFile(tag, fetch);
        const built = address && await bytes(address);
        if (!built) throw new Error(`The GitLab release ${tag} has no file to compare with. Run the release job again, then this one.`);

        const deadline = now() + WAIT_MINUTES * MINUTE;
        while (true) {
            const copies = await Promise.all(fileNames(tag).map(onGithub));
            if (copies.every(Boolean)) {
                const wrong = fileNames(tag).filter((name, i) => !copies[i].equals(built));
                if (wrong.length > 0) throw new Error(`Not the file GitLab built, on the GitHub Release ${tag}: ${wrong.join(', ')}`);
                log(`The GitHub Release ${tag} is out, and both files are the one GitLab built.`);
                return 0;
            }
            if (now() >= deadline) {
                throw new Error(`The GitHub Release ${tag} is not out after ${WAIT_MINUTES} minutes: ${WORKFLOW}\nIf a run for ${tag} is still going there, wait for it. If not, press Run workflow with ${tag}. Then run this job again.`);
            }
            await sleep(MINUTE);
        }
    } catch (err) {
        error(err.message);
        return 1;
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main };
