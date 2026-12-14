'use strict';

/**
 * The privacy notice must describe what the file tools do with object data.
 */

const fs = require('fs');
const path = require('path');

const privacy = fs.readFileSync(path.join(__dirname, '..', '..', 'PRIVACY.md'), 'utf8').replace(/\s+/g, ' ');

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
