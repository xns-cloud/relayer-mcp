'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = path.join(__dirname, 'data', 'messages.json');
const MAX_MESSAGES = 5;
const MAX_TITLE = 80;
const MAX_TEXT = 500;
const AUDIENCES = ['everyone', 'new_accounts'];
const LINK_PREFIX = 'https://xns.tech/';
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
    // The parsed form is compared, so a sign-in, a port or another host in the address is refused.
    if (!parsed.href.startsWith(LINK_PREFIX)) throw new Error(`link must start with ${LINK_PREFIX}`);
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
 * stops the server, and again on every call, where a bad file is logged once and the last good
 * list stays in use. The file is small and its text is compared, so an edit is seen whatever its
 * size or change time, and one caught halfway through a save is picked up when the save finishes.
 *
 * @param {{file?: string, now?: () => number, logFailure?: (event:string, err:Error) => void}} [options]
 * @returns {{current: (who: {newAccount: boolean}) => Array<{title:string, text:string, link?:string}>}}
 */
function createMessageSource({ file = DEFAULT_FILE, now = Date.now, logFailure = () => {} } = {}) {
    let loadedText = fs.readFileSync(file, 'utf8');
    let messages = parseMessages(loadedText);
    // The text last refused, null for a file that could not be read, undefined for no failure.
    let failedText;

    function refresh() {
        let text = null;
        try {
            text = fs.readFileSync(file, 'utf8');
            if (text !== loadedText) {
                messages = parseMessages(text);
                loadedText = text;
            }
            failedText = undefined;
        } catch (err) {
            if (text !== failedText) logFailure('messages_reload_failed', err);
            failedText = text;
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
