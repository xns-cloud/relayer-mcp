'use strict';

const path = require('path');
const { GetObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');
const { bucketSchema, keySchema } = require('../lib/s3Schemas');

// Inline content stays well under Claude's tool-output ceiling.
const MAX_INLINE_BYTES = 1024 * 1024;

const TEXT_TYPE = /^(text\/|application\/(json|xml|yaml|x-yaml|toml|x-ndjson|ndjson|csv)\b|application\/[\w.+-]+\+(json|xml|yaml)\b)/i;
const GENERIC_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);
const TEXT_EXTENSIONS = new Set([
    '.txt', '.md', '.markdown', '.json', '.jsonl', '.ndjson', '.csv', '.tsv', '.yaml', '.yml',
    '.toml', '.xml', '.html', '.htm', '.log', '.ini', '.cfg', '.conf', '.env', '.sql', '.rst',
]);

function looksLikeText(contentType, key) {
    const type = (contentType || '').split(';')[0].trim().toLowerCase();
    if (TEXT_TYPE.test(type)) return true;
    // Uploads from tools that set no type arrive as octet-stream: fall back to the extension.
    return GENERIC_TYPES.has(type) && TEXT_EXTENSIONS.has(path.extname(key).toLowerCase());
}

/** Decode strictly: a byte sequence that is not UTF-8 means the object is not text. */
function decodeUtf8(bytes) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

/** The object's full size as the GET response states it: the ContentRange total, else the body length. */
function sizeFromGet(resp) {
    const match = typeof resp.ContentRange === 'string' ? /\/(\d+)\s*$/.exec(resp.ContentRange) : null;
    if (match) return Number(match[1]);
    if (!resp.ContentRange && Number.isInteger(resp.ContentLength)) return resp.ContentLength;
    return null;
}

/** Read at most `limit` bytes of a response body; a stream is destroyed once it passes the limit. */
async function readCapped(bodyStream, limit) {
    if (typeof bodyStream[Symbol.asyncIterator] !== 'function') {
        return (await bodyStream.transformToByteArray()).subarray(0, limit);
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of bodyStream) {
        chunks.push(chunk);
        total += chunk.length;
        if (total >= limit) {
            if (typeof bodyStream.destroy === 'function') bodyStream.destroy();
            break;
        }
    }
    return Buffer.concat(chunks).subarray(0, limit);
}

/**
 * Tool: get_object
 *
 * Returns text, JSON and Markdown objects up to 1 MiB inline. Anything larger or binary
 * returns its metadata and a hint to use presign_url, so a large download never lands in
 * the conversation.
 */
module.exports = function registerGetObject(server, options = {}) {
    const session = createS3Session(options);

    server.registerTool(
        'get_object',
        {
            title: 'Read object',
            description: 'Read an object\'s content inline when it is UTF-8 text, JSON or Markdown of at most 1 MiB. A larger or binary object comes back as metadata only, with a hint to call presign_url for a download link.',
            inputSchema: {
                bucket: bucketSchema,
                key: keySchema,
            },
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async ({ bucket, key }) => {
            try {
                const { client } = session.resolve();
                const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
                const meta = {
                    bucket,
                    key,
                    size: head.ContentLength,
                    content_type: head.ContentType || null,
                    last_modified: head.LastModified ? new Date(head.LastModified).toISOString() : null,
                    etag: head.ETag || null,
                };

                // A Range on an empty object is refused (416), so there is nothing to fetch.
                if (head.ContentLength === 0) {
                    return jsonResult({ success: true, inline: true, ...meta, content: '' });
                }
                if (head.ContentLength > MAX_INLINE_BYTES) {
                    return jsonResult({ success: true, inline: false, ...meta, hint: `The object is larger than ${MAX_INLINE_BYTES} bytes, so its content is not shown. Call presign_url with method GET for a download link.` });
                }
                if (!looksLikeText(head.ContentType, key)) {
                    return jsonResult({ success: true, inline: false, ...meta, hint: 'The object is not text, JSON or Markdown, so its content is not shown. Call presign_url with method GET for a download link.' });
                }

                // Ask for one byte more than the limit: a larger object is then seen as larger
                // without being buffered, even if the size above was missing or has changed.
                let resp;
                try {
                    resp = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=0-${MAX_INLINE_BYTES}` }));
                } catch (err) {
                    // No size from HEAD and a range S3 cannot satisfy: the object is empty.
                    // The GET cannot establish a type, ETag or time, so those are cleared
                    // rather than reported from the earlier HEAD.
                    if (err?.$metadata?.httpStatusCode === 416 || err?.name === 'InvalidRange') {
                        return jsonResult({ success: true, inline: true, ...meta, size: 0, content_type: null, last_modified: null, etag: null, content: '' });
                    }
                    throw err;
                }
                // Describe the content actually returned, not the HEAD that came before it.
                const got = {
                    ...meta,
                    size: sizeFromGet(resp),
                    content_type: resp.ContentType || null,
                    last_modified: resp.LastModified ? new Date(resp.LastModified).toISOString() : null,
                    etag: resp.ETag || null,
                };
                // The object may have changed since the HEAD: judge the type the GET returned.
                if (!looksLikeText(resp.ContentType, key)) {
                    if (typeof resp.Body?.destroy === 'function') resp.Body.destroy();
                    return jsonResult({ success: true, inline: false, ...got, hint: 'The object is not text, JSON or Markdown, so its content is not shown. Call presign_url with method GET for a download link.' });
                }
                const bytes = await readCapped(resp.Body, MAX_INLINE_BYTES + 1);
                if (bytes.length > MAX_INLINE_BYTES) {
                    // The size above was missing or stale: report only what is known.
                    const total = got.size;
                    return jsonResult({ success: true, inline: false, ...got, size: total, size_at_least: total === null ? MAX_INLINE_BYTES + 1 : undefined, hint: `The object is larger than ${MAX_INLINE_BYTES} bytes, so its content is not shown. Call presign_url with method GET for a download link.` });
                }
                const content = decodeUtf8(bytes);
                if (content === null) {
                    return jsonResult({ success: true, inline: false, ...got, hint: 'The object is not valid UTF-8 text, so its content is not shown. Call presign_url with method GET for a download link.' });
                }
                return jsonResult({ success: true, inline: true, ...got, content });
            } catch (err) {
                return failureResult('get_object', err);
            }
        }
    );
};

module.exports.MAX_INLINE_BYTES = MAX_INLINE_BYTES;
