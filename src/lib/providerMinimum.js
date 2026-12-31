'use strict';

/**
 * How many providers a VPD selection has to match is the Relayer's setting, not
 * something this package knows. It is read from the Relayer each time, so no
 * number is written in the tools: a typed number stays behind when the setting
 * changes. relayer-ui's own dashboard reads the same two keys.
 *
 * @param {object} http - client from createHttpClient
 * @param {string} relayerUiBase
 * @param {string} token - OIDC access token
 * @returns {Promise<{data: number, parity: number, total: number}|null>}
 *   null when the Relayer does not give both numbers; callers then say the
 *   minimum could not be read and never fill one in
 */
async function readProviderMinimum(http, relayerUiBase, token) {
    try {
        const { status, data: body } = await http.get(
            `${relayerUiBase}/api/v1/config`,
            { headers: { keycloaktoken: token } },
        );
        if (status >= 400) return null;

        const hostio = body?.current?.HostIO;
        const data = Number(hostio?.HOSTIO_DATA_NUM);
        const parity = Number(hostio?.HOSTIO_PARITY_NUM);
        if (!Number.isInteger(data) || data < 1) return null;
        if (!Number.isInteger(parity) || parity < 1) return null;

        return { data, parity, total: data + parity };
    } catch {
        return null;
    }
}

/** The minimum as a clause, for example "this Relayer needs ...". */
function describeMinimum(minimum) {
    if (!minimum) {
        return 'this Relayer\'s minimum could not be read from its settings';
    }
    return `this Relayer needs at least ${minimum.data} data hosts and ${minimum.parity} parity hosts, ${minimum.total} different hosts in all`;
}

/** The minimum as answer fields; empty when it could not be read. */
function minimumFields(minimum) {
    if (!minimum) return {};
    return {
        min_data_hosts: minimum.data,
        min_parity_hosts: minimum.parity,
        min_different_hosts: minimum.total,
    };
}

module.exports = { readProviderMinimum, describeMinimum, minimumFields };
