'use strict';

const http = require('http');
const wire = require('./chat-sandbox-wire.json');

const { secret: SECRET_HEADER, sandbox: SANDBOX_HEADER } = wire.requestHeaders;

function readRequest(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('error', reject);
        req.on('end', () => {
            const url = new URL(req.url, 'http://demo.example.test');
            resolve({
                method: req.method,
                path: url.pathname,
                name: url.searchParams.get('name'),
                secret: req.headers[SECRET_HEADER.toLowerCase()] ?? null,
                sandbox: req.headers[SANDBOX_HEADER.toLowerCase()] ?? null,
                contentType: req.headers['content-type'],
                headers: req.headers,
                body: Buffer.concat(chunks),
            });
        });
    });
}

/**
 * A stand-in for the demo server's chat path, on a loopback port, so the connector's real fetch
 * runs. It keeps every request. `answer` turns a request into { status, body, headers, stop }; a body
 * that is not a string is sent as JSON. With `stop`, half of the body is sent, and then the connection
 * is cut (`cut`) or nothing more comes (`stall`).
 */
async function startFakeDemoServer(answer) {
    const requests = [];
    const server = http.createServer(async (req, res) => {
        const request = await readRequest(req);
        requests.push(request);
        const { status, body, headers = wire.responseHeaders.always, stop } = answer(request);
        res.writeHead(status, headers);
        const text = typeof body === 'string' ? body : JSON.stringify(body);
        if (!stop) return res.end(text);
        return res.write(text.slice(0, text.length / 2), () => { if (stop === 'cut') req.socket.destroy(); });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((resolve) => {
            server.close(resolve);
            server.closeAllConnections();
        }),
    };
}

/** Answers with the exchange whose request is the one received, or 400 when there is none. */
function answerFromWire({ method, name, sandbox, contentType, body }) {
    const match = Object.values(wire.exchanges).find(({ request }) => request.method === method
        && request.name === name
        && request.sandbox === sandbox
        && (method !== 'PUT' || (request.contentType === contentType && request.bodyBase64 === body.toString('base64'))));
    return (match ?? wire.exchanges.badRequest).response;
}

/** Answers that keep what is saved, in the fixture's shapes. An id it did not give gets a new sandbox. */
function createKeepingAnswers() {
    const sandboxes = new Map();
    const shapes = Object.fromEntries(Object.entries(wire.exchanges).map(([id, { response }]) => [id, response.body]));
    const open = () => {
        const id = `sbx_${String(sandboxes.size + 1).padStart(32, '0')}`;
        sandboxes.set(id, new Map());
        return id;
    };
    return ({ method, name, sandbox, contentType, body }) => {
        const unknown = sandbox !== null && !sandboxes.has(sandbox);
        const id = sandbox === null || unknown ? open() : sandbox;
        const files = sandboxes.get(id);
        const known = { sandbox_id: id, replaced: unknown, ...(unknown ? { unknown_id: true } : {}) };
        if (method === 'PUT') {
            if (files.has(name)) return { ...wire.exchanges.saveNameTaken.response, body: { ...shapes.saveNameTaken, ...known } };
            files.set(name, { body, contentType });
            return { status: 200, body: { ...shapes.firstSave, name, size: body.length, content_type: contentType, ...known } };
        }
        if (name === null) {
            const listed = [...files].map(([key, file]) => ({ name: key, size: file.body.length }));
            return { status: 200, body: { ...shapes.list, files: listed, ...known } };
        }
        const file = files.get(name);
        if (!file) return { status: 200, body: { ...shapes.readMissing, name, ...known } };
        return {
            status: 200,
            body: { ...shapes.read, name, size: file.body.length, content_type: file.contentType, content_base64: file.body.toString('base64'), ...known },
        };
    };
}

module.exports = { wire, startFakeDemoServer, answerFromWire, createKeepingAnswers };
