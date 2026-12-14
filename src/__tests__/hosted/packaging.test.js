'use strict';

const fs = require('fs');
const path = require('path');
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

    test('the MCPB bundle excludes src/hosted and the hosted Dockerfile', () => {
        const lines = read('.mcpbignore').split('\n').map((line) => line.trim());
        expect(lines).toContain('src/hosted/');
        expect(lines).toContain('Dockerfile.hosted');
    });

    test('the stdio entry point does not load the hosted code', () => {
        expect(read('src/index.js')).not.toMatch(/hosted/);
        expect(read('Dockerfile')).not.toMatch(/hosted/);
    });

    test('the hosted image is node 24 alpine, non-root, and starts the hosted entry', () => {
        const dockerfile = read('Dockerfile.hosted');
        expect(dockerfile).toMatch(/^FROM node:24-alpine$/m);
        expect(dockerfile).toMatch(/^USER node$/m);
        expect(dockerfile).toMatch(/^ENV PORT=8080$/m);
        expect(dockerfile).toMatch(/ENTRYPOINT \["node", "src\/hosted\/index.js"\]/);
    });

    test('the vendored files match the checksums in SOURCES.md', () => {
        const crypto = require('crypto');
        const sources = read('src/hosted/data/SOURCES.md');
        for (const file of ['pricing.json', 'competitors.json', 'cloud-init.yaml']) {
            const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'src/hosted/data', file))).digest('hex');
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
