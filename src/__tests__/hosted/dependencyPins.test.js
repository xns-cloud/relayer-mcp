'use strict';

const path = require('path');

const root = path.join(__dirname, '..', '..', '..');
const rootLock = require(path.join(root, 'package-lock.json'));
const hostedPackage = require(path.join(root, 'hosted', 'package.json'));
const hostedLock = require(path.join(root, 'hosted', 'package-lock.json'));

// The image installs from hosted/, the tests run against the root install. Keeping both on
// the same versions means the image runs what the tests ran.
describe('hosted dependency pins', () => {
    test.each(Object.keys(hostedPackage.dependencies))('%s is pinned to the exact version the root tests use', (name) => {
        const pinned = hostedPackage.dependencies[name];
        expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
        expect(rootLock.packages[`node_modules/${name}`].version).toBe(pinned);
    });

    test('every package in the hosted lock has the same version as in the root lock', () => {
        const mismatches = Object.entries(hostedLock.packages)
            .filter(([location]) => location !== '')
            .filter(([location, entry]) => !rootLock.packages[location] || rootLock.packages[location].version !== entry.version)
            .map(([location]) => location);
        expect(mismatches).toEqual([]);
    });
});
