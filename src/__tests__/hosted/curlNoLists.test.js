'use strict';
// A fresh Ubuntu/Debian with no curl and no package lists yet. apt-get is a stand-in that, like the
// real one, cannot find a package until "apt-get update" has run (exit 100).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');

test('the "If curl is missing" command gets curl on a machine whose package lists are empty', async () => {
    let handler;
    registerBundle({ registerTool: (_n, _c, fn) => { handler = fn; } }, {});
    const { intro } = (await handler({ target: 'local' })).structuredContent.ways[0];
    const line = /If curl is missing, run (.*?)\. The command/.exec(intro)[1];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lists-'));
    const script = (name, body) => fs.writeFileSync(path.join(root, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    script('sudo', 'exec "$@"');
    script('apt-get', `if [ "$1" = update ]; then touch ${root}/lists; exit 0; fi
if [ ! -e ${root}/lists ]; then echo "E: Unable to locate package curl" >&2; exit 100; fi
case " $* " in *" curl "*) touch ${root}/curl-installed ;; esac`);
    try {
        const r = spawnSync('bash', ['-c', line], { env: { ...process.env, PATH: `${root}:${process.env.PATH}` }, encoding: 'utf8' });
        expect({ line, status: r.status, stderr: r.stderr }).toEqual({ line, status: 0, stderr: '' });
        expect(fs.existsSync(path.join(root, 'curl-installed'))).toBe(true);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
