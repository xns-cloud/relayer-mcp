'use strict';

const fs = require('fs');
const path = require('path');
const { relayerCommands, cliCommands, machine } = require('./pasteMachine');

const UBUNTU = 'Ubuntu 24.04 or Debian 12';

function unavailable(res) {
    res.writeHead(503);
    res.end('unavailable');
}

describe('setup commands pasted as a whole block', () => {
    let box;

    async function start(serve) {
        box = await machine(serve);
        return box;
    }

    afterEach(() => box.close());

    test('a download cut off halfway does not replace the working xns with half a file', async () => {
        await start((_req, res) => {
            res.writeHead(200, { 'Content-Length': '1000000' });
            res.write('HALF', () => setTimeout(() => res.destroy(), 100));
        });
        const target = path.join(box.installed, 'xns');
        fs.writeFileSync(target, 'WORKING OLD XNS');
        const { code, output } = await box.paste(await cliCommands('Linux'));
        expect(output).toMatch(/curl: \(\d+\)/);
        expect(code).not.toBe(0);
        expect(fs.readFileSync(target, 'utf8')).toBe('WORKING OLD XNS');
    });

    test('a finished download installs xns', async () => {
        await start((_req, res) => res.end('NEW XNS'));
        const { code } = await box.paste(await cliCommands('Linux'));
        expect(code).toBe(0);
        expect(fs.readFileSync(path.join(box.installed, 'xns'), 'utf8')).toBe('NEW XNS');
    });

    test('Ubuntu: the command runs the installer, and reports failure when it cannot be downloaded', async () => {
        let up = false;
        await start((_req, res) => (up ? res.end('echo "installer ran"\n') : unavailable(res)));
        const down = await box.paste(await relayerCommands(UBUNTU));
        expect(down.output).toMatch(/curl: \(22\)/);
        expect(down.code).not.toBe(0);
        up = true;
        expect(await box.paste(await relayerCommands(UBUNTU))).toEqual({ code: 0, output: 'installer ran\n' });
    });

    test('Other Linux: when the .env download fails, the Relayer is not started without its settings', async () => {
        await start((req, res) => (req.url.endsWith('/.env') ? unavailable(res) : res.end('services: {}\n')));
        const { output } = await box.paste(await relayerCommands('Other Linux'));
        expect(output).toMatch(/curl: \(22\)/);
        expect(box.docker()).toBe('');
    });

    test('Other Linux: pasting the block again keeps the settings the person added to .env', async () => {
        await start((req, res) => res.end(req.url.endsWith('/.env') ? 'COMPOSE_PROFILES=audit\n' : 'services: {}\n'));
        const text = await relayerCommands('Other Linux');
        await box.paste(text);
        const env = path.join(box.home, 'xns-relayer', '.env');
        fs.appendFileSync(env, 'S3_PORT=9100\n');
        const { code } = await box.paste(text);
        expect(code).toBe(0);
        expect(fs.readFileSync(env, 'utf8')).toBe('COMPOSE_PROFILES=audit\nS3_PORT=9100\n');
        expect(box.docker().trim().split('\n')).toHaveLength(2);
    });

    test('Other Linux: after a cut-off .env download, pasting the block again gets the whole .env', async () => {
        const whole = 'COMPOSE_PROFILES=audit\nS3_PORT=9000\n';
        let cut = true;
        await start((req, res) => {
            if (!req.url.endsWith('/.env')) return res.end('services: {}\n');
            if (!cut) return res.end(whole);
            res.writeHead(200, { 'Content-Length': String(whole.length) });
            return res.write(whole.slice(0, 20), () => setTimeout(() => res.destroy(), 100));
        });
        const text = await relayerCommands('Other Linux');
        await box.paste(text);
        expect(box.docker()).toBe('');
        cut = false;
        expect((await box.paste(text)).code).toBe(0);
        expect(fs.readFileSync(path.join(box.home, 'xns-relayer', '.env'), 'utf8')).toBe(whole);
        expect(box.docker()).not.toBe('');
    });

    test('Windows: xns.exe is downloaded beside the working copy and moved over it only on success', async () => {
        await start((_req, res) => res.end());
        const [download, install] = (await cliCommands('Windows (PowerShell)')).split('\n');
        expect(download).toMatch(/^curl\.exe -fL -o "\$env:TEMP\\xns\.exe" https:/);
        expect(install).toMatch(/^if \(\$\?\) \{ move -Force "\$env:TEMP\\xns\.exe" /);
    });

    test('Mac: when the compose file cannot be downloaded, nothing is started', async () => {
        await start((_req, res) => unavailable(res));
        const { code } = await box.paste(await relayerCommands('Mac'));
        expect(code).not.toBe(0);
        expect(box.docker()).toBe('');
    });
});
