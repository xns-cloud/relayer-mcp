'use strict';

const { z } = require('zod');
const { createHttpClient } = require('../lib/httpClient');
const { createTokenManager } = require('../lib/ensureToken');
const { proxyFailure } = require('../lib/proxyError');
const { readProviderMinimum, describeMinimum, minimumFields, checkSelection } = require('../lib/providerMinimum');

const RELAYER_UI_BASE = 'http://localhost:8888';

const NOTHING_APPLIED = 'Preview only — nothing was applied.';

/** HOSTIO reads an empty expression as all hosts too. */
function matchesAllHosts(expression) {
    return ['', 'true'].includes(expression.trim());
}

/** What to do about a selection that matches too few hosts. */
function tooFewAdvice(isDefault) {
    const loading = 'If this Relayer has just started, its host list may still be loading: try again in a few minutes.';
    return isDefault
        ? `Both expressions already match every host this Relayer knows of. ${loading}`
        : `${loading} Otherwise broaden the criteria, or use defaults ("true" for both expressions).`;
}

function previewMessage(minimum, meetsMinimum, isDefault) {
    const opening = `${NOTHING_APPLIED} For a VPD selection, ${describeMinimum(minimum)}.`;
    if (meetsMinimum === true) {
        return `${opening} This selection meets it. Re-run without dry_run to apply this selection.`;
    }
    if (meetsMinimum === false) {
        return `${opening} This selection does not meet it. ${tooFewAdvice(isDefault)}`;
    }
    return `${opening} Whether this selection meets it is not known, so tell the operator that before applying it.`;
}

/**
 * The counts for a selection about to be applied, or null when this Relayer
 * can't evaluate it. HOSTIO then still compiles it and reports its own error.
 * A request that gets no answer throws, so the selection is not sent.
 */
async function evaluateBeforeApply(post, relayerUiBase, minimum) {
    const { status, data } = await post(`${relayerUiBase}/api/v1/proxy/hostio/evaluate`);
    const failure = status === 200 ? proxyFailure(data) : `HTTP ${status}`;
    if (failure) {
        console.error(`[relayer-mcp] selection not evaluated before applying: ${failure}`);
        return null;
    }
    return checkSelection(data, minimum);
}

/**
 * Tool 9: configure_vpd
 * Too few hosts → plain re-ask naming the minimum read from the Relayer
 * (lib/providerMinimum.js). Never write the number in this file.
 * HOSTIO checks the data and parity counts separately, so it accepts a
 * selection whose hosts overlap too much to hold a file, and uploads then fail.
 * An apply is therefore evaluated first and not sent when it is too small. The
 * all-hosts default is always sent: it is the way back from a bad selection.
 * AC-19: "use defaults" → configure_vpd("true","true") no further ask.
 * Watch item 1: trigger OIDC re-auth on 401 — never silent failure.
 *
 * Consumes relayer-ui's HostIO proxy (server/api/v1/Proxy.js wildcard,
 * /api/v1/proxy/hostio/* → HOSTIO /v1/hostio/<wildcard>):
 *   POST /api/v1/proxy/hostio/setexpressions { data, parity }
 *   POST /api/v1/proxy/hostio/evaluate       { data, parity }   (dry_run)
 *
 * WIRE CONTRACT — HOSTIO's SetExpressionsRequest/EvaluateRequest JSON keys are
 * `data` and `parity` (relayer hostio/types.go), the same keys NocDashboard
 * sends. <=0.5.2 posted {data_expression, parity_expression}: HOSTIO decoded
 * both as "" and its fix() substituted the all-hosts default — every custom
 * VPD selection was silently discarded while this tool reported success
 * (verified against relayer hostselection.go fix(), 2026-06-11). The MCP
 * param names stay data_expression/parity_expression; only the wire payload
 * uses {data, parity}. Path double-prefix bug also fixed here — see
 * getHostTags.js PATH CONTRACT note.
 *
 * dry_run routes to HOSTIO's read-only Evaluate (same compile/match path as
 * apply — the VPD evaluation-SoT endpoint, relayer branch
 * vpd-e1-hostio-evaluate). On Relayer builds that predate it, the proxy wraps
 * HOSTIO's 404 as {success:false, state} → reported as preview_supported:false.
 */
module.exports = function registerConfigureVpd(server, options = {}) {
    const http = options.httpClient || createHttpClient(options);
    const relayerUiBase = options.relayerUiBase || RELAYER_UI_BASE;

    const tokenMgr = createTokenManager(options);
    const { ensureToken } = tokenMgr;

    server.registerTool(
        'configure_vpd',
        {
            title: 'Configure host selection (VPD)',
            description: 'Configure VPD (Virtual Private Datacenter) host selection for the Relayer, or preview it with dry_run. Use defaults ("true" for both expressions) or a CEL expression filtering hosts by tags. Preview first: the answer gives the matched counts, the minimum this Relayer is set to, and whether the selection meets it. A selection known to be too small is not applied. Requires OIDC sign-in (same session as get_host_tags).',
            inputSchema: {
                data_expression: z.string().describe('CEL expression for data host selection. Use "true" for default (all hosts).'),
                parity_expression: z.string().describe('CEL expression for parity host selection. Use "true" for default (all hosts).'),
                dry_run: z.boolean().optional().describe('Preview how many hosts match without applying anything. Not supported on Relayer versions without the evaluate endpoint.'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async ({ data_expression, parity_expression, dry_run }) => {
            try {
                let token = await ensureToken();

                const endpoint = dry_run
                    ? `${relayerUiBase}/api/v1/proxy/hostio/evaluate`
                    : `${relayerUiBase}/api/v1/proxy/hostio/setexpressions`;

                // Wire keys per HOSTIO contract — see WIRE CONTRACT note above.
                const payload = {
                    data: data_expression,
                    parity: parity_expression,
                };

                // Watch item 1: 401 → re-auth, once per call
                let reauthed = false;
                const signedIn = async (send) => {
                    const response = await send({ headers: { keycloaktoken: token } });
                    if (response.status !== 401 || reauthed) return response;
                    reauthed = true;
                    token = await tokenMgr.reauth();
                    return send({ headers: { keycloaktoken: token } });
                };
                const get = (url) => signedIn((auth) => http.get(url, auth));
                const post = (url) => signedIn((auth) => http.post(url, payload, auth));

                const isDefault = matchesAllHosts(data_expression) && matchesAllHosts(parity_expression);
                let minimumRead;
                const readMinimum = () => (minimumRead ??= readProviderMinimum(get, relayerUiBase));

                let selection = null;
                if (!dry_run && !isDefault) {
                    const minimum = await readMinimum();
                    selection = minimum ? await evaluateBeforeApply(post, relayerUiBase, minimum) : null;
                    if (selection?.meets_minimum === false) {
                        return {
                            content: [{
                                type: 'text',
                                text: JSON.stringify({
                                    success: false,
                                    message: `Not applied, the current selection is unchanged. Not enough different hosts match, and uploads would fail: ${describeMinimum(minimum)}. ${tooFewAdvice(false)}`,
                                    too_few_hosts: true,
                                    ...selection,
                                }, null, 2),
                            }],
                        };
                    }
                }

                const { status, data } = await post(endpoint);

                if (status === 401) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: 'Authentication failed after re-auth attempt. The OIDC token was rejected by the Relayer proxy.',
                            }),
                        }],
                        isError: true,
                    };
                }

                // The proxy wraps upstream failures (HOSTIO down, missing route,
                // compile/floor rejections) as HTTP 200 {success:false, state}.
                const proxyErr = proxyFailure(data);
                if (proxyErr) {
                    if (dry_run && /404/.test(proxyErr)) {
                        const minimum = await readMinimum();
                        return {
                            content: [{
                                type: 'text',
                                text: JSON.stringify({
                                    success: false,
                                    preview_supported: false,
                                    message: 'This Relayer version does not support VPD preview yet (no evaluate endpoint). Upgrade the Relayer to preview, or re-run without dry_run to apply directly. ' +
                                        `Whether enough hosts match was not checked: ${describeMinimum(minimum)}.`,
                                    ...minimumFields(minimum),
                                }, null, 2),
                            }],
                        };
                    }
                    const minimum = await readMinimum();
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                message: `HostIO rejected the request (${proxyErr}). Common causes: invalid CEL syntax, or too few matching hosts: ${describeMinimum(minimum)}. ${tooFewAdvice(isDefault)}`,
                                ...minimumFields(minimum),
                            }, null, 2),
                        }],
                        isError: true,
                    };
                }

                // 400 with too-few-hosts → plain re-ask naming the Relayer's minimum
                if (status === 400) {
                    const msg = typeof data === 'string' ? data : (data.message || data.error || JSON.stringify(data));
                    const isTooFew = /too.few|not enough|insufficient/i.test(msg);

                    if (isTooFew) {
                        const minimum = await readMinimum();
                        return {
                            content: [{
                                type: 'text',
                                text: JSON.stringify({
                                    success: false,
                                    message: `Not enough hosts match your filter: ${describeMinimum(minimum)}. ${tooFewAdvice(isDefault)}`,
                                    too_few_hosts: true,
                                    ...minimumFields(minimum),
                                }, null, 2),
                            }],
                        };
                    }

                    // Other 400 — likely invalid CEL expression
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: `VPD configuration rejected: ${msg}. Check that the expression syntax is valid.`,
                            }),
                        }],
                        isError: true,
                    };
                }

                if (status >= 400) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: `VPD ${dry_run ? 'preview' : 'configuration'} failed (HTTP ${status}): ${JSON.stringify(data)}`,
                            }),
                        }],
                        isError: true,
                    };
                }

                if (dry_run) {
                    // EvaluateResponse: {data:{matched,count}, parity:{matched,count}}.
                    // Counts only — matched key arrays can be hundreds of pubkeys.
                    const minimum = await readMinimum();
                    const checked = checkSelection(data, minimum);
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: true,
                                preview: true,
                                ...checked,
                                data_expression,
                                parity_expression,
                                message: previewMessage(minimum, checked.meets_minimum, isDefault),
                            }, null, 2),
                        }],
                    };
                }

                const unchecked = !isDefault && selection?.meets_minimum !== true;
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: true,
                            message: 'VPD host selection configured successfully. The Relayer will use the specified host preferences for data storage.'
                                + (unchecked ? ` Whether enough different hosts match was not checked: ${describeMinimum(await readMinimum())}. Tell the operator.` : ''),
                            ...selection,
                            data_expression,
                            parity_expression,
                        }, null, 2),
                    }],
                };
            } catch (err) {
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: false,
                            error: `VPD ${dry_run ? 'preview' : 'configuration'} failed: ${err.message}`,
                        }),
                    }],
                    isError: true,
                };
            }
        },
    );

    return { ensureToken, getTokenState: tokenMgr.getTokenState, setTokenState: tokenMgr.setTokenState };
};
