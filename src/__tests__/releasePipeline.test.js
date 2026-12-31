'use strict';

/**
 * releasePipeline.test.js — the order of a release, and what starts, waits for and may
 * write in each part of it: the GitLab pipeline and the two GitHub workflows.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

describe('the GitLab pipeline', () => {
    const text = read('.gitlab-ci.yml');
    const pipeline = yaml.load(text);
    const jobs = Object.fromEntries(Object.entries(pipeline).filter(([name, value]) => value.script && !name.startsWith('.')));
    const waitsFor = (job) => (jobs[job].needs || []).map((need) => need.job || need).sort();
    const script = (job) => jobs[job].script.flat(Infinity).join('\n');

    test.each([
        ['publish', ['bundle', 'test']],
        ['mcp-registry', ['publish']],
        ['release', ['bundle', 'mcp-registry', 'publish']],
        ['github-release', ['release']],
        ['connector-registry', ['release']],
    ])('%s waits for %j', (job, before) => {
        expect(waitsFor(job)).toEqual(before);
    });

    test('the six release jobs run on version tags only', () => {
        const releaseJobs = Object.keys(jobs).filter((job) => job !== 'test');

        expect(releaseJobs.sort()).toEqual(['bundle', 'connector-registry', 'github-release', 'mcp-registry', 'publish', 'release']);
        for (const job of releaseJobs) {
            expect(jobs[job].rules.map((rule) => rule.if)).toEqual(['$CI_COMMIT_TAG =~ /^v\\d+\\.\\d+\\.\\d+$/']);
        }
    });

    test('the connector is listed by hand, and neither a job nor the pipeline waits for it', () => {
        expect(jobs['connector-registry'].rules[0]).toMatchObject({ when: 'manual', allow_failure: true });
        expect(Object.keys(jobs).filter((job) => waitsFor(job).includes('connector-registry'))).toEqual([]);
    });

    test('bundle hands on its job id, and its file never expires', () => {
        const { artifacts } = jobs.bundle;

        expect(script('bundle')).toContain(`echo "BUNDLE_JOB_ID=\${CI_JOB_ID}" > ${artifacts.reports.dotenv}`);
        expect(artifacts.paths).toEqual(['relayer-mcp-*.mcpb']);
        expect(artifacts.expire_in).toBe('never');
    });

    test('release is made by the script, which can run again', () => {
        expect(script('release')).toContain('node ci/gitlabRelease.js "${CI_COMMIT_TAG}"');
        expect(Object.keys(jobs).filter((job) => jobs[job].release)).toEqual([]);
    });

    test('no address of the file goes by tag: GitLab serves those only after the whole pipeline has passed', () => {
        const files = ['.gitlab-ci.yml', ...fs.readdirSync(path.join(ROOT, 'ci')).map((name) => `ci/${name}`)];

        expect(files).toContain('ci/gitlabRelease.js');
        expect(files.filter((file) => read(file).includes('jobs/artifacts/'))).toEqual([]);
    });
});

describe('the GitHub workflows', () => {
    const DIR = '.github/workflows';
    const load = (file) => yaml.load(read(`${DIR}/${file}`));
    const steps = (workflow) => Object.values(workflow.jobs).flatMap((job) => job.steps);

    test('the GitHub Release starts with a version tag or by hand, and may write the repo\'s contents only', () => {
        const workflow = load('github-release.yml');

        expect(workflow.on).toEqual({
            push: { tags: ['v*.*.*'] },
            workflow_dispatch: { inputs: { tag: expect.objectContaining({ required: true }) } },
        });
        expect(workflow.permissions).toEqual({ contents: 'write' });
        expect(Object.values(workflow.jobs).filter((job) => job.permissions)).toEqual([]);
    });

    test('its script gives up before GitHub ends the job', () => {
        const { jobs } = load('github-release.yml');
        const making = jobs.release.steps.find((step) => /ci\/githubRelease\.js/.test(step.run));

        expect(jobs.release['timeout-minutes']).toBe(350);
        expect(making.env.WAIT_MINUTES).toBe('330');
    });

    test('one run per tag, whichever way it started, and none is broken off', () => {
        const { concurrency, jobs } = load('github-release.yml');
        const tag = '${{ inputs.tag || github.ref_name }}';
        const making = jobs.release.steps.find((step) => /ci\/githubRelease\.js/.test(step.run));

        expect(concurrency).toEqual({ group: `github-release-${tag}`, 'cancel-in-progress': false });
        expect(making.env.TAG).toBe(tag);
        expect(jobs.release.steps[0].with.ref).toBe(`refs/tags/${tag}`);
    });

    test('the Mac and Windows check runs for main and by hand, on three machines, and may only read', () => {
        const workflow = load('mac-windows.yml');

        expect(workflow.on).toEqual({ push: { branches: ['main'] }, workflow_dispatch: null });
        expect(workflow.permissions).toEqual({ contents: 'read' });
        expect(Object.values(workflow.jobs).filter((job) => job.permissions)).toEqual([]);
        const [job] = Object.values(workflow.jobs);
        expect(job['runs-on']).toBe('${{ matrix.machine }}');
        expect(job.strategy.matrix.machine).toEqual(['windows-latest', 'macos-15', 'macos-15-intel']);
        expect(steps(workflow).map((step) => step.run)).toContain('node ci/proveInstall.js');
    });

    test.each(['github-release.yml', 'mac-windows.yml'])('%s names no stored secret, publishes nothing to npm and pins every action to a commit', (file) => {
        const text = read(`${DIR}/${file}`);

        expect(text).not.toMatch(/secrets\b/i);
        expect(text).not.toMatch(/npm\s+publish/);
        const actions = steps(load(file)).map((step) => step.uses).filter(Boolean);
        expect(actions.length).toBeGreaterThan(0);
        for (const action of actions) expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    });
});
