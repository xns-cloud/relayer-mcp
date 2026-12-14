'use strict';

const { z } = require('zod');
const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');
const { bucketSchema, keySchema } = require('../lib/s3Schemas');

/**
 * Tool: delete_object
 *
 * Refuses unless confirm is exactly true, so a call made without the user's say-so does
 * nothing but explain what to ask.
 */
module.exports = function registerDeleteObject(server, options = {}) {
    const session = createS3Session(options);

    server.registerTool(
        'delete_object',
        {
            title: 'Delete object',
            description: 'Permanently delete one object. Ask the user first, naming the bucket and key, and pass confirm: true only after they agree. Without confirm: true nothing is deleted.',
            inputSchema: {
                bucket: bucketSchema,
                key: keySchema,
                confirm: z.boolean().optional().default(false).describe('Must be true. Set it only after the user has agreed to delete this exact object'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                openWorldHint: true,
            },
        },
        async ({ bucket, key, confirm }) => {
            if (confirm !== true) {
                return jsonResult({
                    success: false,
                    error: `Not deleted: confirm was not true. Ask the user whether to delete ${key} from ${bucket}, and call delete_object again with confirm: true only if they agree.`,
                });
            }
            try {
                const { client } = session.resolve();
                await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
                return jsonResult({ success: true, bucket, key, deleted: true });
            } catch (err) {
                return failureResult('delete_object', err);
            }
        }
    );
};
