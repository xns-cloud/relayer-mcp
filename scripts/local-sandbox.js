#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { fork } = require('child_process');
const { once } = require('events');
const { parseArgs } = require('util');

const ROOT = path.join(__dirname, '..');
const HOST = '127.0.0.1';
const SIGN_IN_PATH = '/test-sign-in';
const SIGN_IN_SECONDS = 3600;
// How this script starts itself a second time, as the demo server.
const AS_DEMO_SERVER = '--as-demo-server';

const HELP = `Runs the hosted connector and the demo server that keeps its sandbox files, both on this
machine, and prints their two addresses. Nothing it starts contacts another machine.

  node scripts/local-sandbox.js --relayer-ui <folder> [--wrong-secret] [--with-account]

  --relayer-ui <folder>  a relayer-ui source folder; its demo-backend is the demo server
  --wrong-secret         give the connector another secret than the demo server has
  --with-account         let the tools that need sign-in work too. This adds:
                           - a test sign-in. GET ${SIGN_IN_PATH} on the connector's own address
                             answers {"access_token", "token_type", "expires_in"}. Send it with
                             each request as "Authorization: Bearer <access_token>". It is good
                             for ${SIGN_IN_SECONDS / 60} minutes, in this run only.
                           - a stand-in for the account service, kept in memory. It starts with
                             no account: the first set_up_xns_account call creates one on the
                             plan it is given, and later calls find it. list_my_relayers shows
                             one Relayer.

DEMO_* settings go to the demo server as they are, for example DEMO_CAP=2 for two sandboxes at a
time and DEMO_IDLE_MIN=1 to end one after a minute without use. The secret the two servers share
is made at each start and kept in memory.

The connector's watch lines go to stderr. All else, the demo server's lines too, goes to stdout.
Stop it with Ctrl+C. Install both folders first:
  npm ci --ignore-scripts
  npm ci --ignore-scripts --prefix <folder>/demo-backend

Try it with: node scripts/sandbox-check.js <the connector's address>
`;

const newSecret = () => crypto.randomBytes(32).toString('base64url');

function readOptions() {
    const { values } = parseArgs({
        options: {
            'relayer-ui': { type: 'string' },
            'wrong-secret': { type: 'boolean', default: false },
            'with-account': { type: 'boolean', default: false },
            help: { type: 'boolean', short: 'h', default: false },
        },
    });
    if (values.help) return { help: true };
    if (!values['relayer-ui']) throw new Error('--relayer-ui <folder> is missing. See --help.');
    return {
        demoBackend: path.resolve(values['relayer-ui'], 'demo-backend'),
        wrongSecret: values['wrong-secret'],
        withAccount: values['with-account'],
    };
}

/** Names the first thing that is missing, and the command that puts it there. */
function requireInstalled(demoBackend) {
    if (!fs.existsSync(path.join(demoBackend, 'chatSandbox.js'))) {
        throw new Error(`${demoBackend} has no chatSandbox.js. --relayer-ui must be a relayer-ui folder whose demo server has chat sandboxes.`);
    }
    const installs = [
        [path.join(ROOT, 'node_modules', '@modelcontextprotocol', 'sdk'), `npm ci --ignore-scripts --prefix ${ROOT}`],
        [path.join(demoBackend, 'node_modules', 'express'), `npm ci --ignore-scripts --prefix ${demoBackend}`],
    ];
    for (const [folder, command] of installs) {
        if (!fs.existsSync(folder)) throw new Error(`Packages are missing. Run this first: ${command}`);
    }
}

// ---- The demo server, in a process of its own: it shares source files that find their packages
// through NODE_PATH, and Node reads that only when it starts.

/** Runs in the second process. Tells the first its port, and ends when the first is gone. */
async function runDemoServer([demoBackend, folder]) {
    process.on('SIGINT', () => {}); // Ctrl+C reaches both processes; the first one ends this one.
    process.on('disconnect', () => process.exit(0));
    const { start } = require(path.join(demoBackend, 'server.js'));
    const clientDir = path.join(folder, 'client');
    fs.mkdirSync(clientDir);
    fs.writeFileSync(path.join(clientDir, 'index.html'), '<!doctype html><title>Website demo</title><p>This page stands in for the website demo.</p>\n');
    const { uiPort } = await start({
        host: HOST,
        uiPort: 0,
        s3Port: 0,
        dataRoot: path.join(folder, 'data'),
        providerTempDir: path.join(folder, 'providers'),
        clientDir,
        fetchJsonToFile: async () => { throw new Error('a local run downloads nothing'); },
    });
    process.send({ uiPort });
}

/** Starts the demo server and resolves to the process and its address. */
async function startDemoServer(demoBackend, folder, secret) {
    const child = fork(__filename, [AS_DEMO_SERVER, demoBackend, folder], {
        env: {
            ...process.env,
            NODE_PATH: path.join(demoBackend, 'node_modules'),
            RELAYER_UI_LOG_FILE: path.join(folder, 'relayer-ui.log'),
            DEMO_CHAT_SECRET: secret,
        },
        // Its error lines go to stdout, so stderr holds the connector's watch lines alone.
        stdio: ['ignore', 'inherit', 1, 'ipc'],
    });
    const ready = await Promise.race([once(child, 'message'), once(child, 'exit').then(() => null)]);
    if (!ready) throw new Error('The demo server did not start. Its own message is above.');
    return { child, address: `http://${HOST}:${ready[0].uiPort}` };
}

// ---- The connector, in this process.

/** What the account service answers, from memory. Its one account is made by the first set-up call. */
function createStandInConsole() {
    const accounts = [];
    const PRICES = { six: 6, twelve: 12 };
    const report = (created) => ({ created, totalThisMonthUsd: 0, accounts });
    const routes = {
        'POST /api/mcp/account-setup': ({ plan = 'six' }) => {
            if (accounts.length) return report(false);
            accounts.push({ id: '1', name: 'Primary Account', plan: { id: plan, kind: plan, usdPerTb: PRICES[plan] }, chargesThisMonthUsd: 0, suspended: false, freeTier: { consumedAt: null, enforcedAt: null } });
            return report(true);
        },
        'GET /api/mcp/account-status': () => report(false),
        'GET /api/auth/machine-credentials': () => [
            { id: 1, label: 'my-server', created_at: '2026-01-05T09:00:00Z', last_used_at: '2026-01-06T09:00:00Z', revoked_at: null, installation: { installation_state: 'active' } },
        ],
    };
    return ({ pathname }, { method, body }) => {
        const route = routes[`${method} ${pathname}`];
        return route ? Response.json(route(body ? JSON.parse(body) : {})) : new Response(null, { status: 404 });
    };
}

/** The connector's way out: the demo server, and the stand-in for the account service. */
function createLocalFetch({ demoAddress, consoleAddress }) {
    const answerAsConsole = createStandInConsole();
    return async (address, init) => {
        const url = new URL(address);
        if (url.origin === demoAddress) return fetch(address, init);
        if (url.origin === consoleAddress) return answerAsConsole(url, init);
        throw new Error('a local run contacts nothing else');
    };
}

/** Starts the connector and resolves to its address. */
async function startConnector({ demoAddress, secret, withAccount }) {
    const express = require('express');
    const { createApp } = require('../src/hosted/app');
    const { createTokenVerifier } = require('../src/hosted/tokenVerifier');
    const { createSigner, testConfig } = require('../src/__tests__/hosted/helpers');

    const config = testConfig({ demoAppUrl: demoAddress, demoChatSecret: secret });
    const signer = createSigner();
    const verifier = createTokenVerifier({ ...config, fetchImpl: signer.fetchImpl });
    const server = express();
    if (withAccount) {
        server.get(SIGN_IN_PATH, (_req, res) => {
            res.json({ access_token: signer.sign({}, { expiresInSeconds: SIGN_IN_SECONDS }), token_type: 'Bearer', expires_in: SIGN_IN_SECONDS });
        });
    }
    server.use(createApp({
        config,
        verifier,
        fetchImpl: createLocalFetch({ demoAddress, consoleAddress: config.consoleBaseUrl }),
        // diagnose_relayer_endpoint looks a name up before it connects, so here it goes no further.
        toolOptions: { lookup: async () => { throw new Error('a local run looks up no names'); } },
    }));
    const listener = server.listen(0, HOST);
    await once(listener, 'listening');
    return `http://${HOST}:${listener.address().port}${new URL(config.resourceUrl).pathname}`;
}

async function main() {
    const options = readOptions();
    if (options.help) {
        process.stdout.write(HELP);
        return;
    }
    requireInstalled(options.demoBackend);

    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'local-sandbox-'));
    process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }));
    const secret = newSecret();
    const demo = await startDemoServer(options.demoBackend, folder, secret);

    let stopping = false;
    const stop = () => {
        stopping = true;
        if (demo.child.connected) demo.child.disconnect();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    demo.child.on('exit', () => {
        if (!stopping) process.stderr.write('The demo server has stopped, so this run ends.\n');
        process.exit(stopping ? 0 : 1);
    });

    const connector = await startConnector({
        demoAddress: demo.address,
        secret: options.wrongSecret ? newSecret() : secret,
        withAccount: options.withAccount,
    });
    process.stdout.write(`Connector: ${connector}\nWebsite demo: ${demo.address}/\n`);
}

const [mode, ...rest] = process.argv.slice(2);
(mode === AS_DEMO_SERVER ? runDemoServer(rest) : main()).catch((err) => {
    process.stderr.write(`local-sandbox: ${err.message}\n`);
    process.exit(1);
});
