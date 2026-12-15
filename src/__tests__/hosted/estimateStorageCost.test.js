'use strict';

const path = require('path');
const { estimate, loadJson } = require('../../hosted/tools/estimateStorageCost');
const registerEstimate = require('../../hosted/tools/estimateStorageCost');

const dataDir = path.join(__dirname, '..', '..', 'hosted', 'data');
const data = { pricing: loadJson(dataDir, 'pricing.json'), competitors: loadJson(dataDir, 'competitors.json') };

describe('estimate_storage_cost price math', () => {
    test.each([
        [1, 6, 12],
        [5, 30, 60],
        [0.5, 3, 6],
    ])('%s TB costs %s on the $6 plan and %s on the $12 plan', (terabytes, six, twelve) => {
        const result = estimate(data, terabytes, terabytes);
        expect(result.plans.six.monthlyUsd).toBe(six);
        expect(result.plans.twelve.monthlyUsd).toBe(twelve);
        expect(result.terabyteBasis).toBe('1 TB = 1024 GB');
    });

    test('matches the worked example in pricing.json', () => {
        const example = data.pricing.worked_example;
        const result = estimate(data, Number(example.customer_data_tb), 0);
        expect(result.plans.six.monthlyUsd).toBe(Number(example.monthly_cost_usd));
    });

    test('competitor storage uses 1024 GB per TB of the same load', () => {
        const result = estimate(data, 1, 0);
        const tigris = result.competitors.find((vendor) => vendor.name === 'Tigris');
        expect(tigris.storageUsd).toBe(20.48);
        const storj = result.competitors.find((vendor) => vendor.name === 'Storj');
        expect(storj.storageUsd).toBe(7.17);
    });

    test('egress follows each vendor\'s model', () => {
        const result = estimate(data, 1, 1);
        const aws = result.competitors.find((vendor) => vendor.name === 'Amazon S3 Standard');
        // 1024 GB downloaded, 100 GB free, 924 GB at 0.09.
        expect(aws.downloadsUsd).toBe(83.16);
        expect(result.competitors.find((vendor) => vendor.name === 'Tigris').downloadsUsd).toBe(0);
        expect(result.competitors.find((vendor) => vendor.name === 'Wasabi').note).toMatch(/limit or suspend/);
    });

    test('downloads above the $6 allowance are flagged, not silently priced at storage only', () => {
        const heavy = estimate(data, 2, 5);
        expect(heavy.plans.six.coversRequestedDownloads).toBe(false);
        expect(heavy.plans.six.downloadsOverAllowanceTb).toBe(3);
        expect(heavy.plans.twelve.coversRequestedDownloads).toBeUndefined();
        expect(heavy.notes[0]).toMatch(/above the \$6 plan/);
        const light = estimate(data, 2, 2);
        expect(light.plans.six.coversRequestedDownloads).toBe(true);
        expect(light.plans.six.downloadsOverAllowanceTb).toBeUndefined();
        expect(light.notes.some((note) => /above the \$6 plan/.test(note))).toBe(false);
    });

    test('the $6 plan allows downloads up to the data stored', () => {
        expect(estimate(data, 5, 5).plans.six.downloadAllowanceTb).toBe(5);
        expect(estimate(data, 5, 5).plans.twelve.downloadAllowanceTb).toBeNull();
    });
});

describe('estimate_storage_cost tool', () => {
    let handler;
    let config;
    beforeAll(() => {
        registerEstimate({ registerTool: (_name, cfg, fn) => { config = cfg; handler = fn; } });
    });

    test('carries a title and all three hints', () => {
        expect(config.title).toBeTruthy();
        expect(config.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false, title: config.title });
    });

    test('rejects zero, negative and absurd sizes through its schema', () => {
        const { terabytes } = config.inputSchema;
        expect(terabytes.safeParse(0).success).toBe(false);
        expect(terabytes.safeParse(-1).success).toBe(false);
        expect(terabytes.safeParse(1e9).success).toBe(false);
        expect(terabytes.safeParse(0.5).success).toBe(true);
    });

    test('defaults downloads to the amount stored and makes no network request', async () => {
        const originalFetch = global.fetch;
        global.fetch = () => { throw new Error('no network allowed'); };
        try {
            const result = await handler({ terabytes: 5 });
            const report = JSON.parse(result.content[0].text);
            expect(report.downloadTerabytesPerMonth).toBe(5);
            expect(report.plans.six.monthlyUsd).toBe(30);
        } finally {
            global.fetch = originalFetch;
        }
    });
});
