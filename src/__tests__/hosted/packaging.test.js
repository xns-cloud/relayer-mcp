'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createRequire } = require('module');
const { loadConfig } = require('../../hosted/config');

const root = path.resolve(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json'));

describe('hosted code stays out of the published packages', () => {
    test('the npm files list does not reach src/hosted', () => {
        for (const entry of pkg.files) {
            expect(path.normalize(entry).startsWith(path.join('src', 'hosted'))).toBe(false);
            expect(entry).not.toBe('src/');
        }
    });

    // The bundle is packed from the whole folder, so each folder it must not carry is listed.
    test('the MCPB bundle excludes src/hosted, the hosted Dockerfile and the release and trial scripts', () => {
        const lines = read('.mcpbignore').split('\n').map((line) => line.trim());
        expect(lines).toEqual(expect.arrayContaining(['src/hosted/', 'Dockerfile.hosted', 'hosted/', 'ci/', 'scripts/']));
    });

    test('no shipped file loads the hosted code', () => {
        const shipped = [];
        const walk = (entry) => {
            const full = path.join(root, entry);
            if (fs.statSync(full).isDirectory()) {
                fs.readdirSync(full).forEach((name) => walk(path.join(entry, name)));
            } else if (full.endsWith('.js')) {
                shipped.push(entry);
            }
        };
        pkg.files.filter((entry) => entry.startsWith('src/')).forEach(walk);
        expect(shipped.length).toBeGreaterThan(20);
        for (const file of shipped) {
            expect({ file, loadsHosted: /require\([^)]*hosted|from\s+['"][^'"]*hosted/.test(read(file)) }).toEqual({ file, loadsHosted: false });
        }
        expect(read('Dockerfile')).not.toMatch(/hosted/);
    });

    test('npm pack lists nothing from src/hosted or hosted/', () => {
        const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
        const paths = JSON.parse(output)[0].files.map((file) => file.path);
        expect(paths.length).toBeGreaterThan(20);
        expect(paths.filter((file) => /^(src\/hosted|hosted)\//.test(file) || file === 'Dockerfile.hosted')).toEqual([]);
    });

    test('the hosted dependencies live in hosted/package.json, not in the root package', () => {
        const hosted = JSON.parse(read('hosted/package.json'));
        expect(hosted.dependencies.express).toBeDefined();
        expect(hosted.dependencies['@modelcontextprotocol/sdk']).toBeDefined();
        expect(hosted.version).toBe(pkg.version);
        expect(hosted.mcpName).toBe('tech.xns/cloud-storage');
        for (const name of ['express', 'jose']) {
            expect(pkg.dependencies[name]).toBeUndefined();
            expect((pkg.devDependencies || {})[name]).toBeUndefined();
        }
        expect(fs.existsSync(path.join(root, 'hosted/package-lock.json'))).toBe(true);
        expect(read('.mcpbignore').split('\n').map((line) => line.trim())).toContain('hosted/');
        const dockerfile = read('Dockerfile.hosted');
        expect(dockerfile).toMatch(/^COPY hosted\/package\.json hosted\/package-lock\.json \.\/$/m);
        expect(dockerfile).not.toMatch(/^COPY package\.json/m);
    });

    test('the hosted image is node 24 alpine, non-root, and starts the hosted entry', () => {
        const dockerfile = read('Dockerfile.hosted');
        expect(dockerfile).toMatch(/^FROM node:24-alpine$/m);
        expect(dockerfile).toMatch(/^USER node$/m);
        expect(dockerfile).toMatch(/^ENV PORT=8080$/m);
        expect(dockerfile).toMatch(/ENTRYPOINT \["node", "src\/hosted\/index.js"\]/);
    });

    test('the hosted image holds every file its entry loads', () => {
        const inImage = read('Dockerfile.hosted').match(/^COPY .+$/gm).flatMap((line) => {
            const sources = line.split(/\s+/).slice(1);
            const to = sources.pop();
            return sources.map((from) => path.join(to, to.endsWith('/') ? path.basename(from) : ''));
        });
        const loaded = new Set();
        const follow = (file) => {
            if (loaded.has(file)) return;
            loaded.add(file);
            if (path.extname(file) !== '.js') return;
            const { resolve } = createRequire(path.join(root, file));
            for (const [, request] of read(file).matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
                follow(path.relative(root, resolve(request)));
            }
        };
        follow('src/hosted/index.js');

        expect([...loaded]).toEqual(expect.arrayContaining(['package.json', 'src/hosted/app.js', 'src/lib/nodeVersion.js']));
        const isInImage = (file) => inImage.some((copied) => file === copied || file.startsWith(copied + path.sep));
        expect([...loaded].filter((file) => !isInImage(file))).toEqual([]);
    });

    test('the vendored files match the checksums in SOURCES.md', () => {
        const crypto = require('crypto');
        const sources = read('src/hosted/data/SOURCES.md');
        for (const file of ['pricing.json', 'competitors.json']) {
            // Structural guard, deliberate: vendored data must match the checksums recorded in SOURCES.md.
            const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'src/hosted/data', file))).digest('hex'); // nosemgrep: mnt.e.development.code-atlas.semgrep.a1-source-text-scan
            expect(sources).toContain(digest);
        }
    });
});

describe('hosted configuration', () => {
    test('defaults to port 8080 and derives the key URL from the issuer', () => {
        const config = loadConfig({ KEYCLOAK_ISSUER: 'https://auth.example.test/realms/x/' });
        expect(config.port).toBe(8080);
        expect(config.issuer).toBe('https://auth.example.test/realms/x');
        expect(config.jwksUrl).toBe('https://auth.example.test/realms/x/protocol/openid-connect/certs');
    });

    test('reads PORT and the account service address from the environment', () => {
        const config = loadConfig({ PORT: '9090', CONSOLE_API_URL: 'https://console.example.test/ignored/path' });
        expect(config.port).toBe(9090);
        expect(config.consoleBaseUrl).toBe('https://console.example.test');
    });

    test.each([
        [{ PORT: '0' }],
        [{ PORT: 'abc' }],
        [{ KEYCLOAK_ISSUER: 'http://auth.example.test/realms/x' }],
        [{ CONSOLE_API_URL: 'http://console.example.test' }],
        [{ MCP_RESOURCE_URL: 'not a url' }],
        [{ KEYCLOAK_JWKS_URL: 'https://user:pw@auth.example.test/certs' }],
    ])('refuses %j', (env) => {
        expect(() => loadConfig(env)).toThrow();
    });
});
