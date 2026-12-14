'use strict';

const READ_ONLY_CLOSED = Object.freeze({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
const READ_ONLY_OPEN = Object.freeze({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });

function jsonResult(value) {
    return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

function failureResult(message) {
    return { isError: true, content: [{ type: 'text', text: message }] };
}

module.exports = { jsonResult, failureResult, READ_ONLY_CLOSED, READ_ONLY_OPEN };
