'use strict';

// Settings for the hosted connector, all read from environment variables. None of them is a
// secret: the service checks tokens against the identity provider's public keys and forwards
// the caller's own token, so nothing here needs protecting.

const DEFAULT_PORT = 8080;
const DEFAULT_RESOURCE_URL = 'https://mcp.xns.tech/mcp';
const DEFAULT_ISSUER = 'https://auth.xns.tech/auth/realms/scprime';
const DEFAULT_CLIENT_ID = 'xns-mcp';
const DEFAULT_CONSOLE_URL = 'https://console.xns.tech';
const DEFAULT_DOCS_URL = 'https://gitlab.com/scpcorp/relayer-mcp';
const JWKS_PATH = '/protocol/openid-connect/certs';

function requireHttpsUrl(name, value) {
    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        throw new Error(`${name} is not a valid URL`);
    }
    if (parsed.protocol !== 'https:') throw new Error(`${name} must be an https URL`);
    if (parsed.username || parsed.password || parsed.hash) {
        throw new Error(`${name} must not carry credentials or a fragment`);
    }
    return parsed;
}

// On unless set to "off": whether Claude is told to offer to set up the person's Relayer for them.
function parseOfferSetup(raw) {
    if (raw === undefined || raw === '' || raw === 'on') return true;
    if (raw === 'off') return false;
    throw new Error('MCP_OFFER_RELAYER_SETUP must be "on" or "off"');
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
 *            consoleBaseUrl:string, docsUrl:string, messagesFile:(string|undefined), offerSetup:boolean}}
 */
function loadConfig(env = process.env) {
    const resource = requireHttpsUrl('MCP_RESOURCE_URL', env.MCP_RESOURCE_URL || DEFAULT_RESOURCE_URL);
    const issuer = requireHttpsUrl('KEYCLOAK_ISSUER', env.KEYCLOAK_ISSUER || DEFAULT_ISSUER);
    const issuerText = issuer.href.replace(/\/+$/, '');
    const jwksUrl = requireHttpsUrl('KEYCLOAK_JWKS_URL', env.KEYCLOAK_JWKS_URL || `${issuerText}${JWKS_PATH}`);
    const consoleBase = requireHttpsUrl('CONSOLE_API_URL', env.CONSOLE_API_URL || DEFAULT_CONSOLE_URL);
    const docs = requireHttpsUrl('MCP_DOCS_URL', env.MCP_DOCS_URL || DEFAULT_DOCS_URL);
    return {
        port: parsePort(env.PORT),
        resourceUrl: resource.href,
        issuer: issuerText,
        jwksUrl: jwksUrl.href,
        clientId: env.MCP_CLIENT_ID || DEFAULT_CLIENT_ID,
        consoleBaseUrl: consoleBase.origin,
        docsUrl: docs.href,
        // A JSON file of notices for set_up_xns_account; unset uses the empty list in the image.
        messagesFile: env.MCP_MESSAGES_FILE || undefined,
        offerSetup: parseOfferSetup(env.MCP_OFFER_RELAYER_SETUP),
    };
}

module.exports = { loadConfig, DEFAULT_PORT };
