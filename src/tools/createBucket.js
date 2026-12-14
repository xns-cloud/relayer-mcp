'use strict';

const { CreateBucketCommand } = require('@aws-sdk/client-s3');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');
const { bucketSchema, NEW_BUCKET_PATTERN } = require('../lib/s3Schemas');

/**
 * Tool: create_bucket
 */
module.exports = function registerCreateBucket(server, options = {}) {
    const session = createS3Session(options);

    server.registerTool(
        'create_bucket',
        {
            title: 'Create bucket',
            description: 'Create a new S3 bucket. Names are 3-63 characters: lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit. A name that is already taken fails.',
            inputSchema: {
                bucket: bucketSchema,
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async ({ bucket }) => {
            try {
                if (!NEW_BUCKET_PATTERN.test(bucket)) {
                    return jsonResult({ success: false, error: 'Bucket names use lowercase letters, digits, dots and hyphens only, and start and end with a letter or digit.' });
                }
                const { client } = session.resolve();
                await client.send(new CreateBucketCommand({ Bucket: bucket }));
                return jsonResult({ success: true, bucket });
            } catch (err) {
                return failureResult('create_bucket', err);
            }
        }
    );
};
