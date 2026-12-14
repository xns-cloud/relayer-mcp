'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { z } = require('zod');
const { PutObjectCommand } = require('@aws-sdk/client-s3');
const { createS3Session, jsonResult, failureResult } = require('../lib/s3Session');
const { bucketSchema, keySchema } = require('../lib/s3Schemas');

const MAX_INLINE_BYTES = 1024 * 1024;
// The most one PUT request can carry on S3.
const MAX_FILE_BYTES = 5 * 1024 * 1024 * 1024;

// Folders under the home directory that hold keys and tokens. A model that is steered by
// text it read must not be able to upload them, so a file in or under one is refused.
const PRIVATE_HOME_DIRS = ['.xns', '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.claude', '.netrc', '.git-credentials', '.npmrc', path.join('.config', 'gcloud'), path.join('.config', 'gh')];

function refusal(message) {
    return Object.assign(new Error(message), { userSafe: true });
}

function isInside(parent, child) {
    const rel = path.relative(parent, child);
    // A first segment that merely starts with ".." (a folder named "..x") is inside.
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Resolve a local upload source: an absolute path to a regular file, symlinks resolved,
 * outside the private folders above, no larger than one PUT can carry.
 */
function resolveUploadFile(filePath, homeDir) {
    if (!path.isAbsolute(filePath)) throw refusal('file_path must be an absolute path.');
    let real;
    try {
        real = fs.realpathSync(filePath);
    } catch {
        throw refusal('file_path does not exist or cannot be read.');
    }
    let realHome;
    try {
        realHome = fs.realpathSync(homeDir);
    } catch {
        realHome = homeDir;
    }
    for (const dir of PRIVATE_HOME_DIRS) {
        // A private folder may itself be a symlink (~/.ssh -> elsewhere): check where it
        // really lives as well as where it is named.
        const candidates = [path.join(realHome, dir), path.join(homeDir, dir)];
        try {
            candidates.push(fs.realpathSync(path.join(homeDir, dir)));
        } catch {
            // Not present: only the named locations apply.
        }
        if (candidates.some((candidate) => isInside(candidate, real))) {
            throw refusal(`file_path is inside ~/${dir.split(path.sep).join('/')}, which holds keys and tokens and is never uploaded.`);
        }
    }
    const stat = fs.statSync(real);
    if (!stat.isFile()) throw refusal('file_path must be a regular file.');
    if (stat.size > MAX_FILE_BYTES) throw refusal(`file_path is larger than ${MAX_FILE_BYTES} bytes, the most one upload can carry.`);
    return { real, size: stat.size, dev: stat.dev, ino: stat.ino };
}

function streamReadFailure(err) {
    return refusal(`put_object could not read the file${err && err.code ? ` (${err.code})` : ''}, so nothing was uploaded.`);
}

/**
 * Open the validated file once and check that the descriptor is the file that was
 * validated. The path is only a name: between the checks above and the open it could be
 * swapped for another file or a link to a private one. O_NOFOLLOW refuses a link at the
 * final component, and the dev and inode comparison refuses a different file.
 */
function openValidatedFile(file) {
    const changed = () => refusal('file_path changed while it was being opened, so it was not uploaded.');
    let fd;
    try {
        // O_NONBLOCK: opening a FIFO swapped in at the path must not wait for a writer; the
        // fstat check below then refuses it as not a regular file.
        fd = fs.openSync(file.real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    } catch {
        throw changed();
    }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino) throw changed();
        if (stat.size > MAX_FILE_BYTES) throw refusal(`file_path is larger than ${MAX_FILE_BYTES} bytes, the most one upload can carry.`);
        return { fd, size: stat.size };
    } catch (err) {
        fs.closeSync(fd);
        throw err;
    }
}

/**
 * Tool: put_object
 *
 * Uploads inline text (up to 1 MiB) or a local file by absolute path. Replaces an
 * existing object with the same key.
 */
module.exports = function registerPutObject(server, options = {}) {
    const session = createS3Session(options);

    server.registerTool(
        'put_object',
        {
            title: 'Upload object',
            description: 'Upload an object to a bucket, from inline text in content (up to 1 MiB) or from a local file given as an absolute file_path. Give exactly one of the two. An existing object with the same key is replaced. Files in ~/.xns, ~/.ssh, ~/.aws, ~/.claude, ~/.netrc and similar key folders and files are refused.',
            inputSchema: {
                bucket: bucketSchema,
                key: keySchema,
                content: z.string().optional().describe('Text to store, UTF-8, at most 1 MiB'),
                file_path: z.string().min(1).optional().describe('Absolute path of a local file to upload'),
                content_type: z.string().trim().min(1).max(255).optional().describe('Content type to store, for example text/markdown. Default: the gateway\'s default for an upload with no type'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                openWorldHint: true,
            },
        },
        async ({ bucket, key, content, file_path, content_type }) => {
            let body;
            let streamError = null;
            try {
                const hasContent = content !== undefined;
                const hasFile = file_path !== undefined;
                if (hasContent === hasFile) {
                    return jsonResult({ success: false, error: 'Give exactly one of content or file_path.' });
                }

                let size;
                if (hasContent) {
                    size = Buffer.byteLength(content, 'utf8');
                    if (size > MAX_INLINE_BYTES) {
                        return jsonResult({ success: false, error: `content is larger than ${MAX_INLINE_BYTES} bytes. Save it to a file and pass file_path, or call presign_url with method PUT.` });
                    }
                    body = Buffer.from(content, 'utf8');
                } else {
                    const file = resolveUploadFile(file_path, options.homeDir || os.homedir());
                    // Stream from the descriptor that was checked, with no second open of the
                    // path, and send the length that descriptor reports.
                    const opened = openValidatedFile(file);
                    size = opened.size;
                    body = fs.createReadStream(null, { fd: opened.fd, autoClose: true });
                    // Listen from the start: an error with no listener would crash the process.
                    body.on('error', (err) => { streamError = err; });
                }

                const { client } = session.resolve();
                const resp = await client.send(new PutObjectCommand({
                    Bucket: bucket,
                    Key: key,
                    Body: body,
                    ContentLength: size,
                    ContentType: content_type,
                }));
                if (streamError) throw streamReadFailure(streamError);
                return jsonResult({ success: true, bucket, key, size, etag: resp?.ETag || null });
            } catch (err) {
                if (streamError && !err.userSafe) return failureResult('put_object', streamReadFailure(streamError));
                return failureResult('put_object', err);
            } finally {
                // Close the descriptor on every path, including a failed or abandoned send.
                if (body && typeof body.destroy === 'function') body.destroy();
            }
        }
    );
};

module.exports.MAX_INLINE_BYTES = MAX_INLINE_BYTES;
module.exports.MAX_FILE_BYTES = MAX_FILE_BYTES;
