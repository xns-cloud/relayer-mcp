'use strict';

const fs = require('fs');
const { canWriteTo, defaultInstallDir } = require('../lib/hostSystem');
const { systems } = require('./fixtures/contracts/machine-needs.json');

/** canWrite over a fake file system: { '/opt': 'writable' | 'read-only' }, any other folder is not there. */
function foldersThatAre(folders) {
    const access = (dir, mode) => {
        if (!folders[dir]) throw Object.assign(new Error('no such file or directory'), { code: 'ENOENT' });
        if (folders[dir] === 'read-only' && (mode & fs.constants.W_OK)) {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        }
    };
    return (dir) => canWriteTo(dir, access);
}

describe('default install folder', () => {
    test('a Mac: in the home folder', () => {
        expect(defaultInstallDir({ platform: 'darwin', homedir: '/Users/ana' }))
            .toBe(systems.macOS.defaultFolder.replace('~', '/Users/ana'));
    });

    test('Windows: in the home folder, with backslashes', () => {
        expect(defaultInstallDir({ platform: 'win32', homedir: 'C:\\Users\\ana' }))
            .toBe(systems.Windows.defaultFolder.replace('%USERPROFILE%', 'C:\\Users\\ana'));
    });

    describe('Linux', () => {
        const [inOpt, inHome] = systems.Linux.defaultFolder.replace('~', '/home/ana').split(' where the user can write there, else ');

        test.each([
            ['/opt is writable', { '/opt': 'writable' }, inOpt],
            ['the folder is there and writable, /opt is not', { '/opt': 'read-only', '/opt/xns-relayer': 'writable' }, inOpt],
            ['/opt is there but not writable', { '/opt': 'read-only' }, inHome],
            ['the folder is there but belongs to root', { '/opt': 'writable', '/opt/xns-relayer': 'read-only' }, inHome],
        ])('%s', (_label, folders, expected) => {
            expect(defaultInstallDir({ platform: 'linux', homedir: '/home/ana', canWrite: foldersThatAre(folders) })).toBe(expected);
        });
    });
});
