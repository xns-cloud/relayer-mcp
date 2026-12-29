'use strict';

/**
 * The privacy notice must describe what the file tools do with object data.
 */

const fs = require('fs');
const path = require('path');

const privacy = fs.readFileSync(path.join(__dirname, '..', '..', 'PRIVACY.md'), 'utf8').replace(/\s+/g, ' ');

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
