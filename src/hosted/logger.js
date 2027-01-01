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

const MAX_CAUSE_DEPTH = 4;
const MAX_STACK_CHARS = 4000;
const REDACTIONS = [
    [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
    [/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\.?[A-Za-z0-9_-]*/g, '[redacted-token]'],
    [/(https?:\/\/[^\s?#]*)[?#]\S*/gi, '$1'],
];

/** Removes bearer tokens, token-shaped strings and URL queries from text bound for the log. */
function redact(text) {
    let result = String(text);
    for (const [pattern, replacement] of REDACTIONS) result = result.replace(pattern, replacement);
    return result;
}

function describeError(err) {
    const chain = [];
    let current = err;
    for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth += 1) {
        chain.push({
            name: redact(current.name || 'Error'),
            code: current.code === undefined ? undefined : redact(current.code),
            message: redact(current.message === undefined ? current : current.message),
        });
        current = current.cause;
    }
    const stack = err && typeof err.stack === 'string' ? redact(err.stack).slice(0, MAX_STACK_CHARS) : undefined;
    return { chain, stack };
}

/**
 * Server-side diagnostics for failures whose client answer is generic: one JSON line with the
 * error chain (name, code, message of the error and each cause) and the stack, with bearer
 * tokens, token-shaped strings and URL queries removed. Callers never pass tokens or request
 * bodies; the redaction is a second guard, not the first.
 *
 * @param {(line:string) => void} write
 */
function createDiagnosticLogger(write = (line) => process.stderr.write(`${line}\n`)) {
    return function logFailure(event, err) {
        try {
            write(JSON.stringify({ time: new Date().toISOString(), event, ...describeError(err) }));
        } catch {
            // Logging must never turn a handled failure into a new one.
        }
    };
}

/**
 * One JSON line for something worth watching that is not an error: the time, the event, then the
 * fields given. Callers pass fixed words only, never anything a caller sent.
 *
 * @param {(line:string) => void} write
 */
function createEventLogger(write = (line) => process.stderr.write(`${line}\n`)) {
    return function logEvent(event, fields = {}) {
        try {
            write(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
        } catch {
            // Logging must never turn a handled failure into a new one.
        }
    };
}

module.exports = { createRequestLogger, createDiagnosticLogger, createEventLogger, redact, hashSub, methodLabel };
