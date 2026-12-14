'use strict';

/**
 * The eight S3 data tools, against a mocked S3 client (no network).
 * Each tool is registered with a fake server and called through its real handler,
 * after its input has been parsed by its own zod schema.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { z } = require('zod');
const { Readable } = require('stream');

const MIB = 1024 * 1024;

function register(moduleName, options = {}) {
    let tool;
    require(`../tools/${moduleName}`)(
        { registerTool: (name, config, handler) => { tool = { name, config, handler }; } },
        options
    );
    const schema = z.object(tool.config.inputSchema);
    return {
        name: tool.name,
        config: tool.config,
        schema,
        async call(input) {
            const reply = await tool.handler(schema.parse(input));
            return JSON.parse(reply.content[0].text);
        },
    };
}

// A mock S3 client: `answers` maps a command class name to a function returning the reply.
function mockS3(answers = {}) {
    const send = jest.fn(async (command) => {
        const answer = answers[command.constructor.name];
        if (!answer) throw new Error(`unexpected command ${command.constructor.name}`);
        return answer(command.input);
    });
    return { send };
}

const body = (bytes) => ({ transformToByteArray: async () => new Uint8Array(bytes) });

function s3Error(name, status, message = 'denied') {
    return Object.assign(new Error(message), { name, $metadata: { httpStatusCode: status } });
}

describe('list_buckets', () => {
    test('returns names and ISO creation dates', async () => {
        const s3Client = mockS3({ ListBucketsCommand: () => ({ Buckets: [{ Name: 'alpha', CreationDate: new Date('2026-01-02T03:04:05Z') }, { Name: 'beta' }] }) });
        const reply = await register('listBuckets', { s3Client }).call({});
        expect(reply).toEqual({
            success: true,
            count: 2,
            buckets: [{ name: 'alpha', created: '2026-01-02T03:04:05.000Z' }, { name: 'beta', created: null }],
        });
    });

    test('an empty account is a success with no buckets', async () => {
        const s3Client = mockS3({ ListBucketsCommand: () => ({}) });
        expect(await register('listBuckets', { s3Client }).call({})).toMatchObject({ success: true, count: 0, buckets: [] });
    });

    test('an S3 refusal comes back as a failure naming the S3 error', async () => {
        const s3Client = mockS3({ ListBucketsCommand: () => { throw s3Error('AccessDenied', 403); } });
        const reply = await register('listBuckets', { s3Client }).call({});
        expect(reply.success).toBe(false);
        expect(reply.error).toContain('403 AccessDenied');
    });
});

describe('list_objects', () => {
    const page = {
        Contents: [{ Key: 'docs/a.md', Size: 12, LastModified: new Date('2026-02-03T00:00:00Z'), ETag: '"e1"' }],
        CommonPrefixes: [{ Prefix: 'docs/sub/' }],
        IsTruncated: true,
        NextContinuationToken: 'tok-2',
    };

    test('passes prefix, delimiter, page size and token through and shapes the page', async () => {
        const s3Client = mockS3({ ListObjectsV2Command: () => page });
        const reply = await register('listObjects', { s3Client }).call({ bucket: 'alpha', prefix: 'docs/', delimiter: '/', max_keys: 50, continuation_token: 'tok-1' });

        expect(s3Client.send.mock.calls[0][0].input).toEqual({ Bucket: 'alpha', Prefix: 'docs/', Delimiter: '/', MaxKeys: 50, ContinuationToken: 'tok-1' });
        expect(reply).toEqual({
            success: true,
            bucket: 'alpha',
            objects: [{ key: 'docs/a.md', size: 12, last_modified: '2026-02-03T00:00:00.000Z', etag: '"e1"' }],
            common_prefixes: ['docs/sub/'],
            is_truncated: true,
            next_continuation_token: 'tok-2',
        });
    });

    test('the last page has no continuation token', async () => {
        const s3Client = mockS3({ ListObjectsV2Command: () => ({ IsTruncated: false }) });
        const reply = await register('listObjects', { s3Client }).call({ bucket: 'alpha' });
        expect(reply).toMatchObject({ objects: [], common_prefixes: [], is_truncated: false, next_continuation_token: null });
        expect(s3Client.send.mock.calls[0][0].input.MaxKeys).toBe(100);
    });

    test('page size is bounded 1 to 1000', () => {
        const { schema } = register('listObjects', { s3Client: mockS3() });
        expect(() => schema.parse({ bucket: 'alpha', max_keys: 0 })).toThrow();
        expect(() => schema.parse({ bucket: 'alpha', max_keys: 1001 })).toThrow();
        expect(schema.parse({ bucket: 'alpha', max_keys: 1000 }).max_keys).toBe(1000);
    });

    test('NoSuchBucket is reported', async () => {
        const s3Client = mockS3({ ListObjectsV2Command: () => { throw s3Error('NoSuchBucket', 404, 'The specified bucket does not exist'); } });
        const reply = await register('listObjects', { s3Client }).call({ bucket: 'missing' });
        expect(reply).toEqual({ success: false, error: 'S3 returned 404 NoSuchBucket' });
    });

    test('endpoint text in an S3 error goes to the server log, not to the client', async () => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const s3Client = mockS3({ ListObjectsV2Command: () => { throw s3Error('NoSuchBucket', 404, 'GET https://internal-s3.corp.example:9443/missing failed'); } });
        const reply = await register('listObjects', { s3Client }).call({ bucket: 'missing' });
        expect(JSON.stringify(reply)).not.toContain('internal-s3');
        expect(spy.mock.calls.flat().join(' ')).toContain('internal-s3.corp.example');
        spy.mockRestore();
    });
});

describe('head_object', () => {
    test('returns the object metadata without a body request', async () => {
        const s3Client = mockS3({ HeadObjectCommand: () => ({ ContentLength: 7, ContentType: 'text/plain', LastModified: new Date('2026-03-04T00:00:00Z'), ETag: '"e"', Metadata: { owner: 'me' } }) });
        const reply = await register('headObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt' });
        expect(reply).toEqual({
            success: true, bucket: 'alpha', key: 'a.txt', size: 7, content_type: 'text/plain',
            last_modified: '2026-03-04T00:00:00.000Z', etag: '"e"', metadata: { owner: 'me' },
        });
        expect(s3Client.send).toHaveBeenCalledTimes(1);
    });

    test('a missing object is a failure', async () => {
        const s3Client = mockS3({ HeadObjectCommand: () => { throw s3Error('NotFound', 404, 'UnknownError'); } });
        const reply = await register('headObject', { s3Client }).call({ bucket: 'alpha', key: 'nope' });
        expect(reply).toEqual({ success: false, error: 'S3 returned 404 NotFound' });
    });

    test('an object key over 1024 bytes is refused by the schema', () => {
        const { schema } = register('headObject', { s3Client: mockS3() });
        expect(() => schema.parse({ bucket: 'alpha', key: 'k'.repeat(1025) })).toThrow();
        expect(schema.parse({ bucket: 'alpha', key: 'k'.repeat(1024) }).key).toHaveLength(1024);
    });
});

describe('get_object', () => {
    const head = (over = {}) => ({ ContentLength: 5, ContentType: 'text/markdown', ...over });

    function client({ headReply, bytes, getReply = {} }) {
        return mockS3({
            HeadObjectCommand: () => headReply,
            // Like S3 and the Relayer: a Range on an empty object is refused with 416, and a
            // ranged GET answers with its own type, ETag and a ContentRange carrying the total.
            GetObjectCommand: ({ Range }) => {
                if (Range && bytes.length === 0) throw s3Error('InvalidRange', 416, 'The requested range is not satisfiable');
                const sent = bytes.subarray(0, MIB + 1);
                return {
                    Body: body(bytes),
                    ContentType: headReply.ContentType,
                    ETag: headReply.ETag,
                    ContentLength: sent.length,
                    ContentRange: `bytes 0-${sent.length - 1}/${bytes.length}`,
                    ...getReply,
                };
            },
        });
    }

    test('returns UTF-8 text inline', async () => {
        const s3Client = client({ headReply: head(), bytes: Buffer.from('héllo') });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.md' });
        expect(reply).toMatchObject({ success: true, inline: true, content: 'héllo', content_type: 'text/markdown' });
    });

    test('returns JSON inline', async () => {
        const s3Client = client({ headReply: head({ ContentType: 'application/json; charset=utf-8' }), bytes: Buffer.from('{"a":1}') });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.json' });
        expect(reply).toMatchObject({ inline: true, content: '{"a":1}' });
    });

    test('an octet-stream object with a text extension is read as text', async () => {
        const s3Client = client({ headReply: head({ ContentType: 'application/octet-stream' }), bytes: Buffer.from('# hi') });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'notes.md' });
        expect(reply).toMatchObject({ inline: true, content: '# hi' });
    });

    test('exactly 1 MiB is inline; one byte more is metadata and a presign hint without a download', async () => {
        const atLimit = client({ headReply: head({ ContentLength: MIB }), bytes: Buffer.alloc(MIB, 97) });
        const ok = await register('getObject', { s3Client: atLimit }).call({ bucket: 'alpha', key: 'a.txt' });
        expect(ok.inline).toBe(true);

        const over = client({ headReply: head({ ContentLength: MIB + 1 }), bytes: Buffer.alloc(0) });
        const big = await register('getObject', { s3Client: over }).call({ bucket: 'alpha', key: 'a.txt' });
        expect(big).toMatchObject({ success: true, inline: false, size: MIB + 1 });
        expect(big.hint).toContain('presign_url');
        expect(big).not.toHaveProperty('content');
        expect(over.send.mock.calls.map(([c]) => c.constructor.name)).toEqual(['HeadObjectCommand']);
    });

    test('a body larger than the head said is not returned', async () => {
        const s3Client = client({ headReply: head({ ContentLength: 10 }), bytes: Buffer.alloc(MIB + 5, 97) });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt' });
        // The GET's ContentRange states the real total, so the stale HEAD size is replaced.
        expect(reply).toMatchObject({ inline: false, size: MIB + 5 });
        expect(reply).not.toHaveProperty('content');
    });

    test('the returned content carries the GET response size, type and ETag, not the stale HEAD values', async () => {
        const s3Client = client({
            headReply: head({ ContentLength: 999, ContentType: 'text/plain', ETag: '"old"' }),
            bytes: Buffer.from('hello'),
            getReply: { ContentType: 'text/markdown', ETag: '"new"', ContentLength: 5, ContentRange: 'bytes 0-4/5' },
        });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.md' });
        expect(reply).toMatchObject({ inline: true, content: 'hello', size: 5, content_type: 'text/markdown', etag: '"new"' });
    });

    test('the size comes from the ContentRange total, not the length of the ranged body', async () => {
        const s3Client = client({ headReply: head({ ContentLength: 3 }), bytes: Buffer.from('abc'), getReply: { ContentLength: 3, ContentRange: 'bytes 0-2/42' } });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt' });
        expect(reply.size).toBe(42);
    });

    test('an object whose GET type is binary is not returned inline even though the HEAD said text', async () => {
        const s3Client = client({ headReply: head(), bytes: Buffer.from('hello'), getReply: { ContentType: 'image/png' } });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.bin' });
        expect(reply).toMatchObject({ success: true, inline: false, content_type: 'image/png' });
        expect(reply).not.toHaveProperty('content');
        expect(reply.hint).toContain('presign_url');
    });

    test('a 416 clears the type, ETag and time that the GET cannot establish', async () => {
        const s3Client = client({ headReply: head({ ContentLength: undefined, ETag: '"old"', LastModified: new Date(0) }), bytes: Buffer.alloc(0) });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'empty.txt' });
        expect(reply).toMatchObject({ inline: true, content: '', size: 0, content_type: null, etag: null, last_modified: null });
    });

    test('an empty object is returned as empty text without a ranged GET', async () => {
        const s3Client = client({ headReply: head({ ContentLength: 0 }), bytes: Buffer.alloc(0) });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'empty.txt' });
        expect(reply).toMatchObject({ success: true, inline: true, content: '', size: 0 });
    });

    test('an empty object whose HEAD gives no size is still returned as empty text', async () => {
        const s3Client = client({ headReply: head({ ContentLength: undefined }), bytes: Buffer.alloc(0) });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'empty.txt' });
        expect(reply).toMatchObject({ success: true, inline: true, content: '' });
    });

    test('the GET is bounded by a Range of the first 1 MiB plus one byte', async () => {
        const s3Client = client({ headReply: head(), bytes: Buffer.from('hello') });
        await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt' });
        const get = s3Client.send.mock.calls.map(([c]) => c).find((c) => c.constructor.name === 'GetObjectCommand');
        expect(get.input.Range).toBe(`bytes=0-${MIB}`);
    });

    test('a missing ContentLength with a huge body is not buffered past the limit', async () => {
        let produced = 0;
        const stream = Readable.from((function* chunks() {
            for (let i = 0; i < 64; i += 1) { produced += 256 * 1024; yield Buffer.alloc(256 * 1024, 97); }
        })());
        const s3Client = mockS3({
            HeadObjectCommand: () => ({ ContentType: 'text/plain' }),
            GetObjectCommand: () => ({ Body: stream }),
        });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt' });
        expect(reply).toMatchObject({ success: true, inline: false });
        expect(reply).not.toHaveProperty('content');
        expect(produced).toBeLessThan(16 * MIB / 4);
    });

    test('a binary type returns metadata and a hint, and never downloads', async () => {
        const s3Client = client({ headReply: head({ ContentType: 'image/png' }), bytes: Buffer.from([0x89, 0x50]) });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'logo.png' });
        expect(reply).toMatchObject({ success: true, inline: false, content_type: 'image/png' });
        expect(reply.hint).toContain('presign_url');
        expect(s3Client.send).toHaveBeenCalledTimes(1);
    });

    test('text-typed bytes that are not UTF-8 return metadata and a hint', async () => {
        const s3Client = client({ headReply: head(), bytes: Buffer.from([0xff, 0xfe, 0xfd]) });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt' });
        expect(reply).toMatchObject({ inline: false });
        expect(reply.hint).toContain('not valid UTF-8');
    });

    test('a missing object is a failure', async () => {
        const s3Client = mockS3({ HeadObjectCommand: () => { throw s3Error('NotFound', 404, 'UnknownError'); } });
        const reply = await register('getObject', { s3Client }).call({ bucket: 'alpha', key: 'nope.txt' });
        expect(reply.success).toBe(false);
    });
});

describe('presign_url', () => {
    test('signs a GET link with the default hour and the requested key', async () => {
        const presign = jest.fn(async () => 'https://s3.example.com/alpha/a.txt?X-Amz-Signature=abc');
        const s3Client = mockS3();
        const reply = await register('presignUrl', { s3Client, presign }).call({ bucket: 'alpha', key: 'a.txt' });

        expect(reply).toMatchObject({ success: true, method: 'GET', expires_in: 3600, url: 'https://s3.example.com/alpha/a.txt?X-Amz-Signature=abc' });
        const [client, command, signing] = presign.mock.calls[0];
        expect(client).toBe(s3Client);
        expect(command.constructor.name).toBe('GetObjectCommand');
        expect(command.input).toEqual({ Bucket: 'alpha', Key: 'a.txt' });
        expect(signing).toEqual({ expiresIn: 3600 });
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('PUT signs an upload link', async () => {
        const presign = jest.fn(async () => 'https://s3.example.com/u');
        await register('presignUrl', { s3Client: mockS3(), presign }).call({ bucket: 'alpha', key: 'a.bin', method: 'PUT', expires_in: 600 });
        expect(presign.mock.calls[0][1].constructor.name).toBe('PutObjectCommand');
        expect(presign.mock.calls[0][2]).toEqual({ expiresIn: 600 });
    });

    test('expiry is bounded: 60 seconds to 7 days', () => {
        const { schema } = register('presignUrl', { s3Client: mockS3() });
        expect(() => schema.parse({ bucket: 'alpha', key: 'k', expires_in: 59 })).toThrow();
        expect(() => schema.parse({ bucket: 'alpha', key: 'k', expires_in: 604801 })).toThrow();
        expect(schema.parse({ bucket: 'alpha', key: 'k', expires_in: 60 }).expires_in).toBe(60);
        expect(schema.parse({ bucket: 'alpha', key: 'k', expires_in: 604800 }).expires_in).toBe(604800);
    });

    test('the handler enforces the bounds when called without the schema', async () => {
        const presign = jest.fn();
        let handler;
        require('../tools/presignUrl')({ registerTool: (n, c, h) => { handler = h; } }, { s3Client: mockS3(), presign });
        const reply = JSON.parse((await handler({ bucket: 'alpha', key: 'k', method: 'GET', expires_in: 9999999 })).content[0].text);
        expect(reply.success).toBe(false);
        expect(presign).not.toHaveBeenCalled();
    });

    test('the description says a PUT link grants write access and a localhost link is local only', () => {
        const { config } = register('presignUrl', { s3Client: mockS3() });
        expect(config.annotations.readOnlyHint).toBe(false);
        expect(config.description).toMatch(/PUT link lets anyone who holds it write that object/);
        expect(config.description).toMatch(/localhost.*works only on that machine/);
    });

    test('only GET and PUT are accepted', () => {
        const { schema } = register('presignUrl', { s3Client: mockS3() });
        expect(() => schema.parse({ bucket: 'alpha', key: 'k', method: 'DELETE' })).toThrow();
    });

    test('the default presigner produces a real signed URL for the configured endpoint', async () => {
        const { S3Client } = require('@aws-sdk/client-s3');
        const s3Client = new S3Client({
            endpoint: 'https://s3.example.com', region: 'us-east-1', forcePathStyle: true,
            credentials: { accessKeyId: 'AKTEST', secretAccessKey: 'SKTEST' },
        });
        const reply = await register('presignUrl', { s3Client }).call({ bucket: 'alpha', key: 'a b.txt', expires_in: 120 });
        const url = new URL(reply.url);
        expect(url.origin).toBe('https://s3.example.com');
        expect(url.pathname).toBe('/alpha/a%20b.txt');
        expect(url.searchParams.get('X-Amz-Expires')).toBe('120');
        expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
        expect(reply.url).not.toContain('SKTEST');
    });
});

describe('create_bucket', () => {
    test('creates a bucket', async () => {
        const s3Client = mockS3({ CreateBucketCommand: () => ({}) });
        const reply = await register('createBucket', { s3Client }).call({ bucket: 'my-bucket.1' });
        expect(reply).toEqual({ success: true, bucket: 'my-bucket.1' });
        expect(s3Client.send.mock.calls[0][0].input).toEqual({ Bucket: 'my-bucket.1' });
    });

    test.each(['Upper-Case', 'under_score', '-leading', 'trailing-'])('refuses the invalid name %s before any request', async (name) => {
        const s3Client = mockS3();
        const reply = await register('createBucket', { s3Client }).call({ bucket: name });
        expect(reply.success).toBe(false);
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('names shorter than 3 or longer than 63 characters are refused by the schema', () => {
        const { schema } = register('createBucket', { s3Client: mockS3() });
        expect(() => schema.parse({ bucket: 'ab' })).toThrow();
        expect(() => schema.parse({ bucket: 'a'.repeat(64) })).toThrow();
        expect(schema.parse({ bucket: 'a'.repeat(63) }).bucket).toHaveLength(63);
    });

    test('a taken name is reported', async () => {
        const s3Client = mockS3({ CreateBucketCommand: () => { throw s3Error('BucketAlreadyExists', 409, 'taken'); } });
        const reply = await register('createBucket', { s3Client }).call({ bucket: 'taken-name' });
        expect(reply.error).toContain('409 BucketAlreadyExists');
    });
});

describe('put_object', () => {
    let home;
    beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xns-put-'))); });
    afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

    // A file upload hands over a read stream that opens its file lazily. Close it before the
    // test removes the folder, or the open fails with an unhandled ENOENT.
    const putClient = () => mockS3({
        PutObjectCommand: async ({ Body }) => {
            if (Body && typeof Body.destroy === 'function') {
                await new Promise((resolve) => { Body.once('close', resolve); Body.destroy(); });
            }
            return { ETag: '"etag"' };
        },
    });

    test('uploads inline content with its byte length and type', async () => {
        const s3Client = putClient();
        const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'n.md', content: 'héllo', content_type: 'text/markdown' });
        expect(reply).toEqual({ success: true, bucket: 'alpha', key: 'n.md', size: 6, etag: '"etag"' });
        const input = s3Client.send.mock.calls[0][0].input;
        expect(input).toMatchObject({ Bucket: 'alpha', Key: 'n.md', ContentLength: 6, ContentType: 'text/markdown' });
        expect(Buffer.from(input.Body).toString('utf8')).toBe('héllo');
    });

    test('uploads a local file by absolute path as a stream', async () => {
        const file = path.join(home, 'data.csv');
        fs.writeFileSync(file, 'a,b\n1,2\n');
        const s3Client = putClient();
        const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'data.csv', file_path: file });
        expect(reply).toMatchObject({ success: true, size: 8 });
        const input = s3Client.send.mock.calls[0][0].input;
        expect(input.Body).toBeInstanceOf(Readable);
        expect(input.ContentLength).toBe(8);
        input.Body.destroy();
    });

    describe('the read stream', () => {
        const writeFile = () => {
            const file = path.join(home, 'data.txt');
            fs.writeFileSync(file, 'abc');
            return file;
        };

        test('is destroyed when the upload succeeds', async () => {
            let stream;
            const s3Client = mockS3({ PutObjectCommand: ({ Body }) => { stream = Body; return { ETag: '"e"' }; } });
            await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: writeFile() });
            expect(stream.destroyed).toBe(true);
        });

        test('is destroyed when the upload fails', async () => {
            let stream;
            const s3Client = mockS3({ PutObjectCommand: ({ Body }) => { stream = Body; throw s3Error('AccessDenied', 403, 'denied'); } });
            const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: writeFile() });
            expect(reply.success).toBe(false);
            expect(stream.destroyed).toBe(true);
        });

        test('has an error listener before the request is sent', async () => {
            let listeners = 0;
            const s3Client = mockS3({ PutObjectCommand: ({ Body }) => { listeners = Body.listenerCount('error'); return { ETag: '"e"' }; } });
            await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: writeFile() });
            expect(listeners).toBeGreaterThan(0);
        });

        test('a read error becomes a tool error and nothing is reported as uploaded', async () => {
            const s3Client = mockS3({ PutObjectCommand: ({ Body }) => {
                Body.emit('error', Object.assign(new Error('EIO: read failed'), { code: 'EIO' }));
                return { ETag: '"e"' };
            } });
            const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: writeFile() });
            expect(reply).toEqual({ success: false, error: 'put_object could not read the file (EIO), so nothing was uploaded.' });
        });
    });

    describe('a file swapped after it was validated', () => {
        afterEach(() => { jest.restoreAllMocks(); });

        // Run `swap` after the path checks and just before the file is opened.
        function swapBeforeOpen(swap) {
            const realOpen = fs.openSync;
            jest.spyOn(fs, 'openSync').mockImplementation((...args) => { swap(); return realOpen(...args); });
        }

        test('a different file at the same path is not uploaded', async () => {
            const file = path.join(home, 'data.txt');
            fs.writeFileSync(file, 'public');
            fs.writeFileSync(path.join(home, 'other.txt'), 'secret');
            swapBeforeOpen(() => fs.renameSync(path.join(home, 'other.txt'), file));
            const s3Client = putClient();
            const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
            expect(reply).toMatchObject({ success: false });
            expect(reply.error).toContain('changed while it was being opened');
            expect(s3Client.send).not.toHaveBeenCalled();
        });

        // FIFOs and O_NONBLOCK do not exist on Windows; the source falls back to `|| 0` there.
        const fifoTest = process.platform === 'win32' || !fs.constants.O_NONBLOCK ? test.skip : test;

        fifoTest('the file is opened non-blocking, and a FIFO swapped in is refused without hanging', async () => {
            const file = path.join(home, 'data.txt');
            fs.writeFileSync(file, 'public');
            const flags = [];
            const realOpen = fs.openSync;
            jest.spyOn(fs, 'openSync').mockImplementation((p, f, ...rest) => {
                fs.unlinkSync(file);
                require('child_process').execFileSync('mkfifo', [file]);
                flags.push(f);
                return realOpen(p, f, ...rest);
            });
            const s3Client = putClient();
            const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
            expect(flags[0] & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK);
            expect(reply.success).toBe(false);
            expect(s3Client.send).not.toHaveBeenCalled();
        }, 5000);

        test('a link put in the path is not followed', async () => {
            const file = path.join(home, 'data.txt');
            const target = path.join(home, '.ssh-key');
            fs.writeFileSync(file, 'public');
            fs.writeFileSync(target, 'secret');
            swapBeforeOpen(() => { fs.unlinkSync(file); fs.symlinkSync(target, file); });
            const s3Client = putClient();
            const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
            expect(reply.success).toBe(false);
            expect(s3Client.send).not.toHaveBeenCalled();
        });

        test('the content length is the size of the opened descriptor', async () => {
            const file = path.join(home, 'grow.txt');
            fs.writeFileSync(file, 'abc');
            swapBeforeOpen(() => fs.appendFileSync(file, 'defgh'));
            const s3Client = putClient();
            const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
            expect(reply).toMatchObject({ success: true, size: 8 });
            expect(s3Client.send.mock.calls[0][0].input.ContentLength).toBe(8);
        });

        test('the stream reads from the checked descriptor, not from the path', async () => {
            const file = path.join(home, 'data.txt');
            fs.writeFileSync(file, 'abc');
            const s3Client = mockS3({ PutObjectCommand: async ({ Body }) => {
                fs.unlinkSync(file);
                const chunks = [];
                for await (const chunk of Body) chunks.push(chunk);
                return { ETag: Buffer.concat(chunks).toString() };
            } });
            const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
            expect(reply).toMatchObject({ success: true, etag: 'abc' });
        });
    });

    test('exactly one of content and file_path is required', async () => {
        const s3Client = putClient();
        const tool = register('putObject', { s3Client, homeDir: home });
        expect((await tool.call({ bucket: 'alpha', key: 'k' })).success).toBe(false);
        expect((await tool.call({ bucket: 'alpha', key: 'k', content: 'x', file_path: '/tmp/x' })).success).toBe(false);
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('inline content over 1 MiB is refused and points at file_path and presign_url; exactly 1 MiB is accepted', async () => {
        const s3Client = putClient();
        const tool = register('putObject', { s3Client, homeDir: home });
        const big = await tool.call({ bucket: 'alpha', key: 'k', content: 'a'.repeat(MIB + 1) });
        expect(big.success).toBe(false);
        expect(big.error).toContain('presign_url');
        expect(s3Client.send).not.toHaveBeenCalled();
        expect((await tool.call({ bucket: 'alpha', key: 'k', content: 'a'.repeat(MIB) })).success).toBe(true);
    });

    test('a relative file_path is refused', async () => {
        const s3Client = putClient();
        const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: 'data.csv' });
        expect(reply).toEqual({ success: false, error: 'file_path must be an absolute path.' });
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('a missing file and a directory are refused', async () => {
        const s3Client = putClient();
        const tool = register('putObject', { s3Client, homeDir: home });
        expect((await tool.call({ bucket: 'alpha', key: 'k', file_path: path.join(home, 'nope') })).error).toContain('does not exist');
        expect((await tool.call({ bucket: 'alpha', key: 'k', file_path: home })).error).toContain('regular file');
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test.each(['.xns/credentials', '.ssh/id_ed25519', '.aws/credentials', '.config/gcloud/creds.json'])('refuses ~/%s', async (rel) => {
        const file = path.join(home, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'secret');
        const s3Client = putClient();
        const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
        expect(reply.success).toBe(false);
        expect(reply.error).toContain('never uploaded');
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('refuses a symlink that points into a key folder', async () => {
        const target = path.join(home, '.ssh', 'id_rsa');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, 'secret');
        const link = path.join(home, 'innocent.txt');
        fs.symlinkSync(target, link);
        const s3Client = putClient();
        const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: link });
        expect(reply.success).toBe(false);
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('refuses a file in a key folder that is itself a symlink', async () => {
        const elsewhere = path.join(home, 'elsewhere');
        fs.mkdirSync(elsewhere);
        fs.writeFileSync(path.join(elsewhere, 'id_rsa'), 'secret');
        fs.symlinkSync(elsewhere, path.join(home, '.ssh'));
        const s3Client = putClient();
        const viaLink = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: path.join(home, '.ssh', 'id_rsa') });
        const direct = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: path.join(elsewhere, 'id_rsa') });
        expect(viaLink.success).toBe(false);
        expect(direct.success).toBe(false);
        expect(direct.error).toContain('never uploaded');
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('refuses a file in a folder named ..x inside a key folder', async () => {
        const file = path.join(home, '.aws', '..x', 'c');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'secret');
        const s3Client = putClient();
        const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
        expect(reply.success).toBe(false);
        expect(reply.error).toContain('never uploaded');
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test.each(['.claude/settings.json', '.netrc', '.git-credentials', '.config/gh/hosts.yml', '.npmrc'])('refuses ~/%s', async (rel) => {
        const file = path.join(home, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'secret');
        const s3Client = putClient();
        const reply = await register('putObject', { s3Client, homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
        expect(reply.success).toBe(false);
        expect(reply.error).toContain('never uploaded');
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('a folder whose name only starts like a key folder is allowed', async () => {
        const file = path.join(home, '.sshfoo', 'notes.txt');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'ok');
        const reply = await register('putObject', { s3Client: putClient(), homeDir: home }).call({ bucket: 'alpha', key: 'k', file_path: file });
        expect(reply.success).toBe(true);
    });
});

describe('delete_object', () => {
    test('does nothing without confirm', async () => {
        const s3Client = mockS3({ DeleteObjectCommand: () => ({}) });
        const reply = await register('deleteObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt' });
        expect(reply.success).toBe(false);
        expect(reply.error).toContain('confirm');
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('does nothing with confirm false', async () => {
        const s3Client = mockS3({ DeleteObjectCommand: () => ({}) });
        const reply = await register('deleteObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt', confirm: false });
        expect(reply.success).toBe(false);
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test.each(['true', 'yes', 1])('a handler called directly with confirm %p does nothing', async (value) => {
        const s3Client = mockS3({ DeleteObjectCommand: () => ({}) });
        let handler;
        require('../tools/deleteObject')({ registerTool: (n, c, h) => { handler = h; } }, { s3Client });
        const reply = JSON.parse((await handler({ bucket: 'alpha', key: 'a.txt', confirm: value })).content[0].text);
        expect(reply.success).toBe(false);
        expect(s3Client.send).not.toHaveBeenCalled();
    });

    test('deletes with confirm true', async () => {
        const s3Client = mockS3({ DeleteObjectCommand: () => ({}) });
        const reply = await register('deleteObject', { s3Client }).call({ bucket: 'alpha', key: 'a.txt', confirm: true });
        expect(reply).toEqual({ success: true, bucket: 'alpha', key: 'a.txt', deleted: true });
        expect(s3Client.send.mock.calls[0][0].input).toEqual({ Bucket: 'alpha', Key: 'a.txt' });
    });
});

describe('every S3 tool: an unexpected error', () => {
    const CASES = [
        ['listBuckets', {}],
        ['listObjects', { bucket: 'alpha' }],
        ['headObject', { bucket: 'alpha', key: 'k' }],
        ['getObject', { bucket: 'alpha', key: 'k' }],
        ['presignUrl', { bucket: 'alpha', key: 'k' }],
        ['createBucket', { bucket: 'alpha' }],
        ['putObject', { bucket: 'alpha', key: 'k', content: 'x' }],
        ['deleteObject', { bucket: 'alpha', key: 'k', confirm: true }],
    ];

    test('the table covers every S3 tool module', () => {
        // Every tool module that builds on the S3 session, found by its require.
        const toolsDir = path.join(__dirname, '..', 'tools');
        const modules = fs.readdirSync(toolsDir)
            .filter((f) => f.endsWith('.js') && /require\('\.\.\/lib\/s3Session'\)/.test(fs.readFileSync(path.join(toolsDir, f), 'utf8')));
        expect(CASES.map(([m]) => `${m}.js`).sort()).toEqual(modules.sort());
    });

    test.each(CASES)('%s logs it on the server and does not echo it to the model', async (moduleName, input) => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const boom = () => { throw new Error('connect ECONNREFUSED key=SECRETVALUE'); };
        const s3Client = { send: jest.fn(async () => boom()) };
        const reply = await register(moduleName, { s3Client, presign: async () => boom() }).call(input);
        expect(reply.success).toBe(false);
        expect(JSON.stringify(reply)).not.toContain('SECRETVALUE');
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
    });
});
