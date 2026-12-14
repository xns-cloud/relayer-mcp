'use strict';

const { z } = require('zod');
const { ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');
const { bucketSchema } = require('../lib/s3Schemas');

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;

/**
 * Tool: list_objects
 *
 * One page of ListObjectsV2. With a delimiter ("/") the reply also carries the
 * common prefixes, which is how a folder view is built. When is_truncated is true, call
 * again with next_continuation_token.
 */
module.exports = function registerListObjects(server, options = {}) {
    const session = createS3Session(options);

    server.registerTool(
        'list_objects',
        {
            title: 'List objects',
            description: 'List the objects in a bucket, one page at a time. Pass prefix to list only keys that start with it, and delimiter "/" to see folders as common_prefixes. When is_truncated is true, call again with the returned next_continuation_token to get the next page.',
            inputSchema: {
                bucket: bucketSchema,
                prefix: z.string().optional().describe('Only keys that start with this prefix'),
                delimiter: z.string().min(1).max(8).optional().describe('Group keys at this character; "/" gives a folder view'),
                max_keys: z.number().int().min(1).max(MAX_PAGE_SIZE).optional().default(DEFAULT_PAGE_SIZE).describe(`Page size, 1-${MAX_PAGE_SIZE} (default ${DEFAULT_PAGE_SIZE})`),
                continuation_token: z.string().min(1).optional().describe('next_continuation_token from the previous page'),
            },
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async ({ bucket, prefix, delimiter, max_keys = DEFAULT_PAGE_SIZE, continuation_token }) => {
            try {
                const { client } = session.resolve();
                const resp = await client.send(new ListObjectsV2Command({
                    Bucket: bucket,
                    Prefix: prefix,
                    Delimiter: delimiter,
                    MaxKeys: max_keys,
                    ContinuationToken: continuation_token,
                }));
                const objects = (resp.Contents || []).map((o) => ({
                    key: o.Key,
                    size: o.Size,
                    last_modified: o.LastModified ? new Date(o.LastModified).toISOString() : null,
                    etag: o.ETag,
                }));
                const commonPrefixes = (resp.CommonPrefixes || []).map((p) => p.Prefix);
                return jsonResult({
                    success: true,
                    bucket,
                    objects,
                    common_prefixes: commonPrefixes,
                    is_truncated: resp.IsTruncated === true,
                    next_continuation_token: resp.NextContinuationToken || null,
                });
            } catch (err) {
                return failureResult('list_objects', err);
            }
        }
    );
};
