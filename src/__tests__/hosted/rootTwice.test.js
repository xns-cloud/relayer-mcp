'use strict';
// Runs the "Signed in as root?" line from the Ubuntu/Debian intro. apt-get, adduser, usermod and
// su are stand-ins, and so is id, which knows only the users adduser made; adduser refuses an existing user with exit 1, as Debian's does.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');

test('root: following the switch-user line again, after the user exists, still switches to that user', async () => {
    let handler;
    registerBundle({ registerTool: (_n, _c, fn) => { handler = fn; } }, {});
    const { intro } = (await handler({ target: 'local' })).structuredContent.ways[0];
    const line = /Switch to a user first: (.*? su - xns)\./.exec(intro)[1];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'root-'));
    const log = path.join(root, 'log');
    const script = (name, body) => fs.writeFileSync(path.join(root, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    script('apt-get', 'exit 0');
    script('adduser', `if [ -e ${root}/user-$1 ]; then echo "adduser: The user $1 already exists." >&2; exit 1; fi\ntouch ${root}/user-$1`);
    script('id', `[ -e ${root}/user-$1 ]`);
    script('usermod', `echo "usermod $*" >> ${log}`);
    script('su', `echo "su $*" >> ${log}`);
    const run = () => spawnSync('bash', ['-c', line], { env: { ...process.env, PATH: `${root}:${process.env.PATH}` }, encoding: 'utf8' });
    try {
        expect(run().status).toBe(0);
        fs.writeFileSync(log, '');
        const again = run();
        expect({ stderr: again.stderr, ran: fs.readFileSync(log, 'utf8') }).toEqual({ stderr: expect.any(String), ran: expect.stringContaining('su - xns') });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
