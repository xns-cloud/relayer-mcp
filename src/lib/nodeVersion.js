'use strict';

// Keep this file's syntax conservative — it must PARSE on old Node versions
// (Ubuntu's default apt repo ships Node 18) so the friendly message below is
// what the user sees, not a SyntaxError from a dependency. The same goes for
// hostSystem.js, which holds the steps for each system.

const { hostSystem, adviceFor } = require('./hostSystem');

const MIN_MAJOR = 24;

/**
 * Check a Node.js version string against the package's engines floor.
 *
 * @param {string} version - e.g. process.versions.node ('18.19.1')
 * @param {object} [options] - { platform } for tests; see hostSystem.js
 * @returns {{ok: boolean, major: number, message: string|null}}
 */
function checkNodeVersion(version, options) {
    const major = parseInt(String(version).split('.')[0], 10) || 0;
    if (major >= MIN_MAJOR) {
        return { ok: true, major, message: null };
    }
    const message = [
        `relayer-mcp requires Node.js ${MIN_MAJOR} or newer — you are running v${version}.`,
        '',
    ].concat(adviceFor(hostSystem(options).platform).node, '').join('\n');
    return { ok: false, major, message };
}

module.exports = { checkNodeVersion, MIN_MAJOR };
