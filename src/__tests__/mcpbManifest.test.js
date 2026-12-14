'use strict';

/**
 * MCPB bundle manifest contract tests.
 *
 * manifest.json is a FOURTH place the server's identity is written down, alongside
 * package.json, server.json, and the running server itself. The CI publish job
 * validates package.json against server.json and the release tag; it knows nothing
 * about manifest.json. Without these tests a version bump or a tool rename lands
 * green while the bundle ships stale metadata to the Connectors Directory.
 *
 * Same discipline as registryIdentity.test.js: pin the file chain AND the runtime,
 * because a file-level chain says nothing about what the server actually registers.
 */

const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(repoRoot, p), 'utf8'));

const manifest = readJson('manifest.json');
const pkg = readJson('package.json');
const serverJson = readJson('server.json');
const lock = readJson('package-lock.json');

describe('MCPB manifest: version chain', () => {
    test('manifest.json version matches package.json', () => {
        expect(manifest.version).toBe(pkg.version);
    });

    test('manifest.json version matches server.json', () => {
        expect(manifest.version).toBe(serverJson.version);
    });

    test('package-lock.json carries the same version in both places', () => {
        // npm writes the version twice; `npm version` is banned here (agents do not
        // tag), so the bump is hand-applied and the lockfile is the file that gets
        // forgotten. Regenerate with `npm install --package-lock-only`.
        expect(lock.version).toBe(pkg.version);
        expect(lock.packages[''].version).toBe(pkg.version);
    });

    test('manifest declares the MCPB schema version the CLI validates against', () => {
        expect(manifest.manifest_version).toBe('0.3');
    });
});

describe('MCPB manifest: tool list matches what the server registers', () => {
    const registeredTools = require('../index').server._registeredTools;
    const registeredNames = Object.keys(registeredTools).sort();
    const manifestNames = manifest.tools.map((t) => t.name).sort();

    test('every registered tool appears in manifest.json', () => {
        expect(manifestNames).toEqual(registeredNames);
    });

    test('no manifest tool is missing a description', () => {
        const undescribed = manifest.tools.filter((t) => !t.description || !t.description.trim());
        expect(undescribed).toEqual([]);
    });
});

describe('configuration variables are declared where clients read them', () => {
    const NAMES = ['XNS_RELAYER_URL', 'XNS_S3_ENDPOINT', 'XNS_PROFILE'];

    test('manifest.json passes each variable from an optional user_config entry', () => {
        for (const name of NAMES) {
            const match = /^\$\{user_config\.(\w+)\}$/.exec(manifest.server.mcp_config.env?.[name] || '');
            expect(match).not.toBeNull();
            expect(manifest.user_config[match[1]]).toMatchObject({ type: 'string', required: false });
        }
    });

    test('server.json lists each variable as optional', () => {
        const declared = serverJson.packages[0].environmentVariables || [];
        expect(declared.map((v) => v.name).sort()).toEqual([...NAMES].sort());
        for (const v of declared) {
            expect(v.isRequired).toBe(false);
            expect(v.description).toBeTruthy();
        }
    });
});

describe('MCPB manifest: fields the directory review reads', () => {
    test('entry point exists on disk', () => {
        expect(fs.existsSync(path.join(repoRoot, manifest.server.entry_point))).toBe(true);
    });

    test('a privacy policy URL is declared over https', () => {
        expect(Array.isArray(manifest.privacy_policies)).toBe(true);
        expect(manifest.privacy_policies.length).toBeGreaterThan(0);
        manifest.privacy_policies.forEach((url) => expect(url).toMatch(/^https:\/\//));
    });

    test('license matches package.json', () => {
        expect(manifest.license).toBe(pkg.license);
    });
});
