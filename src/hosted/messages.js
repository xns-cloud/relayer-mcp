'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = path.join(__dirname, 'data', 'messages.json');
const MAX_MESSAGES = 5;
const MAX_TITLE = 80;
const MAX_TEXT = 500;
const AUDIENCES = ['everyone', 'new_accounts'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function requireText(value, name, max) {
    if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
        throw new Error(`${name} must be text of 1 to ${max} characters`);
    }
    return value;
}

// A day that exists: 2026-02-30 and 2026-13-01 have the right form and are refused.
function isRealDay(value) {
    if (typeof value !== 'string' || !DAY.test(value)) return false;
    const time = Date.parse(`${value}T00:00:00Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function optionalDay(value, name) {
    if (value === undefined) return null;
    if (!isRealDay(value)) throw new Error(`${name} must be a real date written YYYY-MM-DD`);
    return value;
}

function optionalLink(value) {
    if (value === undefined) return null;
    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        throw new Error('link must be a valid URL');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('link must be a plain https URL');
    return parsed.href;
}

function parseMessage(entry, index) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`message ${index + 1} must be an object`);
    try {
        const audience = entry.audience === undefined ? 'everyone' : entry.audience;
        if (!AUDIENCES.includes(audience)) throw new Error(`audience must be one of: ${AUDIENCES.join(', ')}`);
        const from = optionalDay(entry.from, 'from');
        const through = optionalDay(entry.through, 'through');
        if (from && through && from > through) throw new Error('from must not be later than through');
        return {
            title: requireText(entry.title, 'title', MAX_TITLE),
            text: requireText(entry.text, 'text', MAX_TEXT),
            link: optionalLink(entry.link),
            audience,
            from,
            through,
        };
    } catch (err) {
        throw new Error(`message ${index + 1}: ${err.message}`, { cause: err });
    }
}

/** Reads a messages file. Throws when it is missing, unreadable or holds anything unexpected. */
function parseMessages(text) {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || !Array.isArray(data.messages)) throw new Error('the file must hold {"messages": [...]}');
    if (data.messages.length > MAX_MESSAGES) throw new Error(`at most ${MAX_MESSAGES} messages are allowed`);
    return data.messages.map(parseMessage);
}

/**
 * The notices set_up_xns_account adds to its answer: an offer, a deadline, a link. They live in
 * a JSON file, so they change without a new build. The file is read at start, where a bad file
 * stops the server, and again whenever it changes on disk, where a bad file is logged once and
 * the last good list stays in use. A file that cannot be read is tried again on the next call,
 * so one caught halfway through a save is picked up when the save finishes.
 *
 * @param {{file?: string, now?: () => number, logFailure?: (event:string, err:Error) => void}} [options]
 * @returns {{current: (who: {newAccount: boolean}) => Array<{title:string, text:string, link?:string}>}}
 */
function createMessageSource({ file = DEFAULT_FILE, now = Date.now, logFailure = () => {} } = {}) {
    function fileState() {
        const stat = fs.statSync(file);
        return `${stat.mtimeMs}:${stat.size}`;
    }

    let loadedState = fileState();
    let messages = parseMessages(fs.readFileSync(file, 'utf8'));
    let failedState = null;

    function refresh() {
        let state = 'unreadable';
        try {
            state = fileState();
            if (state !== loadedState) {
                messages = parseMessages(fs.readFileSync(file, 'utf8'));
                loadedState = state;
            }
            failedState = null;
        } catch (err) {
            if (state !== failedState) logFailure('messages_reload_failed', err);
            failedState = state;
        }
    }

    function current({ newAccount }) {
        refresh();
        const today = new Date(now()).toISOString().slice(0, 10);
        return messages
            .filter((message) => message.audience === 'everyone' || newAccount)
            .filter((message) => (!message.from || message.from <= today) && (!message.through || today <= message.through))
            .map(({ title, text, link }) => (link ? { title, text, link } : { title, text }));
    }

    return { current };
}

module.exports = { createMessageSource, parseMessages, DEFAULT_FILE };
