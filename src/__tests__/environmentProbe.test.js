'use strict';

const nodeFs = require('fs');

describe('environmentProbe', () => {
    function createFakeFs({ dockerenv = false, cgroupContent = null, systemd = true } = {}) {
        return {
            accessSync: jest.fn().mockImplementation((path) => {
                if (path === '/.dockerenv' && !dockerenv) {
                    throw new Error('ENOENT');
                }
                if (path === '/run/systemd/system' && !systemd) {
                    throw new Error('ENOENT');
                }
            }),
            readFileSync: jest.fn().mockImplementation((path) => {
                if (path === '/proc/1/cgroup' && cgroupContent !== null) {
                    return cgroupContent;
                }
                throw new Error('ENOENT');
            }),
            constants: nodeFs.constants,
        };
    }

    test('ephemeral true: /.dockerenv + no systemd', () => {
        const { environmentProbe } = require('../lib/environmentProbe');
        const result = environmentProbe({
            fs: createFakeFs({ dockerenv: true, systemd: false }),
            pid: 42,
        });

        expect(result.ephemeral).toBe(true);
        expect(result.signals.length).toBeGreaterThanOrEqual(2);
    });

    test('ephemeral true: cgroup references docker + no systemd', () => {
        const { environmentProbe } = require('../lib/environmentProbe');
        const result = environmentProbe({
            fs: createFakeFs({
                cgroupContent: '12:devices:/docker/abc123\n',
                systemd: false,
            }),
            pid: 42,
        });

        expect(result.ephemeral).toBe(true);
        expect(result.signals).toEqual(
            expect.arrayContaining([
                expect.stringContaining('container runtime'),
                expect.stringContaining('systemd'),
            ])
        );
    });

    test('ephemeral false: native host with systemd', () => {
        const { environmentProbe } = require('../lib/environmentProbe');
        const result = environmentProbe({
            fs: createFakeFs({ systemd: true }),
            pid: 42,
        });

        expect(result.ephemeral).toBe(false);
    });

    test('ephemeral false: single signal alone does not trigger', () => {
        const { environmentProbe } = require('../lib/environmentProbe');
        const result = environmentProbe({
            fs: createFakeFs({ dockerenv: true, systemd: true }),
            pid: 42,
        });

        expect(result.ephemeral).toBe(false);
        expect(result.signals.length).toBe(1);
    });

    test('cgroup with kubepods is detected', () => {
        const { environmentProbe } = require('../lib/environmentProbe');
        const result = environmentProbe({
            fs: createFakeFs({
                cgroupContent: '1:name=systemd:/kubepods/burstable/pod123\n',
                systemd: false,
            }),
            pid: 42,
        });

        expect(result.ephemeral).toBe(true);
        expect(result.signals).toEqual(
            expect.arrayContaining([
                expect.stringContaining('container runtime'),
            ])
        );
    });

    test('signals array describes each detected indicator', () => {
        const { environmentProbe } = require('../lib/environmentProbe');
        const result = environmentProbe({
            fs: createFakeFs({ dockerenv: true, systemd: false }),
            pid: 42,
        });

        for (const sig of result.signals) {
            expect(typeof sig).toBe('string');
            expect(sig.length).toBeGreaterThan(0);
        }
    });
});

describe('isInContainer', () => {
    const { isInContainer } = require('../lib/environmentProbe');
    const probeWith = (signals) => () => ({ ephemeral: signals.length >= 2, signals });

    test('is true when the image flag is set', () => {
        expect(isInContainer({ env: { RELAYER_MCP_IN_CONTAINER: '1' }, probe: probeWith([]) })).toBe(true);
    });

    test.each([
        ['/.dockerenv exists'],
        ['/proc/1/cgroup references a container runtime'],
    ])('is true on the probe signal: %s', (signal) => {
        expect(isInContainer({ env: {}, probe: probeWith([signal]) })).toBe(true);
    });

    test('is false with no flag and no container signal', () => {
        expect(isInContainer({ env: {}, probe: probeWith([]) })).toBe(false);
    });

    test('the weak signals alone (PID 1, no systemd) do not count', () => {
        expect(isInContainer({ env: {}, probe: probeWith(['Process is PID 1', 'systemd is absent']) })).toBe(false);
    });

    test('a flag other than 1 does not count', () => {
        expect(isInContainer({ env: { RELAYER_MCP_IN_CONTAINER: '0' }, probe: probeWith([]) })).toBe(false);
    });
});
