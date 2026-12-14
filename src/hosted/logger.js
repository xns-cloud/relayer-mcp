'use strict';

const crypto = require('crypto');

const SUB_HASH_CHARS = 12;
const KNOWN_METHODS = new Set(['initialize', 'tools/list', 'tools/call', 'ping', 'notifications/initialized']);

/** A short one-way tag for a subject, enough to count users, not to identify one. */
function hashSub(sub) {
    if (typeof sub !== 'string' || sub === '') return '-';
    return crypto.createHash('sha256').update(sub).digest('hex').slice(0, SUB_HASH_CHARS);
}

/** The JSON-RPC method name, only when it is one we know; never free text from the caller. */
function methodLabel(body) {
    if (Array.isArray(body)) return 'batch';
    const method = body && typeof body === 'object' ? body.method : undefined;
    return KNOWN_METHODS.has(method) ? method : 'other';
}

/**
 * One line per request: time, tool, hashed subject, outcome, latency. Nothing else is ever
 * passed in, so tokens, arguments and URLs cannot reach the log.
 *
 * @param {(line:string) => void} write
 */
function createRequestLogger(write = (line) => process.stdout.write(`${line}\n`)) {
    return function logRequest({ tool, sub, outcome, latencyMs }) {
        write(JSON.stringify({
            time: new Date().toISOString(),
            tool,
            sub: hashSub(sub),
            outcome,
            ms: Math.round(latencyMs),
        }));
    };
}

module.exports = { createRequestLogger, hashSub, methodLabel };
