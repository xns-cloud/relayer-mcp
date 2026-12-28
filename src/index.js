#!/usr/bin/env node
'use strict';

// Node 24+ guard — runs BEFORE the SDK loads so users on older runtimes get a
// remediation message instead of a SyntaxError from a dependency.
const { checkNodeVersion } = require('./lib/nodeVersion');
const nodeCheck = checkNodeVersion(process.versions.node);
if (!nodeCheck.ok) {
    process.stderr.write(nodeCheck.message);
    process.exit(1);
}

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');

// Name and version both derive from package.json so the runtime server, the npm
// package, and the registry card cannot drift apart (CONTRACT-1, E-A2 review).
// package.json mcpName is the immutable registry identity, pinned by
// registryIdentity.test.js.
// The instructions go back in the initialize reply, so a client learns what
// XNS is and which tool to run first before it lists the tools.
const server = new McpServer({
    name: require('../package.json').mcpName,
    title: 'XNS Relayer MCP',
    version: require('../package.json').version,
}, { instructions: require('./lib/serverInstructions') });

const { isInContainer } = require('./lib/environmentProbe');

// The Relayer the tools talk to: XNS_RELAYER_URL and XNS_S3_ENDPOINT, localhost by default.
// A host that is not loopback, private or .local must be https, or the server does not start.
const { resolveRelayerConfig } = require('./lib/relayerConfig');
let relayerConfig;
try {
    relayerConfig = resolveRelayerConfig(process.env);
} catch (err) {
    process.stderr.write(`relayer-mcp: ${err.message}\n`);
    process.exit(1);
}
// Tools that carry a sign-in token to the Relayer UI never follow a redirect: it would hand
// the token to whatever host the redirect names.
const relayerUiOptions = { relayerUiBase: relayerConfig.relayerUiBase, maxRedirects: 0 };

// Register all 23 tools
require('./tools/checkPrerequisites')(server);
require('./tools/startRegistration')(server);
require('./tools/checkEmailVerified')(server);
require('./tools/installRelayer')(server, { containerProbed: isInContainer() });
require('./tools/checkRelayerHealth')(server);
require('./tools/startClaim')(server, relayerUiOptions);
require('./tools/checkClaimStatus')(server, relayerUiOptions);
require('./tools/getHostTags')(server, relayerUiOptions);
require('./tools/configureVpd')(server, relayerUiOptions);
require('./tools/verifyStorage')(server, {
    ...relayerUiOptions, s3Endpoint: relayerConfig.s3Endpoint, relayerUrlSet: relayerConfig.relayerUrlSet,
});
require('./tools/setupCliCredentials')(server, { ...relayerUiOptions, s3Endpoint: relayerConfig.s3Endpoint });
require('./tools/describeSettings')(server, relayerUiOptions);
require('./tools/updateSettings')(server, relayerUiOptions);
require('./tools/restartService')(server, relayerUiOptions);
require('./tools/manageBackups')(server, relayerUiOptions);

// S3 data tools: keys and endpoint come from the user's XNS profile.
const s3Options = { s3Endpoint: relayerConfig.s3Endpoint };
require('./tools/listBuckets')(server, s3Options);
require('./tools/listObjects')(server, s3Options);
require('./tools/headObject')(server, s3Options);
require('./tools/getObject')(server, s3Options);
require('./tools/presignUrl')(server, s3Options);
require('./tools/createBucket')(server, s3Options);
require('./tools/putObject')(server, s3Options);
require('./tools/deleteObject')(server, s3Options);

async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
}

main().catch((err) => {
    process.stderr.write(`relayer-mcp fatal: ${err.stack || err.message}\n`);
    process.exit(1);
});

module.exports = { server };
