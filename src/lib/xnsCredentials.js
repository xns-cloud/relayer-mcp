'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Path of the credentials file the xns CLI uses. */
function credentialsPath(homeDir = os.homedir()) {
    return path.join(homeDir, '.xns', 'credentials');
}

/**
 * Read the credentials file the xns CLI uses. Absent file: an empty set. A file that is
 * there but is not one the CLI would load throws CREDS_UNREADABLE, because writing over
 * it would drop keys a Relayer shows only once.
 */
function readCredentials(credsPath) {
    let creds;
    try {
        creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
    } catch (err) {
        if (err.code === 'ENOENT') return { version: 1, profiles: {} };
        // JSON.parse quotes the text it failed on, which may be a key: never pass it on.
        throw Object.assign(new Error(`credentials file unreadable (${err.code || 'not JSON'})`), { code: 'CREDS_UNREADABLE' });
    }
    if (!isPlainObject(creds) || creds.version !== 1 || !isPlainObject(creds.profiles)) {
        throw Object.assign(new Error('credentials file is not XNS version 1'), { code: 'CREDS_UNREADABLE' });
    }
    return creds;
}

/**
 * Pick the profile the S3 tools use: `profileName` (XNS_PROFILE), else the file's
 * active_profile, else `default`. Throws NO_PROFILE when it holds no keys.
 *
 * @returns {{ name: string, endpoint: string|undefined, accessKeyId: string, secretAccessKey: string }}
 */
function loadProfile(credsPath, profileName) {
    const creds = readCredentials(credsPath);
    const name = profileName || (typeof creds.active_profile === 'string' ? creds.active_profile : 'default');
    const profile = Object.hasOwn(creds.profiles, name) ? creds.profiles[name] : undefined;
    if (!isPlainObject(profile) || !profile.access_key_id || !profile.secret_access_key) {
        throw Object.assign(new Error(`profile ${name} holds no S3 keys`), { code: 'NO_PROFILE', profileName: name });
    }
    return {
        name,
        endpoint: typeof profile.endpoint === 'string' && profile.endpoint ? profile.endpoint : undefined,
        accessKeyId: profile.access_key_id,
        secretAccessKey: profile.secret_access_key,
    };
}

module.exports = { credentialsPath, readCredentials, loadProfile, isPlainObject };
