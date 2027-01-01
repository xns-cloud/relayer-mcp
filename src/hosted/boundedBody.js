'use strict';

class BodyTooLarge extends Error { name = 'BodyTooLarge'; }
class BodyUnreadable extends Error { name = 'BodyUnreadable'; }

/**
 * Reads a fetch response body as text, counting bytes as they arrive and stopping at the cap,
 * so an oversized answer is never held in memory. A declared content-length over the cap is
 * refused before any byte is read. A fetch stand-in with no body stream falls back to text().
 *
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<string>}
 * @throws {BodyTooLarge|BodyUnreadable}
 */
async function readBodyCapped(response, maxBytes) {
    const header = response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : null;
    const declared = header === null || header === undefined ? NaN : Number(header);
    if (declared > maxBytes) {
        if (response.body && typeof response.body.cancel === 'function') response.body.cancel().catch(() => {});
        throw new BodyTooLarge('declared length over the cap');
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
        const text = await response.text();
        if (Buffer.byteLength(text) > maxBytes) throw new BodyTooLarge('over the cap');
        return text;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            received += value.length;
            if (received > maxBytes) {
                await reader.cancel().catch(() => {});
                throw new BodyTooLarge('over the cap');
            }
            chunks.push(value);
        }
    } catch (err) {
        if (err instanceof BodyTooLarge) throw err;
        throw new BodyUnreadable('read failed', { cause: err });
    }
    return Buffer.concat(chunks).toString('utf8');
}

module.exports = { readBodyCapped, BodyTooLarge, BodyUnreadable };
