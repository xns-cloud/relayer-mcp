'use strict';

// These tests use the real https.request against a local TLS server. The host name below
// does not exist in DNS: the connection can only succeed through the pinned address.

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');
const { pinnedRequest } = require('../../hosted/pinnedRequest');

const HOSTNAME = 'relayer.test.invalid';

function opensslAvailable() {
    try {
        execFileSync('openssl', ['version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

function makeCertificate(directory) {
    const keyPath = path.join(directory, 'key.pem');
    const certPath = path.join(directory, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath,
        '-days', '2', '-subj', `/CN=${HOSTNAME}/O=Test CA`], { stdio: 'ignore' });
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}

const describeIfOpenssl = opensslAvailable() ? describe : describe.skip;

describeIfOpenssl('pinnedRequest against a real TLS server', () => {
    let directory;
    let server;
    let port;
    let seen;
    let respond;

    beforeAll(async () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-'));
        server = https.createServer(makeCertificate(directory), (req, res) => {
            seen.push({ host: req.headers.host, method: req.method, url: req.url });
            respond(req, res);
        });
        server.on('secureConnection', (socket) => { seen.push({ servername: socket.servername }); });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        port = server.address().port;
    });

    afterAll(async () => {
        await new Promise((resolve) => server.close(resolve));
        fs.rmSync(directory, { recursive: true, force: true });
    });

    beforeEach(() => {
        seen = [];
        respond = (_req, res) => { res.writeHead(403, { 'Content-Type': 'application/xml' }); res.end('<Error><Code>AccessDenied</Code></Error>'); };
    });

    const pinned = (extra = {}) => pinnedRequest({ hostname: HOSTNAME, port, address: '127.0.0.1', family: 4, ...extra });

    test('reaches a host name that only the pinned address can serve, keeping the name for SNI and Host', async () => {
        const result = await pinned();
        expect(result.status).toBe(403);
        expect(result.body).toContain('AccessDenied');
        expect(seen.find((entry) => entry.servername).servername).toBe(HOSTNAME);
        expect(seen.find((entry) => entry.host).host).toBe(`${HOSTNAME}:${port}`);
        expect(result.tls.subject).toBe(HOSTNAME);
        expect(result.tls.issuer).toBe('Test CA');
        expect(result.tls.authorized).toBe(false);
    });

    test('sends the method and path it was given', async () => {
        await pinned({ method: 'POST', path: '/?Action=Probe' });
        expect(seen.find((entry) => entry.method)).toMatchObject({ method: 'POST', url: '/?Action=Probe' });
    });

    test('still reports the certificate when the body passes the size cap', async () => {
        respond = (_req, res) => { res.writeHead(200); res.end(Buffer.alloc(200 * 1024, 'a')); };
        const result = await pinned({ maxBytes: 1024 });
        expect(result.truncated).toBe(true);
        expect(result.body.length).toBe(1024);
        expect(result.tls.subject).toBe(HOSTNAME);
        expect(result.tls.validTo).not.toBeNull();
    });

    test('does not follow a redirect', async () => {
        respond = (_req, res) => { res.writeHead(302, { Location: 'https://127.0.0.1:9/elsewhere' }); res.end(); };
        const result = await pinned();
        expect(result.status).toBe(302);
        expect(seen.filter((entry) => entry.url)).toHaveLength(1);
    });

    test('a server that never answers fails with a timeout code', async () => {
        respond = () => {};
        const error = await pinned({ timeoutMs: 100 }).catch((err) => err);
        expect(error.code).toBe('ETIMEDOUT');
    });

    test('a body that stalls after the headers keeps the answer, marked truncated', async () => {
        respond = (_req, res) => { res.writeHead(403, { 'Content-Type': 'application/xml' }); res.write('<Error><Code>AccessDenied</Code>'); };
        const result = await pinned({ timeoutMs: 100 });
        expect(result.status).toBe(403);
        expect(result.truncated).toBe(true);
        expect(result.body).toBe('<Error><Code>AccessDenied</Code>');
        expect(result.tls.subject).toBe(HOSTNAME);
    });

    test('a body cut off after the headers keeps the answer, marked truncated', async () => {
        respond = (_req, res) => { res.writeHead(200); res.write('partial'); setTimeout(() => res.socket.destroy(), 20); };
        const result = await pinned();
        expect(result.status).toBe(200);
        expect(result.truncated).toBe(true);
        expect(result.body).toBe('partial');
    });

    test('a refused connection carries its code', async () => {
        const error = await pinnedRequest({ hostname: HOSTNAME, port: 1, address: '127.0.0.1', family: 4 }).catch((err) => err);
        expect(error.code).toBe('ECONNREFUSED');
    });
});
