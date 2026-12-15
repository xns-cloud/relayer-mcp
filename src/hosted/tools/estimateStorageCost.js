'use strict';

const fs = require('fs');
const path = require('path');
const { z } = require('zod');
const { jsonResult, READ_ONLY_CLOSED } = require('./results');

// 1 TB = 1024 GB everywhere in XNS pricing (pricing.json tb_basis).
const GB_PER_TB = 1024;
const MAX_TB = 1000000;
const DATA_DIR = path.join(__dirname, '..', 'data');

function loadJson(dataDir, name) {
    return JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
}

// Read once per directory; createApp calls this at start-up so the files are never read
// while a request is waiting.
const dataCache = new Map();
function loadData(dataDir = DATA_DIR) {
    if (!dataCache.has(dataDir)) {
        dataCache.set(dataDir, { pricing: loadJson(dataDir, 'pricing.json'), competitors: loadJson(dataDir, 'competitors.json') });
    }
    return dataCache.get(dataDir);
}

function usd(value) {
    return Math.round(value * 100) / 100;
}

// Egress is priced on cumulative tiers: up_to_gb is the top of each tier, counted from the
// first billable gigabyte after the free allowance.
function egressCostUsd(egress, downloadGb) {
    if (egress.model === 'free_uncapped') return { usd: 0, note: null };
    if (egress.model === 'free_to_ratio_policy') {
        return { usd: 0, note: 'No overage price is published; the vendor may limit or suspend service above its ratio guideline.' };
    }
    const billableGb = Math.max(0, downloadGb - (egress.free_gb_per_month || 0));
    if (egress.model === 'metered') return { usd: billableGb * egress.usd_per_gb, note: null };
    if (egress.model === 'tiered') {
        let remaining = billableGb;
        let floor = 0;
        let total = 0;
        for (const tier of egress.tiers_usd_per_gb) {
            const top = tier.up_to_gb === null ? Infinity : tier.up_to_gb;
            const inTier = Math.min(remaining, top - floor);
            if (inTier > 0) total += inTier * tier.price;
            remaining -= Math.max(inTier, 0);
            floor = top;
            if (remaining <= 0) break;
        }
        return { usd: total, note: null };
    }
    return { usd: 0, note: 'Egress pricing for this vendor is not modeled.' };
}

/**
 * The estimate itself, kept apart from the tool wiring so it can be tested directly.
 * @param {{pricing:object, competitors:object}} data
 * @param {number} terabytes data stored, in TB of 1024 GB
 * @param {number} downloadTerabytes data downloaded per month, in TB
 */
function estimate(data, terabytes, downloadTerabytes) {
    const sixPerTb = Number(data.pricing.price_per_tb);
    const twelvePerTb = Number(data.pricing.price_per_tb_twelve);
    const storedGb = terabytes * GB_PER_TB;
    const downloadGb = downloadTerabytes * GB_PER_TB;
    const competitors = data.competitors.vendors.map((vendor) => {
        const storage = storedGb * vendor.storage_usd_per_gb_month;
        const egress = egressCostUsd(vendor.egress, downloadGb);
        const entry = {
            name: vendor.name,
            monthlyUsd: usd(storage + egress.usd),
            storageUsd: usd(storage),
            downloadsUsd: usd(egress.usd),
            sourceUrl: vendor.source_url,
            retrieved: vendor.retrieved,
        };
        if (egress.note) entry.note = egress.note;
        if (vendor.minimum_retention_days) entry.minimumRetentionDays = vendor.minimum_retention_days;
        return entry;
    });
    return {
        terabytes,
        downloadTerabytesPerMonth: downloadTerabytes,
        terabyteBasis: `1 TB = ${GB_PER_TB} GB`,
        plans: {
            six: {
                monthlyUsd: usd(terabytes * sixPerTb),
                usdPerTb: sixPerTb,
                downloadAllowanceTb: terabytes,
                downloads: 'Free up to 1x the data stored each month.',
                // pricing.json states the $6 download term as an allowance and publishes no
                // overage price, so a heavier load is flagged here, not charged a guessed rate.
                coversRequestedDownloads: downloadTerabytes <= terabytes,
                ...(downloadTerabytes > terabytes ? { downloadsOverAllowanceTb: downloadTerabytes - terabytes } : {}),
            },
            twelve: {
                monthlyUsd: usd(terabytes * twelvePerTb),
                usdPerTb: twelvePerTb,
                downloadAllowanceTb: null,
                downloads: 'Unlimited, no request fees.',
            },
        },
        competitors,
        pricingVersion: data.pricing.version,
        competitorsVersion: data.competitors.version,
        competitorsValidThrough: data.competitors.valid_through,
        notes: [
            ...(downloadTerabytes > terabytes
                ? ['The requested downloads are above the $6 plan\'s free allowance (1x the data stored), and the published terms give no price beyond it, so the $6 figure is storage only. The $12 plan includes unlimited downloads.']
                : []),
            'XNS plans include protection overhead and charge no request fees; 30-day minimum retention applies.',
            'Competitor figures are list prices from each vendor\'s own page on the date shown, with request fees and minimums not modeled. Check sourceUrl before relying on them.',
        ],
    };
}

/**
 * Tool: estimate_storage_cost. Prices come from copies of pricing.json and competitors.json
 * shipped in the image; the tool makes no network request.
 */
module.exports = function registerEstimateStorageCost(server, options = {}) {
    const data = loadData(options.dataDir || DATA_DIR);

    server.registerTool(
        'estimate_storage_cost',
        {
            title: 'Estimate storage cost',
            description: 'Work out the monthly cost of storing a given amount of data on each XNS plan ($6 or $12 per TB, 1 TB = 1024 GB), with the download allowance, and the same load at other cloud storage vendors on their list prices. Needs no sign-in data.',
            inputSchema: {
                terabytes: z.number().positive().max(MAX_TB).describe('Data stored, in TB (1 TB = 1024 GB). Fractions are fine, for example 0.5.'),
                downloads_terabytes_per_month: z.number().min(0).max(MAX_TB).optional().describe('Data downloaded each month, in TB. Defaults to the same as the amount stored.'),
            },
            annotations: { ...READ_ONLY_CLOSED, title: 'Estimate storage cost' },
        },
        async ({ terabytes, downloads_terabytes_per_month: downloads }) => {
            const downloadTb = downloads === undefined ? terabytes : downloads;
            return jsonResult(estimate(data, terabytes, downloadTb));
        }
    );
};

module.exports.estimate = estimate;
module.exports.loadJson = loadJson;
module.exports.loadData = loadData;
