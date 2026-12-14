'use strict';

const { z } = require('zod');
const { GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');
const { bucketSchema, keySchema } = require('../lib/s3Schemas');

const MIN_EXPIRY_SECONDS = 60;
const DEFAULT_EXPIRY_SECONDS = 3600;
// SigV4 presigned URLs cannot outlive seven days.
const MAX_EXPIRY_SECONDS = 7 * 24 * 60 * 60;

/**
 * Tool: presign_url
 *
 * A time-limited link for downloading (GET) or uploading (PUT) one object. The link is
 * signed on this machine; nothing is sent to the endpoint to make it.
 */
module.exports = function registerPresignUrl(server, options = {}) {
    const session = createS3Session(options);
    const presign = options.presign || getSignedUrl;

    server.registerTool(
        'presign_url',
        {
            title: 'Create presigned URL',
            description: 'Create a time-limited link to download (GET) or upload (PUT) one object, for files too large or not text for get_object and put_object. Anyone holding the link can use it until it expires, so share it only with whoever should have access. A PUT link lets anyone who holds it write that object, replacing what is there. A link to a localhost, private-network or .local endpoint works only on that machine or network. Expiry is 60 seconds to 7 days, default 1 hour.',
            inputSchema: {
                bucket: bucketSchema,
                key: keySchema,
                method: z.enum(['GET', 'PUT']).optional().default('GET').describe('GET to download, PUT to upload'),
                expires_in: z.number().int().min(MIN_EXPIRY_SECONDS).max(MAX_EXPIRY_SECONDS).optional().default(DEFAULT_EXPIRY_SECONDS).describe(`Seconds the link stays valid, ${MIN_EXPIRY_SECONDS}-${MAX_EXPIRY_SECONDS} (default ${DEFAULT_EXPIRY_SECONDS})`),
            },
            annotations: {
                // Not read-only: a PUT link grants write access, and the hint is per tool, not per call.
                readOnlyHint: false,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async ({ bucket, key, method = 'GET', expires_in = DEFAULT_EXPIRY_SECONDS }) => {
            try {
                if (!Number.isInteger(expires_in) || expires_in < MIN_EXPIRY_SECONDS || expires_in > MAX_EXPIRY_SECONDS) {
                    return jsonResult({ success: false, error: `expires_in must be a whole number of seconds from ${MIN_EXPIRY_SECONDS} to ${MAX_EXPIRY_SECONDS}.` });
                }
                if (method !== 'GET' && method !== 'PUT') {
                    return jsonResult({ success: false, error: 'method must be GET or PUT.' });
                }
                const { client } = session.resolve();
                const Command = method === 'PUT' ? PutObjectCommand : GetObjectCommand;
                const url = await presign(client, new Command({ Bucket: bucket, Key: key }), { expiresIn: expires_in });
                return jsonResult({
                    success: true,
                    method,
                    bucket,
                    key,
                    expires_in,
                    expires_at: new Date(Date.now() + expires_in * 1000).toISOString(),
                    url,
                });
            } catch (err) {
                return failureResult('presign_url', err);
            }
        }
    );
};

module.exports.MIN_EXPIRY_SECONDS = MIN_EXPIRY_SECONDS;
module.exports.MAX_EXPIRY_SECONDS = MAX_EXPIRY_SECONDS;
