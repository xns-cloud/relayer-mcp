'use strict';

// Settings for the hosted connector, all read from environment variables. One of them is a
// secret: DEMO_CHAT_SECRET, which the demo server knows this connector by. Tokens need none: the
// service checks them against the identity provider's public keys and forwards the caller's own.

const DEFAULT_PORT = 8080;
const DEFAULT_RESOURCE_URL = 'https://mcp.xns.tech/mcp';
const DEFAULT_ISSUER = 'https://auth.xns.tech/auth/realms/scprime';
const DEFAULT_CLIENT_ID = 'xns-mcp';
const DEFAULT_CONSOLE_URL = 'https://console.xns.tech';
const DEFAULT_DOCS_URL = 'https://gitlab.com/scpcorp/relayer-mcp';
const DEFAULT_DEMO_APP_URL = 'https://relayer-demo.xns.tech';
const JWKS_PATH = '/protocol/openid-connect/certs';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// A header carries the secret, so it is printable ASCII with no space.
const USABLE_SECRET = /^[\x21-\x7e]{32,256}$/;

function parseUrl(name, value) {
    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        throw new Error(`${name} is not a valid URL`);
    }
    if (parsed.username || parsed.password || parsed.hash) {
        throw new Error(`${name} must not carry credentials or a fragment`);
    }
    return parsed;
}

function requireHttpsUrl(name, value) {
    const parsed = parseUrl(name, value);
    if (parsed.protocol !== 'https:') throw new Error(`${name} must be an https URL`);
    return parsed;
}

// The secret goes to this address, so plain http is for a demo server on this same machine only.
function requireHttpsOrLoopbackUrl(name, value) {
    const parsed = parseUrl(name, value);
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname))) return parsed;
    throw new Error(`${name} must be an https URL, or http on this machine`);
}

function parsePort(raw) {
    if (raw === undefined || raw === '') return DEFAULT_PORT;
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('PORT must be a whole number from 1 to 65535');
    }
    return port;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {{port:number, resourceUrl:string, issuer:string, jwksUrl:string, clientId:string,
 *            consoleBaseUrl:string, demoAppUrl:string, demoChatSecret:(string|undefined),
 *            docsUrl:string, messagesFile:(string|undefined)}}
 */
function loadConfig(env = process.env) {
    const resource = requireHttpsUrl('MCP_RESOURCE_URL', env.MCP_RESOURCE_URL || DEFAULT_RESOURCE_URL);
    const issuer = requireHttpsUrl('KEYCLOAK_ISSUER', env.KEYCLOAK_ISSUER || DEFAULT_ISSUER);
    const issuerText = issuer.href.replace(/\/+$/, '');
    const jwksUrl = requireHttpsUrl('KEYCLOAK_JWKS_URL', env.KEYCLOAK_JWKS_URL || `${issuerText}${JWKS_PATH}`);
    const consoleBase = requireHttpsUrl('CONSOLE_API_URL', env.CONSOLE_API_URL || DEFAULT_CONSOLE_URL);
    const docs = requireHttpsUrl('MCP_DOCS_URL', env.MCP_DOCS_URL || DEFAULT_DOCS_URL);
    const demoApp = requireHttpsOrLoopbackUrl('DEMO_APP_URL', env.DEMO_APP_URL || DEFAULT_DEMO_APP_URL);
    return {
        port: parsePort(env.PORT),
        resourceUrl: resource.href,
        issuer: issuerText,
        jwksUrl: jwksUrl.href,
        clientId: env.MCP_CLIENT_ID || DEFAULT_CLIENT_ID,
        consoleBaseUrl: consoleBase.origin,
        demoAppUrl: demoApp.origin,
        // One that can't be used counts as none: the sandbox tools then say so, and the rest works.
        demoChatSecret: USABLE_SECRET.test(env.DEMO_CHAT_SECRET || '') ? env.DEMO_CHAT_SECRET : undefined,
        docsUrl: docs.href,
        // A JSON file of notices for set_up_xns_account; unset uses the list in the image.
        messagesFile: env.MCP_MESSAGES_FILE || undefined,
    };
}

module.exports = { loadConfig, DEFAULT_PORT };
