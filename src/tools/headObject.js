'use strict';

const { HeadObjectCommand } = require('@aws-sdk/client-s3');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');
const { bucketSchema, keySchema } = require('../lib/s3Schemas');

/**
 * Tool: head_object
 *
 * Size, type and dates of one object, without downloading it.
 */
module.exports = function registerHeadObject(server, options = {}) {
    const session = createS3Session(options);

    server.registerTool(
        'head_object',
        {
            title: 'Get object metadata',
            description: 'Get the size, content type, last-modified date and ETag of one object without downloading it. Use it to decide whether get_object can show the content inline.',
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
                const resp = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
                return jsonResult({
                    success: true,
                    bucket,
                    key,
                    size: resp.ContentLength,
                    content_type: resp.ContentType || null,
                    last_modified: resp.LastModified ? new Date(resp.LastModified).toISOString() : null,
                    etag: resp.ETag || null,
                    metadata: resp.Metadata || {},
                });
            } catch (err) {
                return failureResult('head_object', err);
            }
        }
    );
};
