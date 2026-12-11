'use strict';

const { z } = require('zod');
const { createHttpClient } = require('../lib/httpClient');

const RELAYER_UI_BASE = 'http://localhost:8888';
const TWELVE_PLAN = 'twelve';
const TWELVE_PLAN_NOTE = 'Tell the user: a new account starts on the $12 plan, $12.00 per TB per month (1 TB = 1024 GB), which has no free tier. This does not change an existing account\'s plan; adding a card to a free-tier account does. If the claim page shows "Payment method required", the user clicks "Add a payment method", adds a card, returns to the claim page and finishes there. check_claim_status polls for 10 minutes by default; pass a timeout_ms that ends just before expires_at. If expires_at passes first, call start_claim again for a new link.';

// The claim page reads the plan choice from its own URL.
function withPlan(claimUrl, plan) {
    const url = new URL(claimUrl);
    url.searchParams.set('plan', plan);
    return url.toString();
}

/**
 * Tool 6: start_claim
 * AC-14: Gate 2 dialogue: claim_url + expires_at + auto-detect.
 * AC-15a: on 402: stop polling, do NOT loop TTL, name specific action.
 *
 * Consumes relayer-ui: POST /api/v1/claim/init
 *   → {claim_id, claim_url, expires_at}
 *   → 402: payment method required (E3 not yet deployed)
 *   → 502: upstream error
 */
module.exports = function registerStartClaim(server, options = {}) {
    const http = options.httpClient || createHttpClient(options);
    const relayerUiBase = options.relayerUiBase || RELAYER_UI_BASE;

    server.registerTool(
        'start_claim',
        {
            title: 'Start claim',
            description: 'Start a claim session to link this Relayer installation to an XNS account. Returns a claim URL that the user must open in a browser to complete the claim. The claim has an expiration time. After calling this, use check_claim_status to monitor claim progress.',
            inputSchema: {
                plan: z.enum([TWELVE_PLAN]).optional().describe('Pass "twelve" to start a new account on the $12 plan, which has no free tier. It does not change an existing account\'s plan. Leave it out for the standard claim page.'),
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                openWorldHint: true,
            },
        },
        async ({ plan }) => {
            try {
                const { status, data } = await http.post(`${relayerUiBase}/api/v1/claim/init`, {});

                // AC-15a: 402 → stop, do NOT loop, name the action
                if (status === 402) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                continue_polling: false,
                                message: 'A payment method is required before claiming a Relayer. Please add a payment method to your account at console.xns.tech, then run start_claim again.',
                            }, null, 2),
                        }],
                    };
                }

                if (status === 502 || status >= 500) {
                    return {
                        content: [{
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                error: data.error || 'Failed to initiate claim — upstream service error. Try again in a few seconds.',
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
                                error: data.error || `Claim initiation failed (HTTP ${status}).`,
                            }),
                        }],
                        isError: true,
                    };
                }

                const isTwelvePlan = plan === TWELVE_PLAN;

                // Success — AC-14: present claim_url + expires_at
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: true,
                            message: `Claim session started. The user must open the following URL in a browser to complete the claim. This session expires at ${data.expires_at}.`,
                            claim_id: data.claim_id,
                            claim_url: isTwelvePlan ? withPlan(data.claim_url, plan) : data.claim_url,
                            expires_at: data.expires_at,
                            ...(isTwelvePlan && { plan_note: TWELVE_PLAN_NOTE }),
                            next_action: 'Use check_claim_status to monitor when the claim is completed.',
                        }, null, 2),
                    }],
                };
            } catch (err) {
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: false,
                            error: `Claim initiation failed: ${err.message}`,
                        }),
                    }],
                    isError: true,
                };
            }
        },
    );
};
