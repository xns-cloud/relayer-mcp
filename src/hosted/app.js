'use strict';

const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { OAuthError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');
const { createRequestLogger, createDiagnosticLogger, createEventLogger, methodLabel } = require('./logger');
const { createConsoleClient } = require('./consoleClient');
const { createMessageSource } = require('./messages');
const { createDemoStorage } = require('./demoStorage');
const { TOO_LARGE } = require('./tools/demoObjects');
const { failureResult } = require('./tools/results');
const { buildInstructions, loadPage, registerConciergePage } = require('./concierge');
const pkg = require('../../package.json');

// DECISION: a name of its own, so an app that has both servers can tell this one from the XNS
// Relayer MCP, which keeps the registry name in package.json.
// hosted/package.json carries the same name.
const SERVER_NAME = 'tech.xns/cloud-storage';
const SERVER_TITLE = 'XNS Cloud Storage';

// A sandbox file of 256 KB is up to 512 KB as JSON text full of quotes, and 342 KB as base64.
const MAX_BODY = '1mb';
// The order tools/list gives: the ones that need no sign-in first.
const TOOL_MODULES = [
    require('./tools/welcomeToXns'),
    require('./tools/estimateStorageCost'),
    require('./tools/getRelayerSetupBundle'),
    require('./tools/demoObjects'),
    require('./tools/setUpXnsAccount'),
    require('./tools/getAccountStatus'),
    require('./tools/listMyRelayers'),
    require('./tools/diagnoseRelayerEndpoint'),
];

// What a caller with no sign-in may do: start a session, list the tools, and call the tools
// that return the same text to everyone or use a sandbox that belongs to nobody's account.
// Everything else gets the 401 that starts sign-in.
// set_up_xns_account is behind sign-in on purpose: the sign-in page is where a new person
// registers, and the account is made for the sign-in that comes back.
// DECISION: diagnose_relayer_endpoint stays behind sign-in because it makes this server contact
// an address the caller names.
// server/discover is the first message some clients send, before initialize. A 401 there makes
// the client treat the whole server as needing sign-in and hide every tool, the open ones too.
// DECISION: this stays a list of named methods, so a method added later is refused until it is
// listed here.
// The page and the prompt are the same for everyone, so reading them needs no sign-in either.
const OPEN_METHODS = new Set([
    'server/discover', 'initialize', 'notifications/initialized', 'ping', 'tools/list',
    'resources/list', 'resources/templates/list', 'resources/read', 'prompts/list', 'prompts/get',
]);
const OPEN_TOOLS = new Set([
    'welcome_to_xns', 'estimate_storage_cost', 'get_relayer_setup_bundle',
    'demo_put_object', 'demo_list_objects', 'demo_get_object',
]);

const GET_STARTED_PROMPT = 'Show me the XNS welcome page and help me get set up.';

// Requests without sign-in share one budget, so a flood of them cannot crowd out signed-in
// callers, who are never counted against it.
// DECISION: one shared budget, not one per address. Behind a proxy every caller arrives from
// the proxy's address, so a per-address limit belongs at the proxy.
// A new person makes about 11 requests: 7 to connect, the welcome page and 3 sandbox calls. Ten
// people at the same moment fit twice over.
// The refill is above the 50 a second the proxy lets one address send, so one address alone can't
// hold the budget empty for everyone else.
const ANONYMOUS_BURST = 240;
const ANONYMOUS_PER_SECOND = 60;

function createAnonymousBudget({ burst = ANONYMOUS_BURST, perSecond = ANONYMOUS_PER_SECOND, now = Date.now } = {}) {
    let available = burst;
    let last = now();
    return function take() {
        const current = now();
        available = Math.min(burst, available + (Math.max(0, current - last) / 1000) * perSecond);
        last = current;
        if (available < 1) return false;
        available -= 1;
        return true;
    };
}

/** True when a parsed request body is one message that needs no sign-in. A batch never is. */
function isOpenRequest(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    if (OPEN_METHODS.has(body.method)) return true;
    if (body.method !== 'tools/call') return false;
    const name = body.params && typeof body.params === 'object' ? body.params.name : undefined;
    return typeof name === 'string' && OPEN_TOOLS.has(name);
}

function metadataPathFor(resourceUrl) {
    const { pathname } = new URL(resourceUrl);
    return `/.well-known/oauth-protected-resource${pathname === '/' ? '' : pathname}`;
}

// Wraps registerTool so each call records which tool ran and how it ended, for the one log
// line per request, and so an unexpected throw becomes a plain tool error without detail.
function instrument(server, meta, logFailure) {
    return {
        registerTool(name, config, handler) {
            return server.registerTool(name, config, async (...args) => {
                meta.tool = name;
                try {
                    const result = await handler(...args);
                    meta.outcome = result && result.isError ? 'tool_error' : 'ok';
                    return result;
                } catch (err) {
                    meta.outcome = 'error';
                    logFailure(`tool_failed:${name}`, err);
                    return failureResult('The tool failed unexpectedly. Try again later.');
                }
            });
        },
    };
}

/**
 * Builds the express app. A new MCP server and transport are made for every request and
 * nothing is kept between requests, so one caller's data cannot reach another's.
 *
 * @param {object} options
 * @param {object} options.config           from loadConfig
 * @param {{verifyAccessToken: Function}} options.verifier
 * @param {(line:string) => void} [options.logWrite]
 * @param {(line:string) => void} [options.diagnosticWrite]  server-side failure details (stderr by default)
 * @param {typeof fetch} [options.fetchImpl]  injected fetch for the account service and the demo server (tests)
 * @param {object} [options.toolOptions]      injected lookup/request/data dirs (tests)
 * @param {{burst?:number, perSecond?:number, now?:Function}} [options.anonymousBudget]  the shared budget for requests without sign-in (tests)
 * @param {() => number} [options.now]        the clock the sandbox's log lines go by (tests)
 */
function createApp({ config, verifier, logWrite, diagnosticWrite, fetchImpl, toolOptions = {}, anonymousBudget, now }) {
    // Read the data files now, once, and fail at start-up if one is missing.
    require('./tools/estimateStorageCost').loadData(toolOptions.dataDir);
    loadPage();
    const app = express();
    app.disable('x-powered-by');
    const logRequest = createRequestLogger(logWrite);
    const logFailure = createDiagnosticLogger(diagnosticWrite);
    const logEvent = createEventLogger(diagnosticWrite);
    const consoleClient = createConsoleClient({ baseUrl: config.consoleBaseUrl, fetchImpl, logFailure });
    // Read now, so a bad messages file stops the server at start-up.
    const messages = createMessageSource({ file: config.messagesFile, logFailure });
    if (!config.demoChatSecret) logEvent('setting_missing_or_not_usable', { setting: 'DEMO_CHAT_SECRET' });
    const demoStorage = createDemoStorage({ appUrl: config.demoAppUrl, secret: config.demoChatSecret, fetchImpl, now, logEvent, logFailure });
    const metadataPath = metadataPathFor(config.resourceUrl);
    const metadataUrl = new URL(metadataPath, config.resourceUrl).href;
    const resourcePath = new URL(config.resourceUrl).pathname;
    const resourceMetadata = {
        resource: config.resourceUrl,
        authorization_servers: [config.issuer],
        bearer_methods_supported: ['header'],
        scopes_supported: ['openid'],
        resource_name: SERVER_TITLE,
        resource_documentation: config.docsUrl,
    };

    app.get('/health', (_req, res) => {
        res.json({ status: 'ok', version: pkg.version });
    });
    for (const route of new Set([metadataPath, '/.well-known/oauth-protected-resource'])) {
        app.get(route, (_req, res) => { res.json(resourceMetadata); });
    }

    const instructions = buildInstructions();

    function buildServer(meta) {
        const server = new McpServer({ name: SERVER_NAME, title: SERVER_TITLE, version: pkg.version }, { instructions });
        const registrar = instrument(server, meta, logFailure);
        const toolContext = { consoleClient, demoStorage, logFailure, messages, ...toolOptions };
        for (const register of TOOL_MODULES) register(registrar, toolContext);
        registerConciergePage(server, { resourceUrl: config.resourceUrl });
        server.registerPrompt('get_started', {
            title: 'Get started with XNS',
            description: 'Shows the XNS welcome page and walks you through setting up storage.',
        }, () => ({ messages: [{ role: 'user', content: { type: 'text', text: GET_STARTED_PROMPT } }] }));
        return server;
    }

    // inflate: false refuses compressed bodies outright, so nothing is decompressed.
    const parseJson = express.json({ limit: MAX_BODY, inflate: false });
    const requireAuth = requireBearerAuth({ verifier, resourceMetadataUrl: metadataUrl });

    function logEachRequest(req, res, next) {
        const startedAt = process.hrtime.bigint();
        req.mcpMeta = { tool: null, outcome: null };
        // 'close' fires for every request, including one the client abandoned.
        res.on('close', () => {
            const meta = req.mcpMeta;
            const sub = req.auth && req.auth.extra ? req.auth.extra.sub : undefined;
            let outcome = meta.outcome;
            if (!outcome) outcome = res.statusCode < 400 ? 'ok' : `http_${res.statusCode}`;
            if (!meta.outcome && !res.writableFinished) outcome = 'aborted';
            logRequest({
                tool: meta.tool || methodLabel(req.body),
                sub,
                outcome,
                latencyMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
            });
        });
        next();
    }

    // Who sent an open request, or null. A token that fails, or can't be checked, counts as none:
    // a client keeps sending an expired token, and an open tool needs none to begin with.
    async function signedInCaller(header = '') {
        const [type, token] = header.split(' ');
        if (type.toLowerCase() !== 'bearer' || !token) return null;
        try {
            return await verifier.verifyAccessToken(token);
        } catch (err) {
            if (!(err instanceof OAuthError)) logFailure('token_check_failed', err);
            return null;
        }
    }

    // An open request is answered with or without a valid token, and counts against the shared
    // budget without one. Any other request needs a valid token; the refusal is the HTTP 401
    // itself, sent before the MCP server sees the message, which is what starts sign-in in the
    // client.
    // DECISION: a request that is not a POST goes on to the 405 below, which serves nothing, with or
    // without a token. Clients open a GET stream right after starting a session, and a 401 there
    // starts sign-in at connect instead of at the first tool that needs it. A client that still holds
    // an expired token sends it there too.
    const takeAnonymous = createAnonymousBudget(anonymousBudget);

    async function requireAuthUnlessOpen(req, res, next) {
        if (req.method !== 'POST') return next();
        if (!isOpenRequest(req.body)) return requireAuth(req, res, next);
        const caller = await signedInCaller(req.headers.authorization);
        if (caller) {
            req.auth = caller;
            return next();
        }
        if (takeAnonymous()) return next();
        res.set('Retry-After', '1');
        return res.status(429).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Too many requests without sign-in. Try again shortly.' }, id: null });
    }

    app.use(resourcePath, logEachRequest, parseJson, requireAuthUnlessOpen);

    app.post(resourcePath, async (req, res) => {
        const server = buildServer(req.mcpMeta);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', () => {
            transport.close().catch(() => {});
            server.close().catch(() => {});
        });
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (err) {
            req.mcpMeta.outcome = 'error';
            logFailure('request_failed', err);
            if (!res.headersSent) {
                res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
            }
        }
    });

    app.all(resourcePath, (_req, res) => {
        res.set('Allow', 'POST');
        res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
    });

    // Body parse failures and anything else: a plain answer, never a stack trace.
    app.use((err, _req, res, next) => {
        const status = err && err.status >= 400 && err.status < 500 ? err.status : 500;
        if (status === 500) logFailure('unhandled_error', err);
        if (res.headersSent) return next(err);
        // A request this large can only be a file for the sandbox, so the answer is the sandbox's own.
        const unread = status === 413 ? TOO_LARGE : 'Request could not be read';
        return res.status(status).json({ jsonrpc: '2.0', error: { code: status === 500 ? -32603 : -32700, message: status === 500 ? 'Internal server error' : unread }, id: null });
    });

    return app;
}

module.exports = { createApp, metadataPathFor };
