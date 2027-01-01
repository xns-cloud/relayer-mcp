'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMessageSource, parseMessages, DEFAULT_FILE } = require('../../hosted/messages');

const DAY_MS = 24 * 60 * 60 * 1000;

describe('messages file', () => {
    let dir;
    let file;
    let stamp;

    function write(content) {
        stamp += 1000;
        fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify({ messages: content }));
        fs.utimesSync(file, stamp, stamp);
    }

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xns-messages-'));
        file = path.join(dir, 'messages.json');
        stamp = 1000;
    });

    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    test('the list shipped in the image holds the privacy notice through 2027-03-31', () => {
        const on = (day) => createMessageSource({ file: DEFAULT_FILE, now: () => Date.parse(`${day}T12:00:00Z`) }).current({ newAccount: true });
        expect(on('2027-03-31')).toEqual([{
            title: 'Privacy policy update',
            text: 'From the effective date of our privacy policy, a file you save in the connector\'s sandbox passes through the connector to our demo server. It is deleted when the sandbox ends: after 30 minutes without use, and after 2 hours at most. File names can stay in access logs for 30 days. Files in your own storage never touch the connector.',
            link: 'https://xns.tech/privacy-policy',
        }]);
        expect(on('2027-04-01')).toEqual([]);
    });

    test('a message shows from its first day through its last day, counted in UTC', () => {
        write([{ title: 'Offer', text: 'Ends soon.', from: '2026-12-10', through: '2026-12-12' }]);
        let clock = Date.UTC(2026, 11, 9, 23, 59, 59);
        const source = createMessageSource({ file, now: () => clock });
        const shown = () => source.current({ newAccount: false }).length;
        expect(shown()).toBe(0);
        clock = Date.UTC(2026, 11, 10, 0, 0, 0);
        expect(shown()).toBe(1);
        clock = Date.UTC(2026, 11, 12, 23, 59, 59);
        expect(shown()).toBe(1);
        clock += 1000;
        expect(shown()).toBe(0);
    });

    test('a message with only one end of the window is open on the other', () => {
        write([
            { title: 'Since', text: 'a', from: '2026-12-10' },
            { title: 'Until', text: 'b', through: '2026-12-10' },
        ]);
        let clock = Date.UTC(2026, 11, 10) - DAY_MS;
        const source = createMessageSource({ file, now: () => clock });
        const titles = () => source.current({ newAccount: false }).map((message) => message.title);
        expect(titles()).toEqual(['Until']);
        clock += DAY_MS;
        expect(titles()).toEqual(['Since', 'Until']);
        clock += DAY_MS;
        expect(titles()).toEqual(['Since']);
    });

    test('only the title, text and link reach the answer, and a message without a link has none', () => {
        write([
            { title: 'A', text: 'a', link: 'https://xns.tech/demo', audience: 'new_accounts', from: '2026-01-01', note: 'internal' },
            { title: 'B', text: 'b' },
        ]);
        const source = createMessageSource({ file, now: () => Date.UTC(2026, 11, 16) });
        expect(source.current({ newAccount: true })).toEqual([{ title: 'A', text: 'a', link: 'https://xns.tech/demo' }, { title: 'B', text: 'b' }]);
        expect(source.current({ newAccount: false })).toEqual([{ title: 'B', text: 'b' }]);
    });

    test.each([
        ['not JSON', '{'],
        ['no messages list', '{}'],
        ['a list at the top', '[]'],
        ['a message that is not an object', { messages: ['hello'] }],
        ['no title', { messages: [{ text: 'a' }] }],
        ['a blank title', { messages: [{ title: '  ', text: 'a' }] }],
        ['a title over 80 characters', { messages: [{ title: 'x'.repeat(81), text: 'a' }] }],
        ['a text over 500 characters', { messages: [{ title: 'a', text: 'x'.repeat(501) }] }],
        ['an http link', { messages: [{ title: 'a', text: 'a', link: 'http://xns.tech/' }] }],
        ['a link with a sign-in', { messages: [{ title: 'a', text: 'a', link: 'https://user:pw@xns.tech/' }] }],
        ['a link that is not a URL', { messages: [{ title: 'a', text: 'a', link: 'xns.tech/demo' }] }],
        ['an unknown audience', { messages: [{ title: 'a', text: 'a', audience: 'staff' }] }],
        ['a date in another form', { messages: [{ title: 'a', text: 'a', from: '12/10/2026' }] }],
        ['a day that does not exist', { messages: [{ title: 'a', text: 'a', from: '2026-02-30' }] }],
        ['a month that does not exist', { messages: [{ title: 'a', text: 'a', through: '2026-13-01' }] }],
        ['a start after the end', { messages: [{ title: 'a', text: 'a', from: '2026-12-20', through: '2026-12-19' }] }],
        ['six messages', { messages: Array.from({ length: 6 }, () => ({ title: 'a', text: 'a' })) }],
    ])('refuses %s', (_label, content) => {
        expect(() => parseMessages(typeof content === 'string' ? content : JSON.stringify(content))).toThrow();
    });

    test('a leap day and a window of one day are accepted', () => {
        const messages = [{ title: 'a', text: 'a', from: '2028-02-29', through: '2028-02-29' }];
        expect(parseMessages(JSON.stringify({ messages }))).toHaveLength(1);
    });

    test('five messages at the length limits are accepted', () => {
        const messages = Array.from({ length: 5 }, () => ({ title: 'x'.repeat(80), text: 'y'.repeat(500) }));
        expect(parseMessages(JSON.stringify({ messages }))).toHaveLength(5);
    });

    test('a bad edit is logged and the last good list stays in use until the file is fixed', () => {
        const failures = [];
        write([{ title: 'Good', text: 'a' }]);
        const source = createMessageSource({ file, logFailure: (event, err) => failures.push([event, err.message]) });
        const titles = () => source.current({ newAccount: false }).map((message) => message.title);
        expect(titles()).toEqual(['Good']);

        write('{ broken');
        expect(titles()).toEqual(['Good']);
        expect(titles()).toEqual(['Good']);
        expect(failures).toHaveLength(1);
        expect(failures[0][0]).toBe('messages_reload_failed');

        fs.rmSync(file);
        expect(titles()).toEqual(['Good']);
        expect(titles()).toEqual(['Good']);
        expect(failures).toHaveLength(2);

        write([{ title: 'Fixed', text: 'a' }]);
        expect(titles()).toEqual(['Fixed']);
    });

    test('an edit that keeps the file size and change time is still picked up', () => {
        write([{ title: 'Old', text: 'a' }]);
        const source = createMessageSource({ file });
        const titles = () => source.current({ newAccount: false }).map((message) => message.title);
        expect(titles()).toEqual(['Old']);

        fs.writeFileSync(file, JSON.stringify({ messages: [{ title: 'New', text: 'a' }] }));
        fs.utimesSync(file, stamp, stamp);
        expect(titles()).toEqual(['New']);
    });

    test('a file caught halfway through a save is read again and loads once it is whole', () => {
        const failures = [];
        write([{ title: 'Good', text: 'a' }]);
        const source = createMessageSource({ file, logFailure: (event) => failures.push(event) });
        const titles = () => source.current({ newAccount: false }).map((message) => message.title);

        const whole = JSON.stringify({ messages: [{ title: 'New', text: 'a' }] });
        const half = whole.slice(0, 20).padEnd(whole.length, ' ');
        write(half);
        expect(titles()).toEqual(['Good']);

        // The finished save has the same size and change time as the half-written one.
        fs.writeFileSync(file, whole);
        fs.utimesSync(file, stamp, stamp);
        expect(titles()).toEqual(['New']);
        expect(failures).toEqual(['messages_reload_failed']);
    });
});
