'use strict';
// Runs the exact command text the tools hand out, the way a paste runs it: line by line in bash.
// Outside it: docker and sudo are stand-ins, and the real curl talks to a local server that plays the download hosts.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const registerBundle = require('../../hosted/tools/getRelayerSetupBundle');
const registerSetup = require('../../hosted/tools/setUpXnsAccount');

function handlerOf(register, options) {
    let handler;
    register({ registerTool: (_n, _c, fn) => { handler = fn; } }, options);
    return handler;
}

async function relayerCommands(system) {
    const bundle = (await handlerOf(registerBundle, {})({ target: 'local' })).structuredContent;
    return bundle.ways.find((way) => way.system === system).commands.join('\n');
}

async function cliCommands(system) {
    const handler = handlerOf(registerSetup, {
        consoleClient: { postJson: async () => ({ created: true, accounts: [] }) },
        messages: { current: () => [] }, consoleUrl: 'https://console.xns.tech',
    });
    const answer = (await handler({}, { authInfo: { token: 't' } })).structuredContent;
    return answer.steps.find((step) => step.cli).cli.install.find((i) => i.system === system).commands.join('\n');
}

/** serve(req, res) plays every download host. */
async function machine(serve) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-'));
    const dir = (name) => { const d = path.join(root, name); fs.mkdirSync(d); return d; };
    const home = dir('home'); const bin = dir('bin'); const installed = dir('installed');
    const dockerLog = path.join(root, 'docker.log');
    const server = await new Promise((resolve) => { const s = http.createServer(serve); s.listen(0, '127.0.0.1', () => resolve(s)); });
    const realCurl = execFileSync('sh', ['-c', 'command -v curl']).toString().trim();
    const script = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    script('curl', `args=()
for a in "$@"; do args+=("$(printf %s "$a" | sed -E 's#^https://[^/]+/#http://127.0.0.1:${server.address().port}/#')"); done
exec ${realCurl} "\${args[@]}"`);
    script('docker', `echo "docker $* cwd=$PWD env=$([ -f .env ] && echo present || echo missing)" >> ${dockerLog}; echo "Container xns-relayer Started"`);
    script('sudo', `args=(); for a in "$@"; do args+=("\${a/\\/usr\\/local\\/bin/${installed.replace(/\//g, '\\/')}}"); done; exec "\${args[@]}"`);
    function paste(text, cwd = home) {
        return new Promise((resolve) => {
            const child = spawn('bash', ['-s'], { cwd, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
            let output = '';
            child.stdout.on('data', (d) => { output += d; });
            child.stderr.on('data', (d) => { output += d; });
            child.on('close', (code) => resolve({ code, output }));
            child.stdin.end(`${text}\n`);
        });
    }
    return {
        home, installed, paste,
        docker: () => (fs.existsSync(dockerLog) ? fs.readFileSync(dockerLog, 'utf8') : ''),
        close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => { fs.rmSync(root, { recursive: true, force: true }); resolve(); }); }),
    };
}

module.exports = { relayerCommands, cliCommands, machine };
