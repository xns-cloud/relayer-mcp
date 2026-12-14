'use strict';

const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { createRequestLogger, createDiagnosticLogger, methodLabel } = require('./logger');
const { createConsoleClient } = require('./consoleClient');
const { failureResult } = require('./tools/results');
const pkg = require('../../package.json');

const MAX_BODY = '256kb';
const SERVER_INSTRUCTIONS = 'XNS is S3-compatible cloud object storage: $6 or $12 per TB a month (1 TB = 1024 GB). These tools read the signed-in user\'s account status and Relayers, estimate storage cost, produce Relayer setup text, and check a Relayer\'s public https address. They change nothing.';

const TOOL_MODULES = [
    require('./tools/getAccountStatus'),
    require('./tools/estimateStorageCost'),
    require('./tools/listMyRelayers'),
    require('./tools/getRelayerSetupBundle'),
    require('./tools/diagnoseRelayerEndpoint'),
];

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
 * @param {typeof fetch} [options.fetchImpl]  injected fetch for the account service (tests)
 * @param {object} [options.toolOptions]      injected lookup/request/data dirs (tests)
 */
function createApp({ config, verifier, logWrite, diagnosticWrite, fetchImpl, toolOptions = {} }) {
    // Read the data files now, once, and fail at start-up if one is missing.
    require('./tools/estimateStorageCost').loadData(toolOptions.dataDir);
    require('./tools/getRelayerSetupBundle').loadCloudInit(toolOptions.dataDir);
    const app = express();
    app.disable('x-powered-by');
    const logRequest = createRequestLogger(logWrite);
    const logFailure = createDiagnosticLogger(diagnosticWrite);
    const consoleClient = createConsoleClient({ baseUrl: config.consoleBaseUrl, fetchImpl, logFailure });
    const metadataPath = metadataPathFor(config.resourceUrl);
    const metadataUrl = new URL(metadataPath, config.resourceUrl).href;
    const resourcePath = new URL(config.resourceUrl).pathname;
    const resourceMetadata = {
        resource: config.resourceUrl,
        authorization_servers: [config.issuer],
        bearer_methods_supported: ['header'],
        scopes_supported: ['openid'],
        resource_name: 'XNS',
        resource_documentation: config.docsUrl,
    };

    app.get('/health', (_req, res) => {
        res.json({ status: 'ok', version: pkg.version });
    });
    for (const route of new Set([metadataPath, '/.well-known/oauth-protected-resource'])) {
        app.get(route, (_req, res) => { res.json(resourceMetadata); });
    }

    function buildServer(meta) {
        const server = new McpServer({ name: pkg.mcpName, version: pkg.version }, { instructions: SERVER_INSTRUCTIONS });
        const registrar = instrument(server, meta, logFailure);
        for (const register of TOOL_MODULES) register(registrar, { consoleClient, ...toolOptions });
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

    app.use(resourcePath, logEachRequest, parseJson, requireAuth);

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
        return res.status(status).json({ jsonrpc: '2.0', error: { code: status === 500 ? -32603 : -32700, message: status === 500 ? 'Internal server error' : 'Request could not be read' }, id: null });
    });

    return app;
}

module.exports = { createApp, metadataPathFor };
