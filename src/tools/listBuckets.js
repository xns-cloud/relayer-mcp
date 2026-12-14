'use strict';

const { ListBucketsCommand } = require('@aws-sdk/client-s3');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');

/**
 * Tool: list_buckets
 *
 * Lists the buckets in the account whose keys are saved in the XNS profile.
 */
module.exports = function registerListBuckets(server, options = {}) {
    const session = createS3Session(options);

    server.registerTool(
        'list_buckets',
        {
            title: 'List buckets',
            description: 'List the S3 buckets in the user\'s XNS storage, with the date each was created. Uses the keys saved in ~/.xns/credentials; if there are none, call setup_cli_credentials first.',
            inputSchema: {},
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async () => {
            try {
                const { client } = session.resolve();
                const resp = await client.send(new ListBucketsCommand({}));
                const buckets = (resp.Buckets || []).map((b) => ({
                    name: b.Name,
                    created: b.CreationDate ? new Date(b.CreationDate).toISOString() : null,
                }));
                return jsonResult({ success: true, count: buckets.length, buckets });
            } catch (err) {
                return failureResult('list_buckets', err);
            }
        }
    );
};
