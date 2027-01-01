'use strict';

// Is a version already out? The release pipeline asks this before each step that cannot
// be taken back, so a job that runs again ends green and never publishes twice.
//
//   node ci/releaseState.js ready vX.Y.Z            stops unless the change log's top entry is that version
//   node ci/releaseState.js npm vX.Y.Z              prints present or absent
//   node ci/releaseState.js package-entry vX.Y.Z    the same for the package's entry in the MCP Registry
//   node ci/releaseState.js connector-entry vX.Y.Z  the same for the connector's entry there
//
// "There" and "not there" are the only answers that count. Anything else stops the job:
// a registry that is down does not say whether the version is out.

const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');
const packageEntry = require('../server.json');
const connectorEntry = require('../hosted/server.json');

const GITLAB_PROJECT = 'https://gitlab.com/scpcorp/relayer-mcp';
const GITLAB_API = 'https://gitlab.com/api/v4/projects/scpcorp%2Frelayer-mcp';
const VERSION_TAG = /^v\d+\.\d+\.\d+$/;
const UNRELEASED = '## [Unreleased]';
const STAMPED = /^## \[(\d+\.\d+\.\d+)\] — \d{4}-\d{2}-\d{2}$/;
const REQUEST_LIMIT_MS = 120_000;

const registryEntry = (name) => (version) => `https://registry.modelcontextprotocol.io/v0.1/servers/${encodeURIComponent(name)}/versions/${version}`;
const ADDRESSES = {
    npm: (version) => `https://registry.npmjs.org/${encodeURIComponent(pkg.name)}/${version}`,
    'package-entry': registryEntry(packageEntry.name),
    'connector-entry': registryEntry(connectorEntry.name),
};

/** The versioned name of the desktop file, on GitLab and on GitHub. */
const fileName = (tag) => `relayer-mcp-${tag}.mcpb`;

function checkTag(tag) {
    if (!VERSION_TAG.test(tag || '')) throw new Error(`"${tag || ''}" is not a version tag such as vX.Y.Z.`);
}

/** Send a request. The answer is null for 404; any other failure throws. */
async function request(url, { fetch = globalThis.fetch, ...options } = {}) {
    const answer = await fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_LIMIT_MS) });
    if (answer.status === 404) return null;
    if (!answer.ok) throw new Error(`${url} answered ${answer.status}: ${(await answer.text()).slice(0, 500)}`);
    return answer;
}

/** Whether npm or the registry has this version. */
async function isPresent(place, tag, fetch) {
    return await request(ADDRESSES[place](tag.slice(1)), { fetch }) !== null;
}

/** Where the GitLab release of this tag says its desktop file is; null when it has none yet. */
async function gitlabFile(tag, fetch) {
    const release = await request(`${GITLAB_API}/releases/${tag}`, { fetch });
    if (!release) return null;
    const link = (await release.json()).assets.links.find(({ name }) => name === fileName(tag));
    return link ? link.url : null;
}

const headings = (changelog) => changelog.split('\n').filter((line) => line.startsWith('## ['));

/** The version of the change log's first numbered entry. An [Unreleased] heading above it does not count. */
function newestVersion(changelog) {
    const stamped = STAMPED.exec(headings(changelog).find((line) => line !== UNRELEASED));
    return stamped ? stamped[1] : null;
}

function checkReady(tag, changelog) {
    if (headings(changelog).includes(UNRELEASED)) {
        throw new Error(`CHANGELOG.md still has an [Unreleased] heading, so this commit is not ${tag}. Nothing was published.`);
    }
    if (`v${newestVersion(changelog)}` !== tag) {
        throw new Error(`The top entry of CHANGELOG.md is not ${tag}. Nothing was published.`);
    }
}

async function main([what, tag], options = {}) {
    const { fetch, log = console.log, error = console.error } = options;
    try {
        checkTag(tag);
        if (what === 'ready') {
            checkReady(tag, options.changelog ?? fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8'));
        } else if (Object.hasOwn(ADDRESSES, what)) {
            log(await isPresent(what, tag, fetch) ? 'present' : 'absent');
        } else {
            throw new Error(`"${what}" is not one of: ready, ${Object.keys(ADDRESSES).join(', ')}.`);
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

module.exports = { main, newestVersion, isPresent, gitlabFile, request, checkTag, fileName, GITLAB_PROJECT, GITLAB_API };
