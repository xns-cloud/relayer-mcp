'use strict';

/**
 * XNS_RELAYER_URL / XNS_S3_ENDPOINT, and the https rule for a host that is not local.
 */

const { spawnSync } = require('child_process');
const path = require('path');
const { resolveRelayerConfig } = require('../lib/relayerConfig');
const { validateConfiguredRelayerUrl, validateHostAllowlist, NO_REDIRECT_TOKEN_CONFIG } = require('../lib/hostAllowlist');

describe('resolveRelayerConfig', () => {
    test('defaults to localhost with no endpoint set', () => {
        expect(resolveRelayerConfig({})).toEqual({ relayerUiBase: 'http://localhost:8888', relayerUrlSet: false, s3Endpoint: undefined });
    });

    test('blank values count as unset', () => {
        expect(resolveRelayerConfig({ XNS_RELAYER_URL: '  ', XNS_S3_ENDPOINT: '' })).toEqual({ relayerUiBase: 'http://localhost:8888', relayerUrlSet: false, s3Endpoint: undefined });
    });

    test('an unfilled desktop-extension placeholder counts as unset', () => {
        expect(resolveRelayerConfig({ XNS_RELAYER_URL: '${user_config.xns_relayer_url}', XNS_S3_ENDPOINT: '${user_config.xns_s3_endpoint}' }))
            .toEqual({ relayerUiBase: 'http://localhost:8888', relayerUrlSet: false, s3Endpoint: undefined });
    });

    test('takes an https cloud Relayer and trims trailing slashes', () => {
        expect(resolveRelayerConfig({ XNS_RELAYER_URL: 'https://relayer.example.com/', XNS_S3_ENDPOINT: 'https://s3.example.com:9443//' }))
            .toEqual({ relayerUiBase: 'https://relayer.example.com', relayerUrlSet: true, s3Endpoint: 'https://s3.example.com:9443' });
    });

    test('takes a plain-http private-network Relayer', () => {
        expect(resolveRelayerConfig({ XNS_RELAYER_URL: 'http://192.168.1.50:8888' }).relayerUiBase).toBe('http://192.168.1.50:8888');
    });

    test('refuses a public host over http for the Relayer URL', () => {
        expect(() => resolveRelayerConfig({ XNS_RELAYER_URL: 'http://relayer.example.com:8888' })).toThrow(/XNS_RELAYER_URL rejected.*https/);
    });

    test('refuses a public host over http for the S3 endpoint', () => {
        expect(() => resolveRelayerConfig({ XNS_S3_ENDPOINT: 'http://s3.example.com' })).toThrow(/XNS_S3_ENDPOINT rejected.*https/);
    });

    test('refuses a malformed value, a non-http scheme and embedded credentials', () => {
        expect(() => resolveRelayerConfig({ XNS_RELAYER_URL: 'relayer.example.com' })).toThrow(/malformed/);
        expect(() => resolveRelayerConfig({ XNS_RELAYER_URL: 'ws://localhost:8888' })).toThrow(/Scheme/);
        expect(() => resolveRelayerConfig({ XNS_RELAYER_URL: 'https://user:pw@relayer.example.com' })).toThrow(/user name or password/);
    });
});

describe('validateConfiguredRelayerUrl', () => {
    test.each([
        'http://localhost:8888', 'http://127.0.0.1', 'http://[::1]:8888', 'http://10.0.0.1', 'http://172.31.255.255',
        'http://192.168.0.1', 'http://relayer.local:8888', 'https://relayer.example.com', 'https://203.0.113.9:9443',
    ])('allows %s', (url) => {
        expect(validateConfiguredRelayerUrl(url).allowed).toBe(true);
    });

    test.each([
        'http://relayer.example.com', 'http://203.0.113.9', 'http://172.15.0.1', 'http://192.169.0.1',
        'http://relayer.local.evil.com', 'http://localhost.evil.com', 'http://2130706433.evil.com',
    ])('refuses %s', (url) => {
        const verdict = validateConfiguredRelayerUrl(url);
        expect(verdict.allowed).toBe(false);
        expect(verdict.reason).toContain('https://');
    });

    test.each([
        'https://relayer.example.com?x=1', 'https://relayer.example.com/?x=1', 'https://relayer.example.com/#frag',
        'https://relayer.example.com#', 'https://relayer.example.com/?', 'http://localhost:8888/?a=b',
    ])('refuses %s: a query or fragment would swallow the appended path', (url) => {
        const verdict = validateConfiguredRelayerUrl(url);
        expect(verdict.allowed).toBe(false);
        expect(verdict.reason).toContain('query string or fragment');
    });

    test.each(['https://relayer.example.com', 'https://relayer.example.com/', 'https://example.com/relayer/ui', 'http://localhost:8888/prefix'])('keeps %s: an origin or a path prefix', (url) => {
        expect(validateConfiguredRelayerUrl(url).allowed).toBe(true);
    });

    test('XNS_RELAYER_URL and XNS_S3_ENDPOINT with a query string stop the server config', () => {
        expect(() => resolveRelayerConfig({ XNS_RELAYER_URL: 'https://relayer.example.com/?a=1' })).toThrow(/query string or fragment/);
        expect(() => resolveRelayerConfig({ XNS_S3_ENDPOINT: 'https://s3.example.com#x' })).toThrow(/query string or fragment/);
    });

    test('a decimal or hex IP spelling of a public address is judged as the address it is', () => {
        // WHATWG URL turns 0x08080808 into 8.8.8.8, a public host: http must be refused.
        expect(validateConfiguredRelayerUrl('http://0x08080808').allowed).toBe(false);
        expect(validateConfiguredRelayerUrl('http://2130706433').allowed).toBe(true);
    });
});

describe('the caller-chosen allowlist is unchanged', () => {
    test('validateHostAllowlist still refuses a public https host', () => {
        expect(validateHostAllowlist('https://relayer.example.com').allowed).toBe(false);
    });

    test('allowContainerHost still opts in host.docker.internal', () => {
        expect(validateHostAllowlist('http://host.docker.internal:8888').allowed).toBe(false);
        expect(validateHostAllowlist('http://host.docker.internal:8888', { allowContainerHost: true }).allowed).toBe(true);
    });

    test('the no-redirect guard is still maxRedirects 0', () => {
        expect(NO_REDIRECT_TOKEN_CONFIG).toEqual({ maxRedirects: 0 });
    });
});

describe('server start-up', () => {
    const entry = path.join(__dirname, '..', 'index.js');
    const start = (env) => spawnSync(process.execPath, [entry], { env: { ...process.env, ...env }, input: '', encoding: 'utf8', timeout: 20000 });

    test('exits with the reason when XNS_RELAYER_URL is a public http host', () => {
        const result = start({ XNS_RELAYER_URL: 'http://relayer.example.com:8888' });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('XNS_RELAYER_URL rejected');
    });

    test('exits with the reason when XNS_S3_ENDPOINT is a public http host', () => {
        const result = start({ XNS_S3_ENDPOINT: 'http://s3.example.com' });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('XNS_S3_ENDPOINT rejected');
    });

    test('starts with an https cloud Relayer', () => {
        const result = start({ XNS_RELAYER_URL: 'https://relayer.example.com', XNS_S3_ENDPOINT: 'https://s3.example.com' });
        expect(result.status).toBe(0);
    });
});
