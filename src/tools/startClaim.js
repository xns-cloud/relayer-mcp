'use strict';

const { z } = require('zod');
const { createHttpClient } = require('../lib/httpClient');

const RELAYER_UI_BASE = 'http://localhost:8888';
const TWELVE_PLAN = 'twelve';
const SIX_PLAN = 'six';
// Every successful reply carries this: an account on either plan can be asked for a card on the claim page.
const CARD_NOTE = 'Adding a card to a free-tier account changes its plan, so tell the user that before they add one. If the claim page shows "Payment method required", the user clicks "Add a payment method", adds a card, returns to the claim page and finishes there. check_claim_status polls for 10 minutes by default; pass a timeout_ms that ends just before expires_at. If expires_at passes first, call start_claim again for a new link.';
const PLAN_NOTES = {
    [SIX_PLAN]: `Tell the user: a new account starts on the $6 plan, $6.00 per TB per month (1 TB = 1024 GB), with a 100 GB free tier, unless the sign-up link named the $12 plan. This does not change an existing account's plan. ${CARD_NOTE}`,
    [TWELVE_PLAN]: `Tell the user: a new account starts on the $12 plan, $12.00 per TB per month (1 TB = 1024 GB), which has no free tier. This does not change an existing account's plan. ${CARD_NOTE}`,
};
const NO_PLAN_NOTE = `No plan was passed. An existing account keeps its plan: give the user the URL. A new account starts on the $6 plan with its 100 GB free tier, unless the sign-up link named the $12 plan: if the user is opening one and has not picked a plan, explain the $6 plan and the $12 plan and ask which one they want before giving them the URL. For the $12 plan, call start_claim again with plan: "twelve". ${CARD_NOTE}`;

// The claim page reads the plan choice from its own URL, and starts a new account on the $6 plan
// when the URL names none. A missing or unreadable URL throws, whichever plan was picked.
function withPlan(claimUrl, plan) {
    const url = new URL(claimUrl);
    if (plan !== TWELVE_PLAN) return claimUrl;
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
                plan: z.enum([SIX_PLAN, TWELVE_PLAN]).optional().describe('The plan the user picked for a new account, the same value as at sign-up; ask, do not choose for them. "six": the $6 plan, with a 100 GB free tier. "twelve": the $12 plan, with unlimited downloads, no request fees and no free tier. It does not change an existing account\'s plan.'),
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

                // Success — AC-14: present claim_url + expires_at
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: true,
                            message: `Claim session started. The user must open the following URL in a browser to complete the claim. This session expires at ${data.expires_at}.`,
                            claim_id: data.claim_id,
                            claim_url: withPlan(data.claim_url, plan),
                            expires_at: data.expires_at,
                            plan_note: PLAN_NOTES[plan] ?? NO_PLAN_NOTE,
                            next_action: 'Use check_claim_status to monitor when the claim is completed.',
                        }, null, 2),
                    }],
                };
            } catch (err) {
                console.error(`[start_claim] ${err.message}`);
                return {
                    content: [{
                        type: 'text',
                        text: JSON.stringify({
                            success: false,
                            error: 'Claim initiation failed. Run check_relayer_health to see whether the Relayer is running, then try again.',
                        }),
                    }],
                    isError: true,
                };
            }
        },
    );
};
