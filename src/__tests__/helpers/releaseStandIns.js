'use strict';

/**
 * releaseStandIns.js — stand-ins for the four places a release goes to, so the scripts
 * in ci/ run without the network: npm, the MCP Registry, GitLab and GitHub.
 */

const crypto = require('crypto');
const zlib = require('zlib');

const GITLAB_API = 'https://gitlab.com/api/v4/projects/scpcorp%2Frelayer-mcp';
const GITHUB_API = 'https://api.github.com/repos/xns-cloud/relayer-mcp';
const GITHUB_UPLOADS = 'https://uploads.github.com/repos/xns-cloud/relayer-mcp';
const GITHUB_DOWNLOADS = 'https://github.com/xns-cloud/relayer-mcp/releases/download';

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const notFound = () => json({ message: 'Not Found' }, 404);

/** A zip archive of the files, compressed as the bundle's own are. */
function zipOf(files) {
    const local = [];
    const central = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = zlib.deflateRawSync(text);
        const shared = Buffer.alloc(26);
        shared.writeUInt16LE(20, 0);
        shared.writeUInt16LE(8, 4);
        shared.writeUInt32LE(zlib.crc32(text), 10);
        shared.writeUInt32LE(data.length, 14);
        shared.writeUInt32LE(Buffer.byteLength(text), 18);
        shared.writeUInt16LE(Buffer.byteLength(name), 22);
        const entry = Buffer.alloc(14);
        entry.writeUInt32LE(offset, 10);
        local.push(Buffer.from('PK\x03\x04', 'latin1'), shared, Buffer.from(name), data);
        central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, entry, Buffer.from(name));
        offset += 30 + Buffer.byteLength(name) + data.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(18);
    end.writeUInt16LE(Object.keys(files).length, 4);
    end.writeUInt16LE(Object.keys(files).length, 6);
    end.writeUInt32LE(directory.length, 8);
    end.writeUInt32LE(offset, 12);
    return Buffer.concat([...local, directory, Buffer.from('PK\x05\x06', 'latin1'), end]);
}

/** A desktop file whose manifest says this version. */
const desktopFile = (version) => zipOf({ 'src/index.js': '// the server\n', 'manifest.json': JSON.stringify({ name: 'relayer-mcp', version }) });

/**
 * The web as a release script finds it. `npm` and `registry` are the status they answer
 * with ('none': no answer). `gitlab` is that status or the release's links, and
 * `linkChange` the status a changed link gets. `files` maps an address on GitLab to its
 * bytes. `tags`, `releases` and `downloads` (bytes by address) are what GitHub holds. Every request is kept in `calls`; the clock moves only when a script sleeps.
 */
function web({ npm = 200, registry = 200, gitlab = 404, linkChange = 200, files = {}, tags = [], releases = [], downloads = {} } = {}) {
    const calls = [];
    const lines = { log: [], error: [] };
    let clock = 0;
    let nextId = 900;
    const answerWith = (status) => {
        if (status === 'none') throw new TypeError('fetch failed');
        return json({}, status);
    };

    function onGithub(method, url, body) {
        const [, route] = url.split(GITHUB_API);
        if (route.startsWith('/git/ref/tags/')) return tags.includes(route.split('/').pop()) ? json({ ref: route.slice(5) }) : notFound();
        // As GitHub does: a draft has no address by tag, and shows only in the list.
        if (route.startsWith('/releases/tags/')) {
            const published = releases.find((r) => !r.draft && r.tag_name === route.split('/').pop());
            return published ? json(published) : notFound();
        }
        if (route.startsWith('/releases/assets/')) {
            for (const release of releases) release.assets = release.assets.filter((asset) => `${asset.id}` !== route.split('/').pop());
            return new Response(null, { status: 204 });
        }
        if (route.startsWith('/releases?')) return json(releases);
        if (route === '/releases' && method === 'POST') {
            const release = { id: nextId++, assets: [], ...JSON.parse(body) };
            release.upload_url = `${GITHUB_UPLOADS}/releases/${release.id}/assets{?name,label}`;
            releases.push(release);
            return json(release, 201);
        }
        const release = releases.find((r) => route === `/releases/${r.id}`);
        if (!release || method !== 'PATCH') return notFound();
        return json(Object.assign(release, JSON.parse(body)));
    }

    function upload(url, body) {
        const { pathname, searchParams } = new URL(url);
        const release = releases.find((r) => pathname.endsWith(`/releases/${r.id}/assets`));
        const name = searchParams.get('name');
        if (release.assets.some((asset) => asset.name === name)) return json({ message: 'already_exists' }, 422);
        const asset = { id: nextId++, name, state: 'uploaded', size: body.length };
        release.assets.push(asset);
        return json(asset, 201);
    }

    async function fetch(url, { method = 'GET', headers = {}, body } = {}) {
        calls.push({ method, url, headers, body });
        if (url.startsWith('https://registry.npmjs.org/')) return answerWith(npm);
        if (url.startsWith('https://registry.modelcontextprotocol.io/')) return answerWith(registry);
        if (url.startsWith(GITHUB_API)) return onGithub(method, url, body);
        if (url.startsWith(GITHUB_UPLOADS)) return upload(url, body);
        if (url.startsWith(GITHUB_DOWNLOADS)) return downloads[url] ? new Response(downloads[url]) : notFound();
        if (files[url]) return new Response(files[url]);
        if (url.startsWith(GITLAB_API)) {
            if (method === 'POST') return json({}, 201);
            if (method === 'PUT') return linkChange === 200 ? json({ id: 5, ...JSON.parse(body) }) : answerWith(linkChange);
            return Array.isArray(gitlab) ? json({ assets: { links: gitlab } }) : answerWith(gitlab);
        }
        return notFound();
    }

    return {
        calls,
        releases,
        lines,
        writes: () => calls.filter(({ method }) => method !== 'GET'),
        minutes: () => clock / 60_000,
        options: {
            fetch,
            now: () => clock,
            sleep: async (ms) => { clock += ms; },
            log: (line) => lines.log.push(line),
            error: (line) => lines.error.push(line),
        },
    };
}

module.exports = { web, desktopFile, sha256, GITLAB_API, GITHUB_API, GITHUB_UPLOADS, GITHUB_DOWNLOADS };
