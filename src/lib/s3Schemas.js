'use strict';

const { z } = require('zod');

const MAX_KEY_BYTES = 1024;

const bucketSchema = z.string().trim().min(3).max(63).describe('Bucket name');
const keySchema = z.string().min(1).refine((k) => Buffer.byteLength(k, 'utf8') <= MAX_KEY_BYTES, `Object key is at most ${MAX_KEY_BYTES} bytes`).describe('Object key');

// Same rule S3 applies to new bucket names: lowercase letters, digits, dots and hyphens.
const NEW_BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

module.exports = { bucketSchema, keySchema, NEW_BUCKET_PATTERN };
