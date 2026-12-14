#!/usr/bin/env node
'use strict';

// Hosted entry point: stateless streamable HTTP, one bearer token per request.
// The stdio entry point (src/index.js) is unchanged and does not load any of this.

const { checkNodeVersion } = require('../lib/nodeVersion');
const nodeCheck = checkNodeVersion(process.versions.node);
if (!nodeCheck.ok) {
    process.stderr.write(nodeCheck.message);
    process.exit(1);
}

const { loadConfig } = require('./config');
const { createTokenVerifier } = require('./tokenVerifier');
const { createApp } = require('./app');
const { createDiagnosticLogger } = require('./logger');

function main() {
    let config;
    try {
        config = loadConfig(process.env);
    } catch (err) {
        process.stderr.write(`relayer-mcp hosted: ${err.message}\n`);
        process.exit(1);
    }
    const verifier = createTokenVerifier({
        issuer: config.issuer,
        jwksUrl: config.jwksUrl,
        resourceUrl: config.resourceUrl,
        clientId: config.clientId,
        logFailure: createDiagnosticLogger(),
    });
    const app = createApp({ config, verifier });
    const server = app.listen(config.port, () => {
        process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), event: 'listening', port: config.port })}\n`);
    });
    const shutdown = () => server.close(() => process.exit(0));
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

main();
