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

function utcDay(now = Date.now()) {
    return new Date(now).toISOString().slice(0, 10);
}

/** The vendor's storage rate for a customer who signs up on the given day (YYYY-MM-DD, UTC). */
function storageRate(vendor, today) {
    const change = vendor.announced_change;
    return change && today >= change.from ? change.storage_usd_per_gb_month : vendor.storage_usd_per_gb_month;
}

function money(value) {
    return `$${value.toFixed(2)}`;
}

function longDate(day) {
    return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

// What a vendor charges on top of storage, for the vendors that get a row beside XNS Flow. The others
// return null: Wasabi limits downloads to what is stored, and Storj sells cheaper storage with every
// download metered, so a storage price alone would not compare. estimate() covers all of them.
function extraCharge(egress) {
    if (egress.model === 'free_uncapped') return 'plus request fees';
    if (egress.model === 'tiered') return `plus request fees and up to ${money(egress.tiers_usd_per_gb[0].price)} per GB downloaded`;
    return null;
}

/**
 * One TB stored for a month: XNS Flow first, then the vendors extraCharge knows, cheapest first.
 * Vendor prices are storage only, with what they add on top said in words.
 * @param {{pricing:object, competitors:object}} data
 * @param {string} [today] the day the prices are for, YYYY-MM-DD
 */
function comparison(data, today = utcDay()) {
    const flowUsd = Number(data.pricing.price_per_tb_twelve);
    const priced = data.competitors.vendors
        .map((vendor) => ({ vendor, extra: extraCharge(vendor.egress), usdPerTb: usd(storageRate(vendor, today) * GB_PER_TB) }));
    const vendors = priced.filter((row) => row.extra !== null).sort((a, b) => a.usdPerTb - b.usdPerTb);
    const notShown = priced.filter((row) => row.extra === null).map((row) => row.vendor.name);
    const oldestRead = vendors.map((row) => row.vendor.retrieved).sort()[0];
    const source = [`1 TB = ${GB_PER_TB} GB. List prices from each company's own pricing page, read ${longDate(oldestRead)} or later.`];
    if (today > data.competitors.valid_through) source.push('Other companies\' prices may have changed since.');
    if (notShown.length) source.push(`${notShown.join(' and ')} cap or charge for downloads; ask for an estimate to compare them with your own numbers.`);
    return {
        title: 'What 1 TB costs for a month',
        rows: [
            { name: data.pricing.twelve_dollar_plan.name, usdPerTb: flowUsd, price: money(flowUsd), extra: 'unlimited downloads, no request fees', xns: true },
            ...vendors.map(({ vendor, extra, usdPerTb }) => {
                const change = vendor.announced_change;
                const rise = change && today < change.from
                    ? `; ${money(change.storage_usd_per_gb_month * GB_PER_TB)} for new customers from ${longDate(change.from)}`
                    : '';
                return { name: vendor.name, usdPerTb, price: money(usdPerTb), extra: `${extra}${rise}` };
            }),
        ],
        source: source.join(' '),
    };
}

/**
 * The estimate itself, kept apart from the tool wiring so it can be tested directly.
 * @param {{pricing:object, competitors:object}} data
 * @param {number} terabytes data stored, in TB of 1024 GB
 * @param {number} downloadTerabytes data downloaded per month, in TB
 * @param {string} [today] the day the prices are for, YYYY-MM-DD
 */
function estimate(data, terabytes, downloadTerabytes, today = utcDay()) {
    const sixPerTb = Number(data.pricing.price_per_tb);
    const twelvePerTb = Number(data.pricing.price_per_tb_twelve);
    const storedGb = terabytes * GB_PER_TB;
    const downloadGb = downloadTerabytes * GB_PER_TB;
    const competitors = data.competitors.vendors.map((vendor) => {
        const storage = storedGb * storageRate(vendor, today);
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
        // The same flag XNS Hold carries, so a cheaper total is not read as covering this load.
        if (vendor.egress.model === 'free_to_ratio_policy') {
            entry.coversRequestedDownloads = downloadTerabytes <= terabytes * vendor.egress.ratio_of_stored;
        }
        if (vendor.announced_change) entry.announcedChange = vendor.announced_change.note;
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
                ? ['The requested downloads are above XNS Hold\'s free allowance (1x the data stored), and the published terms give no price beyond it, so the XNS Hold figure is storage only. XNS Flow includes unlimited downloads.']
                : []),
            'XNS prices include protection overhead, and XNS Flow has no request fees. 30-day minimum retention applies.',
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
            description: 'Work out the monthly cost of storing a given amount of data on XNS Flow ($12 per TB) and XNS Hold ($6 per TB), at 1 TB = 1024 GB, with the download allowance, and the same load at other cloud storage vendors on their list prices. Needs no sign-in data.',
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
module.exports.comparison = comparison;
module.exports.loadJson = loadJson;
module.exports.loadData = loadData;
