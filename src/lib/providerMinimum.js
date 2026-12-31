'use strict';

/**
 * How many providers a VPD selection has to match is the Relayer's setting, not
 * something this package knows. It is read from the Relayer each time, so no
 * number is written in the tools: a typed number stays behind when the setting
 * changes.
 *
 * GET /api/v1/config carries it twice: `current` is the saved file, `defaults`
 * is what the installed version ships with. An upgrade keeps a saved value, so
 * an old file can hold a split that is no longer in use. The number is given
 * only when the two agree.
 *
 * @param {(url: string) => Promise<{status: number, data: any}>} get - signed-in GET
 * @param {string} relayerUiBase
 * @returns {Promise<{data: number, parity: number, total: number}|null>}
 *   null when it is missing or the two disagree; callers then say it could not
 *   be confirmed and never fill one in
 */
async function readProviderMinimum(get, relayerUiBase) {
    try {
        const { status, data: body } = await get(`${relayerUiBase}/api/v1/config`);
        if (status !== 200) return unconfirmed(`HTTP ${status}`);

        const data = agreedCount(body, 'HOSTIO_DATA_NUM');
        const parity = agreedCount(body, 'HOSTIO_PARITY_NUM');
        if (data === null || parity === null) {
            return unconfirmed('HOSTIO_DATA_NUM or HOSTIO_PARITY_NUM is missing, or differs from the installed version\'s own value');
        }
        return { data, parity, total: data + parity };
    } catch (err) {
        // The person needs this link; without it every later request fails too.
        if (err.code === 'SIGNIN_LINK') throw err;
        return unconfirmed(err.message);
    }
}

function agreedCount(body, name) {
    const saved = Number(body?.current?.HostIO?.[name]);
    const shipped = Number(body?.defaults?.HostIO?.[name]?.default);
    return Number.isInteger(saved) && saved > 0 && saved === shipped ? saved : null;
}

function unconfirmed(reason) {
    console.error(`[relayer-mcp] provider minimum not confirmed: ${reason}`);
    return null;
}

/** The minimum as a clause, for example "this Relayer needs ...". */
function describeMinimum(minimum) {
    if (!minimum) {
        return 'this Relayer\'s minimum could not be confirmed from its settings';
    }
    return `this Relayer needs at least ${minimum.data} data hosts and ${minimum.parity} parity hosts, ${minimum.total} different hosts in all`;
}

/** The minimum as answer fields; empty when it could not be confirmed. */
function minimumFields(minimum) {
    if (!minimum) return {};
    return {
        min_data_hosts: minimum.data,
        min_parity_hosts: minimum.parity,
        min_different_hosts: minimum.total,
    };
}

/**
 * Counts from HOSTIO's EvaluateResponse, and whether they reach the minimum.
 * One host can match both expressions, and a file's data and parity pieces each
 * need a host of their own, so hosts matching either are counted once.
 * meets_minimum is null when a count or the minimum is missing.
 */
function checkSelection(evaluated, minimum) {
    const dataCount = evaluated?.data?.count ?? null;
    const parityCount = evaluated?.parity?.count ?? null;
    const dataKeys = evaluated?.data?.matched;
    const parityKeys = evaluated?.parity?.matched;
    const different = Array.isArray(dataKeys) && Array.isArray(parityKeys)
        ? new Set([...dataKeys, ...parityKeys]).size
        : null;

    let meets = null;
    if (minimum && dataCount !== null && parityCount !== null) {
        if (dataCount < minimum.data || parityCount < minimum.parity) meets = false;
        else if (different !== null) meets = different >= minimum.total;
    }

    return {
        matched_data_hosts: dataCount,
        matched_parity_hosts: parityCount,
        matched_different_hosts: different,
        ...minimumFields(minimum),
        meets_minimum: meets,
    };
}

module.exports = { readProviderMinimum, describeMinimum, minimumFields, checkSelection };
