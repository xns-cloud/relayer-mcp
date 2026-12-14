'use strict';

const dns = require('dns');
const { parsePublicHttpsUrl, resolvePublicAddress, EndpointRefused } = require('../../hosted/ssrfGuard');

const target = () => parsePublicHttpsUrl('https://relayer.example.com/');
const dnsError = (code) => Object.assign(new Error(code), { code });

describe('default name resolution (c-ares Resolver, not getaddrinfo)', () => {
    let resolve4;
    let resolve6;
    let getaddrinfo;

    beforeEach(() => {
        resolve4 = jest.spyOn(dns.promises.Resolver.prototype, 'resolve4');
        resolve6 = jest.spyOn(dns.promises.Resolver.prototype, 'resolve6');
        getaddrinfo = jest.spyOn(dns.promises, 'lookup');
    });
    afterEach(() => jest.restoreAllMocks());

    test('asks for both A and AAAA records and never calls getaddrinfo', async () => {
        resolve4.mockResolvedValue(['93.184.216.34']);
        resolve6.mockResolvedValue(['2606:4700:4700::1111']);
        const result = await resolvePublicAddress(target());
        expect(result.all).toEqual(['93.184.216.34', '2606:4700:4700::1111']);
        expect(result.address).toBe('93.184.216.34');
        expect(resolve4).toHaveBeenCalledWith('relayer.example.com');
        expect(resolve6).toHaveBeenCalledWith('relayer.example.com');
        expect(getaddrinfo).not.toHaveBeenCalled();
    });

    test('one record type is enough', async () => {
        resolve4.mockRejectedValue(dnsError('ENODATA'));
        resolve6.mockResolvedValue(['2606:4700:4700::1111']);
        await expect(resolvePublicAddress(target())).resolves.toMatchObject({ family: 6 });
    });

    test('a private AAAA answer refuses the name even when the A answer is public', async () => {
        resolve4.mockResolvedValue(['93.184.216.34']);
        resolve6.mockResolvedValue(['fd00::1']);
        await expect(resolvePublicAddress(target())).rejects.toThrow(/non-public/);
    });

    test('a name with no records says it does not resolve', async () => {
        resolve4.mockRejectedValue(dnsError('ENOTFOUND'));
        resolve6.mockRejectedValue(dnsError('ENODATA'));
        const error = await resolvePublicAddress(target()).catch((err) => err);
        expect(error).toBeInstanceOf(EndpointRefused);
        expect(error.message).toBe('The host name does not resolve.');
    });

    test('a resolver timeout says it did not resolve in time', async () => {
        resolve4.mockRejectedValue(dnsError('ETIMEOUT'));
        resolve6.mockRejectedValue(dnsError('ETIMEOUT'));
        const error = await resolvePublicAddress(target()).catch((err) => err);
        expect(error.message).toBe('The host name did not resolve in time.');
    });

    test('a timeout on one record type does not hide an answer on the other', async () => {
        resolve4.mockRejectedValue(dnsError('ETIMEOUT'));
        resolve6.mockResolvedValue(['2606:4700:4700::1111']);
        await expect(resolvePublicAddress(target())).resolves.toMatchObject({ address: '2606:4700:4700::1111' });
    });

    test('an injected lookup that never answers hits the backstop timer', async () => {
        const error = await resolvePublicAddress(target(), { lookup: () => new Promise(() => {}), timeoutMs: 20 }).catch((err) => err);
        expect(error.message).toBe('The host name did not resolve in time.');
    });

    test('an injected lookup that fails says it does not resolve', async () => {
        const error = await resolvePublicAddress(target(), { lookup: async () => { throw dnsError('ENOTFOUND'); } }).catch((err) => err);
        expect(error.message).toBe('The host name does not resolve.');
    });
});
