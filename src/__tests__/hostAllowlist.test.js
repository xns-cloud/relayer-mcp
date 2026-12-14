'use strict';

const { validateHostAllowlist, NO_REDIRECT_TOKEN_CONFIG } = require('../lib/hostAllowlist');

describe('host.docker.internal', () => {
    test.each([
        'http://host.docker.internal:8888',
        'http://host.docker.internal',
        'https://HOST.DOCKER.INTERNAL:9000/path',
    ])('is allowed when the caller opts in: %s', (url) => {
        expect(validateHostAllowlist(url, { allowContainerHost: true })).toEqual({ allowed: true });
    });

    test.each([
        'http://host.docker.internal:8888',
        'http://host.docker.internal',
    ])('is refused by default: %s', (url) => {
        expect(validateHostAllowlist(url).allowed).toBe(false);
        expect(validateHostAllowlist(url, { allowContainerHost: false }).allowed).toBe(false);
    });

    test.each([
        'http://host.docker.internal.evil.com:8888',
        'http://evilhost.docker.internal',
        'http://evil-host.docker.internal',
        'http://host.docker.internal.local.evil.com',
        'http://docker.internal',
        'http://host.docker.internal@evil.com',
        'http://evil.com/host.docker.internal',
        'http://host-docker-internal',
        'http://hostxdocker.internal',
    ])('lookalike is refused: %s', (url) => {
        expect(validateHostAllowlist(url, { allowContainerHost: true }).allowed).toBe(false);
    });

    test('the refusal lists it only when the caller opted in', () => {
        expect(validateHostAllowlist('http://example.com', { allowContainerHost: true }).reason).toContain('host.docker.internal');
        expect(validateHostAllowlist('http://example.com').reason).not.toContain('host.docker.internal');
    });
});

describe('existing rules still hold', () => {
    test.each(['http://localhost', 'http://127.0.0.1:8888', 'http://10.1.2.3', 'http://192.168.1.5', 'http://172.16.0.1', 'http://box.local'])('allows %s', (url) => {
        expect(validateHostAllowlist(url).allowed).toBe(true);
    });

    test.each(['http://example.com', 'http://8.8.8.8', 'http://172.32.0.1', 'not a url'])('refuses %s', (url) => {
        expect(validateHostAllowlist(url).allowed).toBe(false);
    });

    test('a token-bearing request never follows a redirect', () => {
        expect(NO_REDIRECT_TOKEN_CONFIG).toEqual({ maxRedirects: 0 });
    });
});
