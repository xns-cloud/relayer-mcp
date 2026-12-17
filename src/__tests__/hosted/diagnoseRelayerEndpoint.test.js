'use strict';

const { EventEmitter } = require('events');
const { blockedAddressReason } = require('../../hosted/ssrfGuard');
const registerDiagnose = require('../../hosted/tools/diagnoseRelayerEndpoint');

function captureTool(options) {
    let handler;
    registerDiagnose({ registerTool: (_name, _config, fn) => { handler = fn; } }, options);
    return handler;
}

// A stand-in for https.request that records its options and answers from a script.
function fakeRequest(answers) {
    const calls = [];
    const request = (options, onResponse) => {
        calls.push(options);
        const req = new EventEmitter();
        req.destroy = () => {};
        req.end = () => {
            const answer = answers.shift();
            if (answer.failWith) {
                req.emit('error', Object.assign(new Error(`connect ${answer.failWith} 93.184.216.34:443`), { code: answer.failWith }));
                return;
            }
            const res = new EventEmitter();
            res.statusCode = answer.status;
            res.headers = { 'content-type': answer.contentType || 'application/xml' };
            res.destroy = () => {};
            res.socket = {
                authorized: true, authorizationError: undefined, getProtocol: () => 'TLSv1.3',
                getPeerCertificate: () => ({ subject: { CN: 'relayer.example.com' }, issuer: { O: 'Test CA' }, valid_to: 'Jan  1 00:00:00 2099 GMT' }),
            };
            onResponse(res);
            res.emit('data', Buffer.from(answer.body || ''));
            res.emit(answer.cutOff ? 'error' : 'end', answer.cutOff ? new Error('aborted') : undefined);
        };
        return req;
    };
    return { request, calls };
}

const NEVER = () => { throw new Error('the network must not be touched'); };

describe('diagnose_relayer_endpoint: addresses that must be refused', () => {
    const refusedLiterals = [
        '127.0.0.1', '127.1.2.3', '0.0.0.0', '10.20.30.44', '10.0.0.1', '172.16.5.5', '172.31.255.255',
        '192.168.1.1', '169.254.169.254', '169.254.0.1', '100.64.0.1', '100.127.255.255', '100.100.100.200',
        '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.1',
        '198.51.100.0', '198.51.100.255', '203.0.113.0', '203.0.113.255', '198.19.255.255', '192.88.99.1', '240.0.0.1',
        '::1', '::', 'fe80::1', 'fc00::1', 'fd00:ec2::254', 'ff02::1',
        '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:192.168.0.1',
        '64:ff9b::7f00:1', '2002:7f00:1::1', '2002:a9fe:a9fe::1', '2001:db8::1', '::127.0.0.1',
    ];
    test.each(refusedLiterals)('%s is not a public address', (address) => {
        expect(blockedAddressReason(address)).not.toBeNull();
    });

    const publicLiterals = ['198.51.101.1', '203.0.114.1', '198.20.0.1', '172.15.255.255', '100.63.255.255', '2002:0808:0808::1', '1.1.1.1', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2a00:1450:4001::1'];
    test.each(publicLiterals)('%s is a public address', (address) => {
        expect(blockedAddressReason(address)).toBeNull();
    });

    const refusedUrls = [
        ['loopback', 'https://127.0.0.1/'],
        ['private address', 'https://10.20.30.44/'],
        ['IPv6 loopback', 'https://[::1]/'],
        ['metadata address', 'https://169.254.169.254/latest/meta-data/'],
        ['mapped IPv6 loopback', 'https://[::ffff:127.0.0.1]/'],
        ['decimal-encoded loopback', 'https://2130706433/'],
        ['hex-encoded loopback', 'https://0x7f.0.0.1/'],
        ['short loopback', 'https://127.1/'],
        ['http scheme', 'http://relayer.example.com/'],
        ['file scheme', 'file:///etc/passwd'],
        ['credentials in the URL', 'https://user:pass@relayer.example.com/'],
        ['not a URL', 'relayer.example.com'],
    ];
    test.each(refusedUrls)('%s is refused before any request', async (_label, url) => {
        const { request, calls } = fakeRequest([]);
        const handler = captureTool({ lookup: NEVER, request });
        const result = await handler({ url });
        expect(result.isError).toBe(true);
        expect(calls).toHaveLength(0);
    });

    test('a name that resolves to a private address is refused', async () => {
        const { request, calls } = fakeRequest([]);
        const lookup = async () => [{ address: '10.1.2.3', family: 4 }];
        const result = await captureTool({ lookup, request })({ url: 'https://internal.example.com/' });
        expect(result.isError).toBe(true);
        expect(calls).toHaveLength(0);
    });

    test('a name with one public and one private answer is refused', async () => {
        const { request, calls } = fakeRequest([]);
        const lookup = async () => [{ address: '8.8.8.8', family: 4 }, { address: '169.254.169.254', family: 4 }];
        const result = await captureTool({ lookup, request })({ url: 'https://rebind.example.com/' });
        expect(result.isError).toBe(true);
        expect(calls).toHaveLength(0);
    });

    test('a name that resolves too slowly is refused without a request', async () => {
        const { request, calls } = fakeRequest([]);
        const lookup = () => new Promise(() => {});
        const result = await captureTool({ lookup, request, dnsTimeoutMs: 30 })({ url: 'https://slow.example.com/' });
        expect(result.isError).toBeUndefined();
        expect(JSON.parse(result.content[0].text)).toEqual({ host: 'slow.example.com', port: 443, reachable: false, problem: 'The host name did not resolve in time.' });
        expect(calls).toHaveLength(0);
    });

    test('a connection failure is reported as unreachable with a fixed sentence, and the raw error goes to stderr only', async () => {
        const logged = [];
        const request = () => {
            const req = new EventEmitter();
            req.destroy = () => {};
            req.end = () => req.emit('error', Object.assign(new Error('connect ECONNREFUSED 93.184.216.34:443'), { code: 'ECONNREFUSED' }));
            return req;
        };
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request, logError: (line) => logged.push(line) })({ url: 'https://relayer.example.com/' });
        expect(result.isError).toBeUndefined();
        expect(JSON.parse(result.content[0].text)).toEqual({ host: 'relayer.example.com', port: 443, reachable: false, problem: 'The endpoint could not be reached: the connection was refused.' });
        expect(result.content[0].text).not.toContain('93.184.216.34');
        expect(logged.join('')).toContain('ECONNREFUSED');
        expect(logged.join('')).not.toContain('relayer.example.com');
        expect(logged.join('')).not.toMatch(/93\.184|443|connect /);
        expect(logged).toEqual(['diagnose_relayer_endpoint failed: code=ECONNREFUSED']);
    });

    test('a name that does not resolve is reported as unreachable without a request', async () => {
        const { request, calls } = fakeRequest([]);
        const lookup = async () => { throw new Error('ENOTFOUND'); };
        const result = await captureTool({ lookup, request })({ url: 'https://nothing.example.com/' });
        expect(result.isError).toBeUndefined();
        expect(JSON.parse(result.content[0].text)).toEqual({ host: 'nothing.example.com', port: 443, reachable: false, problem: 'The host name does not resolve.' });
        expect(calls).toHaveLength(0);
    });
});

describe('diagnose_relayer_endpoint: a public Relayer', () => {
    const s3Error = '<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>x</Message></Error>';
    const stsError = '<ErrorResponse><Error><Code>MissingParameter</Code></Error></ErrorResponse>';

    test('connects to the resolved address, keeps the name for TLS, and reports it as an S3 gateway', async () => {
        const { request, calls } = fakeRequest([{ status: 403, body: s3Error }, { status: 400, body: stsError }]);
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request })({ url: 'https://relayer.example.com:9443/ignored?x=1' });
        expect(result.isError).toBeUndefined();
        const report = JSON.parse(result.content[0].text);
        expect(report.s3Gateway).toEqual({ status: 403, answersAsS3: true, errorCode: 'AccessDenied' });
        expect(report.sts.answers).toBe(true);
        expect(report.tls.authorized).toBe(true);
        expect(report.tls.issuer).toBe('Test CA');
        expect(calls).toHaveLength(2);
        for (const call of calls) {
            expect(call.host).toBe('relayer.example.com');
            expect(call.servername).toBe('relayer.example.com');
            expect(call.port).toBe(9443);
            expect(call.path).not.toContain('x=1');
            let pinned;
            call.lookup('relayer.example.com', { all: true }, (_err, addresses) => { pinned = addresses; });
            expect(pinned).toEqual([{ address: '93.184.216.34', family: 4 }]);
        }
    });

    test.each([['ECONNRESET', 'the connection was closed early.'], ['ETIMEDOUT', 'it did not answer in time.']])('a token-service probe that fails with %s keeps the TLS and S3 results', async (failWith, sentence) => {
        const logged = [];
        const { request, calls } = fakeRequest([{ status: 403, body: s3Error }, { failWith }]);
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request, logError: (line) => logged.push(line) })({ url: 'https://relayer.example.com/' });
        expect(result.isError).toBeUndefined();
        const report = JSON.parse(result.content[0].text);
        expect(report.tls.issuer).toBe('Test CA');
        expect(report.s3Gateway).toEqual({ status: 403, answersAsS3: true, errorCode: 'AccessDenied' });
        expect(report.sts).toEqual({ status: null, answers: null, errorCode: null, note: `The token service check could not be completed: ${sentence}` });
        expect(calls).toHaveLength(2);
        expect(logged).toEqual([`diagnose_relayer_endpoint sts probe failed: code=${failWith}`]);
    });

    test('answers cut off before their error code are reported as incomplete, not as no', async () => {
        const note = 'The answer was cut off before its error code arrived, so this check is incomplete.';
        const { request } = fakeRequest([{ status: 403, body: '<Error><Co', cutOff: true }, { status: 400, body: '<ErrorResponse><Err', cutOff: true }]);
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request })({ url: 'https://relayer.example.com/' });
        expect(result.isError).toBeUndefined();
        const report = JSON.parse(result.content[0].text);
        expect(report.reachable).toBe(true);
        expect(report.s3Gateway).toEqual({ status: 403, answersAsS3: null, errorCode: null, note });
        expect(report.sts).toEqual({ status: 400, answers: null, errorCode: null, note });
    });

    test('an answer cut off after its error code keeps the verdict', async () => {
        const { request } = fakeRequest([{ status: 403, body: s3Error.slice(0, -10), cutOff: true }, { status: 400, body: stsError }]);
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request })({ url: 'https://relayer.example.com/' });
        expect(JSON.parse(result.content[0].text).s3Gateway).toEqual({ status: 403, answersAsS3: true, errorCode: 'AccessDenied' });
    });

    test('a failure of the first probe reports the endpoint as unreachable', async () => {
        const { request } = fakeRequest([{ failWith: 'ECONNREFUSED' }]);
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request, logError: () => {} })({ url: 'https://relayer.example.com/' });
        expect(result.isError).toBeUndefined();
        expect(JSON.parse(result.content[0].text)).toEqual({ host: 'relayer.example.com', port: 443, reachable: false, problem: 'The endpoint could not be reached: the connection was refused.' });
    });

    test('a redirect is reported and not followed', async () => {
        const { request, calls } = fakeRequest([{ status: 302, body: '' }, { status: 302, body: '' }]);
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request })({ url: 'https://relayer.example.com/' });
        const report = JSON.parse(result.content[0].text);
        expect(report.redirect).toMatch(/not followed/);
        expect(report.s3Gateway.answersAsS3).toBe(false);
        expect(calls).toHaveLength(2);
    });

    test('a web page that is not S3 is not reported as an S3 gateway', async () => {
        const { request } = fakeRequest([{ status: 200, contentType: 'text/html', body: '<html></html>' }, { status: 404, contentType: 'text/html', body: '' }]);
        const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const result = await captureTool({ lookup, request })({ url: 'https://example.com/' });
        const report = JSON.parse(result.content[0].text);
        expect(report.s3Gateway.answersAsS3).toBe(false);
        expect(report.sts.answers).toBe(false);
    });
});
