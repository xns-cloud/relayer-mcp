#!/usr/bin/env node
'use strict';

const { isDeepStrictEqual, parseArgs } = require('util');

const HELP = `Connects to a running connector as a person's MCP client does, saves, lists and reads files
in a sandbox, and says for each step whether the answer was right.

  node scripts/sandbox-check.js <address> [--people <number>] [--bad-token]

  <address>          the connector's address: the one local-sandbox.js prints, or a public one
  --people <number>  this many people at the same moment, each with a client and a sandbox of
                     their own (default 1)
  --bad-token        every request carries a sign-in that is no good, as a client with an expired
                     one sends; the sandbox tools need none, so all steps must still pass

One person's answers are printed in full. For more people it is one line each, and the answer of
any step that fails. Each person's sandbox ends by itself. Exit code: 0 when every step of every
person passed, else 1.
`;

const TOOLS = ['demo_put_object', 'demo_list_objects', 'demo_get_object'];
const FILE_LIMIT_BYTES = 256 * 1024;

const TEXT = { name: 'notes/plan.md', content: '# Plan\n\nTry a sandbox first. \u2713\n' };
const JSON_FILE = { name: 'data/stock.json', content: '{"apples": 3, "pears": null}', content_type: 'application/json' };
// A picture of one pixel: bytes that are not text.
const PICTURE = {
    name: 'pictures/dot.png',
    content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    encoding: 'base64',
    content_type: 'image/png',
};

const sizeOf = ({ content, encoding }) => Buffer.byteLength(content, encoding === 'base64' ? 'base64' : 'utf8');

const saves = (file) => ({
    tool: 'demo_put_object',
    args: file,
    expected: { saved: true, name: file.name, size: sizeOf(file), content_type: file.content_type ?? 'text/plain' },
});

const reads = (file) => ({
    tool: 'demo_get_object',
    args: { name: file.name },
    expected: { found: true, name: file.name, size: sizeOf(file), content_type: file.content_type ?? 'text/plain', encoding: file.encoding ?? 'text', content: file.content },
});

// What a person does, in order. `expected` holds the fields the answer must have, `notice` words
// its notice must hold, and `refused` marks a step the tool must turn down. A step with no `notice`
// must get none.
const STEPS = [
    { title: 'save text', ...saves(TEXT), notice: 'in a new sandbox' },
    { title: 'save JSON', ...saves(JSON_FILE) },
    { title: 'save base64', ...saves(PICTURE) },
    { title: 'name taken', tool: 'demo_put_object', args: { name: TEXT.name, content: 'another text' }, expected: { saved: false, name: TEXT.name }, refused: true, notice: 'already has a file with that name' },
    { title: 'too large', tool: 'demo_put_object', args: { name: 'large.txt', content: 'a'.repeat(FILE_LIMIT_BYTES + 1) }, expected: { saved: false, name: 'large.txt' }, refused: true, notice: 'too large' },
    {
        title: 'list',
        tool: 'demo_list_objects',
        args: {},
        expected: { files: [JSON_FILE, TEXT, PICTURE].map((file) => ({ name: file.name, size: sizeOf(file) })), more: false },
    },
    { title: 'read text', ...reads(TEXT) },
    { title: 'read JSON', ...reads(JSON_FILE) },
    { title: 'read base64', ...reads(PICTURE) },
];

function readOptions() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            people: { type: 'string', default: '1' },
            'bad-token': { type: 'boolean', default: false },
            help: { type: 'boolean', short: 'h', default: false },
        },
    });
    if (values.help) return { help: true };
    if (positionals.length !== 1 || !URL.canParse(positionals[0])) throw new Error('Give one address, such as http://127.0.0.1:8080/mcp. See --help.');
    const people = Number(values.people);
    if (!Number.isInteger(people) || people < 1) throw new Error('--people must be a whole number from 1.');
    return { address: new URL(positionals[0]), people, badToken: values['bad-token'] };
}

/** What is wrong with a step's answer, or null. */
function problemWith({ expected, refused = false, notice }, result, answer, sandboxId) {
    if (Boolean(result.isError) !== refused) return refused ? 'it was not turned down' : 'the tool reported a failure';
    for (const [field, value] of Object.entries(expected)) {
        if (!isDeepStrictEqual(answer[field], value)) return `"${field}" is not as expected`;
    }
    if (notice && !answer.notice?.includes(notice)) return `the notice does not say "${notice}"`;
    if (!notice && answer.notice !== undefined) return 'there is a notice';
    if (typeof answer.sandbox_id !== 'string') return 'it names no sandbox';
    if (sandboxId && answer.sandbox_id !== sandboxId) return 'it names another sandbox';
    return null;
}

/** One person from connecting to the last step. Stops at the first step that fails. */
async function runPerson({ address, badToken }) {
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const person = { steps: [], failure: null, sandboxId: null, requests: 0, tooMany: 0 };
    const transport = new StreamableHTTPClientTransport(address, {
        requestInit: badToken ? { headers: { Authorization: 'Bearer not-a-sign-in' } } : {},
        fetch: async (url, init) => {
            person.requests += 1;
            const res = await fetch(url, init);
            if (res.status === 429) person.tooMany += 1;
            return res;
        },
    });
    const client = new Client({ name: 'sandbox-check', version: '1.0.0' });
    let title = 'connect';
    try {
        await client.connect(transport);
        const { tools } = await client.listTools();
        const missing = TOOLS.filter((name) => !tools.some((tool) => tool.name === name));
        if (missing.length) throw new Error(`the connector has no ${missing.join(', ')}`);
        for (const step of STEPS) {
            title = step.title;
            const result = await client.callTool({ name: step.tool, arguments: { ...step.args, ...(person.sandboxId ? { sandbox_id: person.sandboxId } : {}) } });
            const text = result.content[0].text;
            person.steps.push({ title, text });
            const answer = JSON.parse(text);
            const problem = problemWith(step, result, answer, person.sandboxId);
            if (problem) throw new Error(`${problem}: ${text}`);
            person.sandboxId = answer.sandbox_id;
        }
    } catch (err) {
        person.failure = { title, message: err.message };
    } finally {
        await client.close();
    }
    return person;
}

function printInFull({ steps, failure }) {
    for (const { title, text } of steps) {
        if (title !== failure?.title) process.stdout.write(`PASS  ${title}\n${text}\n\n`);
    }
}

function printResult({ failure, requests, steps }, number) {
    const outcome = failure ? `FAIL at "${failure.title}": ${failure.message}` : `PASS  ${steps.map((step) => step.title).join(', ')}`;
    process.stdout.write(`Person ${number}: ${outcome} (${requests} requests)\n`);
}

async function main() {
    const options = readOptions();
    if (options.help) {
        process.stdout.write(HELP);
        return;
    }
    const people = await Promise.all(Array.from({ length: options.people }, () => runPerson(options)));
    if (people.length === 1) printInFull(people[0]);
    people.forEach((person, index) => printResult(person, index + 1));

    const passed = people.filter((person) => !person.failure).length;
    const sandboxes = new Set(people.map((person) => person.sandboxId).filter(Boolean)).size;
    const tooMany = people.reduce((sum, person) => sum + person.tooMany, 0);
    const shared = passed === people.length && sandboxes !== people.length;
    process.stdout.write(`${passed} of ${people.length} passed. Sandboxes: ${sandboxes}. Answers with status 429: ${tooMany}.\n`);
    if (shared) process.stdout.write('FAIL: two people were given the same sandbox.\n');
    if (passed !== people.length || shared) process.exitCode = 1;
}

main().catch((err) => {
    process.stderr.write(`sandbox-check: ${err.message}\n`);
    process.exitCode = 1;
});
