'use strict';
const fs = require('fs');
const path = require('path');
const { relayerCommands, machine } = require('./pasteMachine');

const WHOLE = 'services:\n  relayer:\n    image: xns/relayer\n    restart: unless-stopped\n';

test.each(['Other Linux', 'Mac'])('%s: a cut-off download on a second paste keeps the working docker-compose.yml', async (system) => {
    let cut = false;
    const box = await machine((req, res) => {
        if (req.url.endsWith('/.env')) return res.end('A=1\n');
        if (!cut) return res.end(WHOLE);
        res.writeHead(200, { 'Content-Length': String(WHOLE.length) });
        return res.write(WHOLE.slice(0, 20), () => setTimeout(() => res.destroy(), 100));
    });
    try {
        const text = await relayerCommands(system);
        expect((await box.paste(text)).code).toBe(0);
        cut = true;
        expect((await box.paste(text)).code).not.toBe(0);
        expect(fs.readFileSync(path.join(box.home, 'xns-relayer', 'docker-compose.yml'), 'utf8')).toBe(WHOLE);
    } finally {
        await box.close();
    }
});
