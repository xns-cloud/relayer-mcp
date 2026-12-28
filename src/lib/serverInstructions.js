'use strict';

// The text a client receives as `instructions` in the initialize reply: what
// XNS is, what the 23 tools do, the first tool to run, and where Claude users
// find the step-by-step skills. It must read correctly with no plugin installed.
module.exports = 'XNS is cloud storage for AI and agentic systems: S3-compatible object storage with two plans. XNS Flow: $12.00 per TB per month (1 TB = 1024 GB). Unlimited downloads. No request fees. 30-day minimum retention, no early-delete fee. Downloads are unlimited for ordinary use. If one account\'s traffic ever puts service to other customers at risk, we\'ll contact you and may limit it. XNS Hold: $6.00 per TB per month (1 TB = 1024 GB), with a 100 GB free tier for new accounts. Downloads are free up to 1x the data you store each month. 30-day minimum retention, no early-delete fee. Choose XNS Flow for data you read often, such as AI agents and RAG. Choose XNS Hold for backups, archives and trying XNS out. You reach it through the Relayer, a small gateway that runs on your own machine, so the S3 endpoint and keys stay on hardware you control.'
    + ' The first 15 tools set the Relayer up and manage it: check the machine, create an XNS account in the browser, install and claim the Relayer, choose which hosts store the data, verify an S3 round trip, write CLI credentials, then change settings, restart services and back up the configuration.'
    + ' Eight more work with the stored data once CLI credentials exist: list_buckets, list_objects, head_object, get_object, presign_url, create_bucket, put_object and delete_object. Ask the user before delete_object, and pass confirm: true only after they agree.'
    + ' To use a Relayer on a cloud server, the user sets XNS_RELAYER_URL and XNS_S3_ENDPOINT to https addresses before the server starts.'
    + ' Start with check_prerequisites.'
    + ' Before the user opens the sign-up link, explain both plans and ask which one they want, unless they have already said; do not choose for them. Pass their answer, plan: "six" or plan: "twelve", to both start_registration and start_claim, even when a skill\'s steps do not mention it. XNS Flow has no free tier: if the claim page shows "Payment method required", the user adds a card, then returns to the claim page. Before a user with an existing free-tier account adds one, tell them it changes their plan.'
    + " In Claude, the xns-storage plugin's skills (set-up-xns-storage and use-xns-storage) hold the step-by-step."
    + ' In Claude Code, install it with /plugin marketplace add xns-cloud/xns-storage-plugin and then /plugin install xns-storage@xns-cloud.'
    + ' The tools work the same without the plugin.';
