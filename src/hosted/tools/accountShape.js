'use strict';

const UNEXPECTED_ANSWER = 'The XNS account service answered in an unexpected form. Try again later.';

const PLAN_KINDS = ['six', 'twelve', 'free', 'other'];

function textOrNull(value) {
    return typeof value === 'string' ? value : null;
}

function planKindOrNull(value) {
    return PLAN_KINDS.includes(value) ? value : null;
}

function numberOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Only the documented fields are passed on; anything else the service adds is dropped.
function shapeAccount(account) {
    const plan = account && typeof account.plan === 'object' && account.plan ? account.plan : {};
    const freeTier = account && typeof account.freeTier === 'object' && account.freeTier ? account.freeTier : {};
    return {
        id: account == null || account.id == null ? null : String(account.id),
        name: textOrNull(account && account.name),
        plan: { id: textOrNull(plan.id), kind: planKindOrNull(plan.kind), usdPerTb: numberOrNull(plan.usdPerTb) },
        chargesThisMonthUsd: numberOrNull(account && account.chargesThisMonthUsd),
        suspended: Boolean(account && account.suspended),
        freeTier: { consumedAt: textOrNull(freeTier.consumedAt), enforcedAt: textOrNull(freeTier.enforcedAt) },
    };
}

module.exports = { shapeAccount, numberOrNull, UNEXPECTED_ANSWER };
