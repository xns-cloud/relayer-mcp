'use strict';

const dns = require('dns');
const net = require('net');

// The hosted connector may only probe public internet hosts. This is the opposite of the local
// allowlist (src/lib/hostAllowlist.js), which permits only loopback, private and .local hosts.

const DNS_TIMEOUT_MS = 4000;
const RESOLVER_TIMEOUT_MS = 1500;
const RESOLVER_TRIES = 2;
const TIMEOUT_CODES = new Set(['ETIMEOUT', 'ETIMEDOUT']);

const IPV4_BLOCKED = [
    ['0.0.0.0', 8, 'unspecified'],
    ['10.0.0.0', 8, 'private'],
    ['100.64.0.0', 10, 'carrier-grade NAT'],
    ['127.0.0.0', 8, 'loopback'],
    ['169.254.0.0', 16, 'link-local or metadata'],
    ['172.16.0.0', 12, 'private'],
    ['192.0.0.0', 24, 'reserved'],
    ['192.0.2.0', 24, 'documentation'],
    ['192.88.99.0', 24, 'reserved'],
    ['192.168.0.0', 16, 'private'],
    ['198.18.0.0', 15, 'benchmarking'],
    ['198.51.100.0', 24, 'documentation'],
    ['203.0.113.0', 24, 'documentation'],
    ['224.0.0.0', 4, 'multicast'],
    ['240.0.0.0', 4, 'reserved'],
].map(([base, bits, label]) => ({ base: ipv4ToInt(base), bits, label }));

function ipv4ToInt(address) {
    return address.split('.').reduce((acc, octet) => (acc * 256) + Number(octet), 0);
}

function inRange(value, base, bits) {
    const size = 2 ** (32 - bits);
    return Math.floor(value / size) === Math.floor(base / size);
}

function blockedIpv4Reason(address) {
    const value = ipv4ToInt(address);
    const hit = IPV4_BLOCKED.find((range) => inRange(value, range.base, range.bits));
    return hit ? hit.label : null;
}

/** Expands any valid IPv6 text (including a dotted tail) to eight 16-bit groups. */
function ipv6Groups(address) {
    let text = address.toLowerCase().split('%')[0];
    const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) {
        const v4 = ipv4ToInt(dotted[2]);
        text = `${dotted[1]}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
    }
    const [head, tail] = text.split('::');
    const headGroups = head ? head.split(':') : [];
    const tailGroups = tail === undefined ? [] : (tail ? tail.split(':') : []);
    const fill = tail === undefined ? [] : new Array(8 - headGroups.length - tailGroups.length).fill('0');
    return [...headGroups, ...fill, ...tailGroups].map((group) => parseInt(group, 16));
}

function embeddedIpv4(high, low) {
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

// Only global unicast 2000::/3 is allowed, minus the special blocks inside it. Everything
// else (loopback, unique-local fc00::/7, link-local, multicast, NAT64, discard) is refused.
function blockedIpv6Reason(address) {
    const groups = ipv6Groups(address);
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
    const isMapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
    if (isMapped) return blockedIpv4Reason(embeddedIpv4(g6, g7)) || null;
    const isCompatible = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
    if (isCompatible) return 'loopback, unspecified or IPv4-compatible';
    if ((g0 & 0xe000) !== 0x2000) return 'not a public IPv6 address';
    if (g0 === 0x2002) return blockedIpv4Reason(embeddedIpv4(g1, g2)) ? 'embedded private IPv4 (6to4)' : null;
    if (g0 === 0x2001 && g1 < 0x200) return 'reserved (2001::/23)';
    if (g0 === 0x2001 && g1 === 0x0db8) return 'documentation';
    if (g0 === 0x3fff && g1 < 0x1000) return 'documentation';
    return null;
}

/**
 * @param {string} address an IP literal, without brackets
 * @returns {string|null} why it is refused, or null when it is a public address
 */
function blockedAddressReason(address) {
    if (net.isIPv4(address)) return blockedIpv4Reason(address);
    if (net.isIPv6(address)) return blockedIpv6Reason(address);
    return 'not an IP address';
}

class EndpointRefused extends Error {}
// The name did not resolve: a fact about the endpoint, not a refusal of the request.
class EndpointUnresolved extends EndpointRefused {}

/**
 * Parses and screens a user-supplied endpoint before any request is made.
 * @param {string} rawUrl
 * @returns {{url: URL, hostname: string, port: number, literalIp: string|null}}
 */
function parsePublicHttpsUrl(rawUrl) {
    let url;
    try {
        url = new URL(rawUrl);
    } catch {
        throw new EndpointRefused('The endpoint is not a valid URL.');
    }
    if (url.protocol !== 'https:') throw new EndpointRefused('Only https endpoints are checked.');
    if (url.username || url.password) throw new EndpointRefused('The endpoint must not contain credentials.');
    const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (hostname === '') throw new EndpointRefused('The endpoint has no host.');
    const port = url.port ? Number(url.port) : 443;
    const literalIp = net.isIP(hostname) ? hostname : null;
    return { url, hostname, port, literalIp };
}

class LookupTimeout extends Error {}

let sharedResolver = null;

// c-ares does its own network I/O, so a slow name never ties up the thread pool that the
// key download's own lookups need. A and AAAA are asked for together; either alone is enough.
async function resolveAddresses(hostname) {
    if (!sharedResolver) sharedResolver = new dns.promises.Resolver({ timeout: RESOLVER_TIMEOUT_MS, tries: RESOLVER_TRIES });
    const [v4, v6] = await Promise.allSettled([sharedResolver.resolve4(hostname), sharedResolver.resolve6(hostname)]);
    const answers = [];
    if (v4.status === 'fulfilled') answers.push(...v4.value.map((address) => ({ address, family: 4 })));
    if (v6.status === 'fulfilled') answers.push(...v6.value.map((address) => ({ address, family: 6 })));
    if (answers.length > 0) return answers;
    const timedOut = [v4, v6].some((result) => result.status === 'rejected' && TIMEOUT_CODES.has(result.reason && result.reason.code));
    if (timedOut) throw new LookupTimeout('resolver timed out');
    throw new Error('no records');
}

/**
 * Resolves the host and requires EVERY answer to be a public address, so a name that
 * returns one public and one private record is refused. Returns the address to connect to.
 *
 * @param {{hostname:string, literalIp:string|null}} target
 * @param {{lookup?: Function, timeoutMs?: number}} [options] injected resolver and time cap (tests)
 * @returns {Promise<{address:string, family:number, all:string[]}>}
 */
async function resolvePublicAddress(target, options = {}) {
    const lookup = options.lookup || resolveAddresses;
    let answers;
    if (target.literalIp) {
        answers = [{ address: target.literalIp, family: net.isIPv6(target.literalIp) ? 6 : 4 }];
    } else {
        // The resolver has its own time limit; this timer is the backstop for any other lookup.
        let timer;
        const timedOut = new Promise((_resolve, reject) => {
            timer = setTimeout(() => reject(new LookupTimeout('lookup timed out')), options.timeoutMs ?? DNS_TIMEOUT_MS);
        });
        try {
            answers = await Promise.race([lookup(target.hostname, { all: true, verbatim: true }), timedOut]);
        } catch (err) {
            const slow = err instanceof LookupTimeout || TIMEOUT_CODES.has(err && err.code);
            throw new EndpointUnresolved(slow ? 'The host name did not resolve in time.' : 'The host name does not resolve.');
        } finally {
            clearTimeout(timer);
        }
    }
    if (!Array.isArray(answers) || answers.length === 0) throw new EndpointUnresolved('The host name did not resolve.');
    const refused = answers.find((answer) => blockedAddressReason(answer.address));
    if (refused) {
        throw new EndpointRefused('The endpoint resolves to a private, loopback, link-local or otherwise non-public address, so it was not contacted.');
    }
    return { address: answers[0].address, family: answers[0].family, all: answers.map((answer) => answer.address) };
}

module.exports = { blockedAddressReason, parsePublicHttpsUrl, resolvePublicAddress, EndpointRefused, EndpointUnresolved };
