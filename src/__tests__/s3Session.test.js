'use strict';

/**
 * Where the S3 tools get their keys and endpoint, and the https rule for a public host.
 * No network: the endpoint is only checked and written into a client config.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createS3Session } = require('../lib/s3Session');

let dir;
let credsPath;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xns-s3session-'));
    credsPath = path.join(dir, 'credentials');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const profile = (endpoint, id = 'AK') => ({ endpoint, access_key_id: id, secret_access_key: `SK-${id}`, cost_center_id: '', muse_token: '' });
const seed = (creds) => fs.writeFileSync(credsPath, JSON.stringify(creds));

async function endpointOf(client) {
    const endpoint = await client.config.endpoint();
    return `${endpoint.protocol}//${endpoint.hostname}${endpoint.port ? `:${endpoint.port}` : ''}`;
}

describe('endpoint and profile choice', () => {
    test('uses the active profile and its endpoint', async () => {
        seed({ version: 1, active_profile: 'work', profiles: { default: profile('http://localhost:9000', 'D'), work: profile('https://s3.example.com', 'W') } });
        const { client, endpoint } = createS3Session({ credentialsPath: credsPath, env: {} }).resolve();
        expect(endpoint).toBe('https://s3.example.com');
        expect(await endpointOf(client)).toBe('https://s3.example.com');
        expect((await client.config.credentials()).accessKeyId).toBe('W');
    });

    test('XNS_PROFILE selects another profile', () => {
        seed({ version: 1, active_profile: 'work', profiles: { default: profile('http://localhost:9000', 'D'), work: profile('https://s3.example.com', 'W') } });
        const { endpoint } = createS3Session({ credentialsPath: credsPath, env: { XNS_PROFILE: 'default' } }).resolve();
        expect(endpoint).toBe('http://localhost:9000');
    });

    test('the configured S3 endpoint wins over the profile endpoint', () => {
        seed({ version: 1, profiles: { default: profile('http://localhost:9000') } });
        const { endpoint } = createS3Session({ credentialsPath: credsPath, s3Endpoint: 'https://s3.cloud.example.com', env: {} }).resolve();
        expect(endpoint).toBe('https://s3.cloud.example.com');
    });

    test('a profile with no endpoint falls back to localhost:9000', () => {
        seed({ version: 1, profiles: { default: { access_key_id: 'A', secret_access_key: 'S' } } });
        expect(createS3Session({ credentialsPath: credsPath, env: {} }).resolve().endpoint).toBe('http://localhost:9000');
    });
});

describe('presigned links from the real presigner', () => {
    test('carry no checksum parameters, which the gateway rejects as a bad signature', async () => {
        seed({ version: 1, profiles: { default: profile('https://s3.example.com') } });
        const { client } = createS3Session({ credentialsPath: credsPath, env: {} }).resolve();
        expect(await client.config.requestChecksumCalculation()).toBe('WHEN_REQUIRED');
        expect(await client.config.responseChecksumValidation()).toBe('WHEN_REQUIRED');

        for (const method of ['GET', 'PUT']) {
            let handler;
            require('../tools/presignUrl')({ registerTool: (n, c, h) => { handler = h; } }, { credentialsPath: credsPath, env: {} });
            const reply = JSON.parse((await handler({ bucket: 'alpha', key: 'a.txt', method, expires_in: 300 })).content[0].text);
            expect(reply.success).toBe(true);
            const params = [...new URL(reply.url).searchParams.keys()].map((k) => k.toLowerCase());
            expect(params.filter((k) => k.startsWith('x-amz-checksum') || k === 'x-amz-sdk-checksum-algorithm')).toEqual([]);
            expect(params).toContain('x-amz-signature');
        }
    });
});

describe('missing or unreadable keys', () => {
    test('no credentials file points at setup_cli_credentials', () => {
        expect(() => createS3Session({ credentialsPath: credsPath, env: {} }).resolve()).toThrow(/setup_cli_credentials/);
    });

    test('a profile with no secret key is refused', () => {
        seed({ version: 1, profiles: { default: { endpoint: 'http://localhost:9000', access_key_id: 'A', secret_access_key: '' } } });
        expect(() => createS3Session({ credentialsPath: credsPath, env: {} }).resolve()).toThrow(/No S3 keys found for profile default/);
    });

    test('a file that is not an XNS credentials file is refused without quoting it', () => {
        fs.writeFileSync(credsPath, 'not json SECRETTEXT');
        let message = '';
        try { createS3Session({ credentialsPath: credsPath, env: {} }).resolve(); } catch (err) { message = err.message; }
        expect(message).toContain('could not be read');
        expect(message).not.toContain('SECRETTEXT');
    });
});

describe('https is required for a host that is not local or private', () => {
    test.each([
        ['http://s3.example.com', 'public name'],
        ['http://8.8.8.8:9000', 'public IPv4'],
        ['http://172.32.0.1:9000', 'just outside 172.16/12'],
        ['http://localhost.example.com', 'name that starts like localhost'],
        ['http://evil.local.example.com', 'name that contains .local'],
    ])('refuses %s (%s) from the profile before any request', (endpoint) => {
        seed({ version: 1, profiles: { default: profile(endpoint) } });
        expect(() => createS3Session({ credentialsPath: credsPath, env: {} }).resolve()).toThrow(/S3 endpoint rejected.*https/);
    });

    test('refuses a public http XNS_S3_ENDPOINT', () => {
        seed({ version: 1, profiles: { default: profile('http://localhost:9000') } });
        expect(() => createS3Session({ credentialsPath: credsPath, s3Endpoint: 'http://s3.example.com', env: {} }).resolve()).toThrow(/https/);
    });

    test('refuses a non-http scheme and an endpoint with a password', () => {
        seed({ version: 1, profiles: { default: profile('ftp://s3.example.com') } });
        expect(() => createS3Session({ credentialsPath: credsPath, env: {} }).resolve()).toThrow(/Scheme/);
        seed({ version: 1, profiles: { default: profile('https://user:pw@s3.example.com') } });
        expect(() => createS3Session({ credentialsPath: credsPath, env: {} }).resolve()).toThrow(/user name or password/);
    });

    test.each(['http://localhost:9000', 'http://127.0.0.1:9000', 'http://10.1.2.3:9000', 'http://172.16.0.5:9000', 'http://192.168.1.9:9000', 'http://relayer.local:9000', 'https://s3.example.com'])('accepts %s', (endpoint) => {
        seed({ version: 1, profiles: { default: profile(endpoint) } });
        expect(() => createS3Session({ credentialsPath: credsPath, env: {} }).resolve()).not.toThrow();
    });
});
