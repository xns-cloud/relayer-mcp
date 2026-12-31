'use strict';

// Copies the desktop file of a GitLab release to a GitHub Release of the same tag.
//
//   node ci/githubRelease.js vX.Y.Z
//
// The GitHub Release workflow runs it when the tag arrives on GitHub. It needs
// GITHUB_TOKEN, which there is the run's own short-lived token. A person can run it too.
//
// It waits until npm, the MCP Registry and the GitLab release have the version, for up to
// WAIT_MINUTES. Then it makes a draft, uploads the file under two names and publishes the
// draft last. The address .../releases/latest/download/relayer-mcp.mcpb therefore moves only
// to a release that is complete. Run again, it goes on with the same draft.

const zlib = require('zlib');
const { isPresent, gitlabFile, request, checkTag, fileName } = require('./releaseState');

const API = 'https://api.github.com/repos/xns-cloud/relayer-mcp';
const REPO = 'https://github.com/xns-cloud/relayer-mcp';
const WORKFLOW = `${REPO}/actions/workflows/github-release.yml`;
const UNCHANGING_NAME = 'relayer-mcp.mcpb';
const MINUTE = 60_000;
const PAGE = 100;

/** The two names the file has on each GitHub Release; the first never changes. */
const fileNames = (tag) => [UNCHANGING_NAME, fileName(tag)];

/** The bytes at an address; null when nothing is there. */
async function bytesAt(url, fetch) {
    const answer = await request(url, { fetch });
    return answer && Buffer.from(await answer.arrayBuffer());
}

/** One of the files of a GitHub Release that is out. By its address, which needs no sign-in. */
const releasedFile = (tag, name, fetch) => bytesAt(`${REPO}/releases/download/${tag}/${name}`, fetch);

/** Throws when a released file is not the one GitLab built. The names alone don't say it: a person may have put other files there. */
function checkReleasedFiles(tag, released, built) {
    const wrong = fileNames(tag).filter((name, i) => !released[i]?.equals(built));
    if (wrong.length === 0) return;
    throw new Error(`Not the file GitLab built, on the GitHub Release ${tag}: ${wrong.join(', ')}\nDelete what is named here at ${REPO}/releases/edit/${tag}, then press Run workflow with ${tag}: ${WORKFLOW}\nWhen that run has passed, run the github-release job on GitLab again.`);
}

/** The version in the manifest inside the desktop file, which is a zip archive. */
function versionInside(file) {
    const end = file.lastIndexOf('PK\x05\x06', undefined, 'latin1');
    if (end < 0) throw new Error('The desktop file is not a zip archive.');
    let at = file.readUInt32LE(end + 16);
    for (let left = file.readUInt16LE(end + 10); left > 0; left--) {
        const nameEnd = at + 46 + file.readUInt16LE(at + 28);
        if (file.toString('utf8', at + 46, nameEnd) === 'manifest.json') {
            const header = file.readUInt32LE(at + 42);
            const start = header + 30 + file.readUInt16LE(header + 26) + file.readUInt16LE(header + 28);
            const bytes = file.subarray(start, start + file.readUInt32LE(at + 20));
            const isDeflated = file.readUInt16LE(at + 10) !== 0;
            return JSON.parse(isDeflated ? zlib.inflateRawSync(bytes) : bytes).version;
        }
        at = nameEnd + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
    }
    throw new Error('The desktop file holds no manifest.json.');
}

/** Ask once a minute until all three places have the version. Returns the address of GitLab's file. */
async function waitForOtherPlaces(tag, minutes, { fetch, sleep, now, log }) {
    const waiting = new Map([
        ['npm', () => isPresent('npm', tag, fetch)],
        ['the MCP Registry', () => isPresent('package-entry', tag, fetch)],
        ['the GitLab release', () => gitlabFile(tag, fetch)],
    ]);
    const deadline = now() + minutes * MINUTE;
    let file;
    while (true) {
        for (const [place, ask] of [...waiting]) {
            // A place that is down for a minute is asked again like one that has nothing yet.
            const found = await ask().catch((err) => { log(err.message); });
            if (!found) continue;
            if (place === 'the GitLab release') file = found;
            waiting.delete(place);
            log(`${tag} is there: ${place}`);
        }
        if (waiting.size === 0) return file;
        if (now() >= deadline) {
            throw new Error(`${tag} is still missing after ${minutes} minutes: ${[...waiting.keys()].join(', ')}. Finish the pipeline on GitLab, then press "Run workflow" here with ${tag}.`);
        }
        await sleep(MINUTE);
    }
}

async function main([tag], options = {}) {
    const {
        env = process.env, fetch, log = console.log, error = console.error, now = Date.now,
        sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    } = options;
    const github = async (url, method = 'GET', body = undefined, type = 'application/json') => {
        const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
        if (body) headers['Content-Type'] = type;
        const answer = await request(url, { fetch, method, headers, body });
        if (!answer && method !== 'GET') throw new Error(`${method} ${url} answered 404.`);
        return answer;
    };
    // GitHub's read by tag never returns a draft, so the release is looked up in the list.
    const findRelease = async () => {
        const ofTag = [];
        for (let page = 1, more = true; more; page++) {
            const releases = await (await github(`${API}/releases?per_page=${PAGE}&page=${page}`)).json();
            ofTag.push(...releases.filter((release) => release.tag_name === tag));
            more = releases.length === PAGE;
        }
        return ofTag.find((release) => !release.draft) || ofTag[0];
    };
    const isUploaded = (release, name) => release.assets.some((asset) => asset.name === name && asset.state === 'uploaded');
    const isComplete = (release) => Boolean(release) && !release.draft && fileNames(tag).every((name) => isUploaded(release, name));

    try {
        checkTag(tag);
        if (!env.GITHUB_TOKEN) throw new Error('No sign-in to GitHub: set GITHUB_TOKEN.');
        // GitHub makes a missing tag by itself, from the default branch, when a release names it.
        if (!await github(`${API}/git/ref/tags/${tag}`)) throw new Error(`The tag ${tag} is not on GitHub, so no release was made.`);

        const address = await waitForOtherPlaces(tag, Number(env.WAIT_MINUTES || 330), { fetch, sleep, now, log });
        const file = await bytesAt(address, fetch);
        if (!file) throw new Error(`GitLab has no file at ${address}`);
        const inside = versionInside(file);
        if (`v${inside}` !== tag) throw new Error(`The file at ${address} holds version ${inside}, not ${tag}. Nothing was published.`);

        // Looked up only now: the wait can take hours, and a person may have finished the release by hand.
        const found = await findRelease();
        if (isComplete(found)) {
            checkReleasedFiles(tag, await Promise.all(fileNames(tag).map((name) => releasedFile(tag, name, fetch))), file);
            log(`The release ${tag} is already out with both files.`);
            return 0;
        }
        const release = found || await (await github(`${API}/releases`, 'POST', JSON.stringify({
            tag_name: tag,
            name: tag,
            body: `The desktop extension for Claude Desktop. [CHANGELOG.md](https://github.com/xns-cloud/relayer-mcp/blob/${tag}/CHANGELOG.md) says what changed. \`${UNCHANGING_NAME}\` and \`${fileName(tag)}\` are the same file. On npm: \`@xns-cloud/relayer-mcp@${inside}\`.`,
            draft: true,
            prerelease: false,
        }))).json();
        // An upload that broke off leaves an empty file under its name, which blocks the next one.
        for (const asset of release.assets.filter(({ name }) => fileNames(tag).includes(name))) {
            await github(`${API}/releases/assets/${asset.id}`, 'DELETE');
        }
        for (const name of fileNames(tag)) {
            const uploaded = await (await github(`${release.upload_url.replace(/\{.*$/, '')}?name=${name}`, 'POST', file, 'application/octet-stream')).json();
            if (uploaded.state !== 'uploaded' || uploaded.size !== file.length) throw new Error(`GitHub did not take ${name} whole.`);
            log(`Uploaded ${name}, ${file.length} bytes`);
        }
        // legacy: GitHub picks the latest by date and version, so an older release that is
        // finished late does not take the unchanging address back.
        await github(`${API}/releases/${release.id}`, 'PATCH', JSON.stringify({ draft: false, prerelease: false, make_latest: 'legacy' }));
        log(`Published the release ${tag}.`);
        return 0;
    } catch (err) {
        error(err.message);
        return 1;
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main, fileNames, bytesAt, releasedFile, checkReleasedFiles, WORKFLOW };
