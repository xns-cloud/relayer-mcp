'use strict';

/**
 * E-A2 annotation-presence regression test.
 *
 * Asserts all 15 tools carry explicitly-set readOnlyHint, destructiveHint,
 * and openWorldHint via server._registeredTools[name].annotations.
 *
 * Contract provenance: epic-E-A2/fixtures/tool-annotations.json (mirrored inline
 * below — see the note there).
 * A stripped annotation must fail the build (AC4).
 */

// The annotation contract. Provenance: this table is the in-repo mirror of
// epic-E-A2/fixtures/tool-annotations.json, the scoping artifact that carries the
// per-tool evidence for each hint. It is inlined rather than read from that file
// because this package is published to npm and its test suite must run in CI with
// no sprint tree mounted — a file read would be a dead branch everywhere but one
// workstation. If the two ever disagree, the fixture's evidence column is the
// argument and this table is what actually ships; reconcile deliberately.
const fixtureData = {
    tools: [
        { name: 'check_prerequisites',   readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'start_registration',    readOnlyHint: true,  destructiveHint: false, openWorldHint: false },
        { name: 'check_email_verified',  readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'install_relayer',       readOnlyHint: false, destructiveHint: true,  openWorldHint: true },
        { name: 'check_relayer_health',  readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'start_claim',           readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        { name: 'check_claim_status',    readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'get_host_tags',         readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'configure_vpd',         readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        { name: 'verify_storage',        readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        { name: 'setup_cli_credentials', readOnlyHint: false, destructiveHint: true,  openWorldHint: true },
        { name: 'describe_settings',     readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'update_settings',       readOnlyHint: false, destructiveHint: true,  openWorldHint: true },
        { name: 'restart_service',       readOnlyHint: false, destructiveHint: true,  openWorldHint: true },
        { name: 'manage_backups',        readOnlyHint: false, destructiveHint: true,  openWorldHint: true },
        { name: 'list_buckets',          readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'list_objects',          readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'head_object',           readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'get_object',            readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'presign_url',           readOnlyHint: true,  destructiveHint: false, openWorldHint: true },
        { name: 'create_bucket',         readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        { name: 'put_object',            readOnlyHint: false, destructiveHint: true,  openWorldHint: true },
        { name: 'delete_object',         readOnlyHint: false, destructiveHint: true,  openWorldHint: true },
    ],
};

const { server } = require('../index');

const expectedByName = {};
for (const tool of fixtureData.tools) {
    expectedByName[tool.name] = {
        readOnlyHint: tool.readOnlyHint,
        destructiveHint: tool.destructiveHint,
        openWorldHint: tool.openWorldHint,
    };
}

const registeredTools = server._registeredTools;

describe('E-A2 annotation-presence contract', () => {
    test('exactly 23 tools are registered', () => {
        expect(Object.keys(registeredTools)).toHaveLength(23);
    });

    test('every registered tool has an annotations object', () => {
        for (const [name, tool] of Object.entries(registeredTools)) {
            expect(tool.annotations).toBeDefined();
            expect(typeof tool.annotations).toBe('object');
        }
    });

    // Parametrised: one test per tool so a failure names which one.
    test.each(fixtureData.tools.map((t) => t.name))(
        '%s annotations match the contract',
        (toolName) => {
            const tool = registeredTools[toolName];
            expect(tool).toBeDefined();
            expect(tool.annotations).toBeDefined();

            const expected = expectedByName[toolName];
            expect(tool.annotations.readOnlyHint).toBe(expected.readOnlyHint);
            expect(tool.annotations.destructiveHint).toBe(expected.destructiveHint);
            expect(tool.annotations.openWorldHint).toBe(expected.openWorldHint);
        },
    );

    // AC3: destructiveHint true on exactly 7 tools (create_bucket only adds, so it is not one)
    test('destructiveHint true on exactly 7 tools', () => {
        const destructive = Object.entries(registeredTools)
            .filter(([, t]) => t.annotations.destructiveHint === true)
            .map(([name]) => name)
            .sort();

        expect(destructive).toEqual([
            'delete_object',
            'install_relayer',
            'manage_backups',
            'put_object',
            'restart_service',
            'setup_cli_credentials',
            'update_settings',
        ]);
    });

    // AC2: 12 read-only / 11 mutating
    test('readOnlyHint split is 12 read-only / 11 mutating', () => {
        const readOnly = Object.entries(registeredTools)
            .filter(([, t]) => t.annotations.readOnlyHint === true);
        const mutating = Object.entries(registeredTools)
            .filter(([, t]) => t.annotations.readOnlyHint === false);

        expect(readOnly).toHaveLength(12);
        expect(mutating).toHaveLength(11);
    });

    // All three hints must be explicitly set (not relying on spec defaults)
    test('no annotation relies on MCP spec defaults (all three hints set on every tool)', () => {
        for (const [name, tool] of Object.entries(registeredTools)) {
            expect(typeof tool.annotations.readOnlyHint).toBe('boolean');
            expect(typeof tool.annotations.destructiveHint).toBe('boolean');
            expect(typeof tool.annotations.openWorldHint).toBe('boolean');
        }
    });
});
