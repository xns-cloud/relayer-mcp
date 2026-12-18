'use strict';

/**
 * src/index.js passes the configured Relayer to the tools that carry a sign-in token, and
 * turns redirects off for them. Removing either must fail a test.
 */

const RELAYER_UI_TOOLS = [
    'startClaim', 'checkClaimStatus', 'getHostTags', 'configureVpd', 'describeSettings',
    'updateSettings', 'restartService', 'manageBackups', 'setupCliCredentials', 'verifyStorage',
];
const S3_TOOLS = ['listBuckets', 'listObjects', 'headObject', 'getObject', 'presignUrl', 'createBucket', 'putObject', 'deleteObject'];

function loadIndexWith(env) {
    const received = {};
    const saved = { url: process.env.XNS_RELAYER_URL, s3: process.env.XNS_S3_ENDPOINT };
    if (env.XNS_RELAYER_URL) process.env.XNS_RELAYER_URL = env.XNS_RELAYER_URL; else delete process.env.XNS_RELAYER_URL;
    if (env.XNS_S3_ENDPOINT) process.env.XNS_S3_ENDPOINT = env.XNS_S3_ENDPOINT; else delete process.env.XNS_S3_ENDPOINT;
    try {
        jest.isolateModules(() => {
            for (const name of [...RELAYER_UI_TOOLS, ...S3_TOOLS]) {
                jest.doMock(`../tools/${name}`, () => (server, options) => { received[name] = options; });
            }
            require('../index');
        });
    } finally {
        if (saved.url === undefined) delete process.env.XNS_RELAYER_URL; else process.env.XNS_RELAYER_URL = saved.url;
        if (saved.s3 === undefined) delete process.env.XNS_S3_ENDPOINT; else process.env.XNS_S3_ENDPOINT = saved.s3;
    }
    return received;
}

describe('index.js wiring of the configured Relayer', () => {
    const received = loadIndexWith({ XNS_RELAYER_URL: 'https://relayer.example.com/', XNS_S3_ENDPOINT: 'https://s3.example.com' });

    test.each(RELAYER_UI_TOOLS)('%s gets relayerUiBase and maxRedirects 0', (name) => {
        expect(received[name]).toMatchObject({ relayerUiBase: 'https://relayer.example.com', maxRedirects: 0 });
    });

    test.each(['setupCliCredentials', 'verifyStorage'])('%s also gets the configured S3 endpoint', (name) => {
        expect(received[name].s3Endpoint).toBe('https://s3.example.com');
    });

    test.each(S3_TOOLS)('%s gets the configured S3 endpoint', (name) => {
        expect(received[name].s3Endpoint).toBe('https://s3.example.com');
    });

    test('verify_storage learns whether XNS_RELAYER_URL was set', () => {
        expect(received.verifyStorage.relayerUrlSet).toBe(true);
        expect(loadIndexWith({}).verifyStorage.relayerUrlSet).toBe(false);
    });

    test('with nothing configured the Relayer UI is localhost:8888 and redirects are still off', () => {
        const defaults = loadIndexWith({});
        expect(defaults.getHostTags).toMatchObject({ relayerUiBase: 'http://localhost:8888', maxRedirects: 0 });
        expect(defaults.listBuckets.s3Endpoint).toBeUndefined();
    });
});
