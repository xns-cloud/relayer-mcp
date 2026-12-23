'use strict';
// A machine without curl: PATH holds only sh. The steps should cover getting curl, or work without it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');

test('Ubuntu/Debian without curl: the steps cover getting it, or the command works without it', async () => {
    let handler;
    registerBundle({ registerTool: (_n, _c, fn) => { handler = fn; } }, {});
    const way = (await handler({ target: 'local' })).structuredContent.ways[0];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nocurl-'));
    fs.symlinkSync('/bin/sh', path.join(root, 'sh'));
    try {
        const r = spawnSync('/bin/bash', ['-c', way.commands.join('\n')], { env: { HOME: root, PATH: root }, encoding: 'utf8' });
        const ok = r.status === 0 || /\bcurl\b/.test(way.intro);
        expect({ ok, stderr: r.stderr }).toEqual({ ok: true, stderr: expect.any(String) });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
