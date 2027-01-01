'use strict';

/**
 * The privacy notice must describe what the file tools do with object data, and what the
 * connector does with a file saved in the sandbox.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../hosted/app');
const { testConfig } = require('./hosted/helpers');

const privacyFile = fs.readFileSync(path.join(__dirname, '..', '..', 'PRIVACY.md'), 'utf8');
const privacy = privacyFile.replace(/\s+/g, ' ');

const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'README.md'), 'utf8').replace(/\s+/g, ' ');

describe('the README privacy summary and the file tools', () => {
    test('does not claim stored objects never pass through this software', () => {
        expect(readme).not.toMatch(/never pass through/i);
    });

    test('says get_object returns text to the assistant and put_object uploads', () => {
        expect(readme).toMatch(/get_object. returns up to 1 MiB of an object's text to your assistant/);
        expect(readme).toMatch(/put_object. uploads the text or local file you name to your own S3 endpoint/);
    });
});

describe('PRIVACY.md and the file tools', () => {
    test('does not claim stored objects never pass through this software', () => {
        expect(privacy).not.toMatch(/never pass through this software/i);
    });

    test('says get_object returns content and put_object uploads through this process', () => {
        expect(privacy).toMatch(/get_object. returns an object's text to the assistant/);
        expect(privacy).toMatch(/put_object. reads the text or the local file you name and uploads it/);
    });

    test('keeps Relayer management requests separate from object data', () => {
        expect(privacy).toMatch(/Relayer management requests carry no stored objects/);
    });
});

describe('the package and the connector', () => {
    const CONNECTOR = '## The XNS Cloud Storage connector';

    test('PRIVACY.md keeps the package\'s part first, then the connector\'s, each with its own facts', () => {
        expect(privacyFile.match(/^## .*$/gm)).toEqual([
            '## What this software is', '## The server collects nothing', '## What leaves your machine, and where it goes',
            '## What stays on your machine', '## Network boundary', '## Stopping it', CONNECTOR, '## Contact',
        ]);
        const [packagePart, rest] = privacy.split(CONNECTOR);
        const connectorPart = rest.split('## Contact')[0];
        for (const fact of [
            'It runs on your own machine and collects nothing.',
            'Files in your own storage go between your machine and your own endpoint, not through XNS.',
        ]) expect(packagePart).toContain(fact);
        for (const fact of [
            'What you save in the sandbox passes through the connector to our demo server.',
            'The contents are deleted when the sandbox ends: after 30 minutes without use, and after 2 hours at most.',
            'File names can stay in access logs for 30 days.',
            'Files in your own storage never touch the connector.',
            'The connector\'s own log holds the time, the tool, a code derived from your account if you signed in, the outcome and how long it took. It never holds file contents or names.',
        ]) expect(connectorPart).toContain(fact);
    });

    test('the connector\'s notice is the sandbox change, in the policy page\'s words', () => {
        const { messages } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hosted', 'data', 'messages.json'), 'utf8'));
        expect(messages).toEqual([{
            title: 'Privacy policy update',
            text: 'From the effective date of our privacy policy, a file you save in the connector\'s sandbox passes through the connector to our demo server. It is deleted when the sandbox ends: after 30 minutes without use, and after 2 hours at most. File names can stay in access logs for 30 days. Files in your own storage never touch the connector.',
            link: 'https://xns.tech/privacy-policy',
            through: '2027-03-31',
        }]);
    });

    test('a notice that links anywhere but xns.tech stops the server at start', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xns-notice-'));
        const messagesFile = path.join(dir, 'messages.json');
        const startWith = (link) => {
            fs.writeFileSync(messagesFile, JSON.stringify({ messages: [{ title: 'a', text: 'a', link }] }));
            return () => createApp({ config: testConfig({ messagesFile }), verifier: {}, logWrite: () => {}, diagnosticWrite: () => {} });
        };
        try {
            expect(startWith('https://xns.tech/privacy-policy')).not.toThrow();
            for (const link of ['https://console.xns.tech/', 'https://xns.tech.example.com/']) expect(startWith(link)).toThrow('link must start with https://xns.tech/');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
