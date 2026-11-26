import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describe as describeRun, githubContext, readInputs, runAction } from '../src/run.js';

const APP = 'app_0123456789abcdef';

const run = (state, extra = {}) => ({
  runId: 'run_1',
  appId: APP,
  appName: 'Acme Studio',
  state,
  counters: {
    documents: 0,
    frontier: { explored: 0, pending: 0, inProgress: 0, blocked: 0, failed: 0 },
  },
  ...extra,
});

const response = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  statusText: String(status),
  json: async () => body,
});

/** A fake API answering with `states` in turn, and the deps runAction needs. */
function harness({ inputs = {}, start, states = [], env = {} } = {}) {
  const calls = [];
  const outputs = {};
  const logs = [];
  let summary = '';
  let clock = 0;
  const queue = [...states];
  const deps = {
    env: {
      'INPUT_APP-ID': APP,
      'INPUT_API-KEY': 'tf_secret',
      ...Object.fromEntries(
        Object.entries(inputs).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v]),
      ),
      ...env,
    },
    pollMs: 10_000,
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body), auth: init.headers.authorization });
      if (url.endsWith(`/v1/apps/${APP}/runs`)) {
        return start ?? response(202, { ...run('queued'), url: 'https://app.trailframe.dev/runs/run_1' });
      }
      if (url.endsWith('/cancel')) return response(202, run('cancelled'));
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return typeof next === 'function' ? next() : response(200, next);
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    log: (line) => logs.push(line),
    setOutput: (name, value) => {
      outputs[name] = value;
    },
    appendSummary: (text) => {
      summary += text;
    },
  };
  return { deps, calls, outputs, logs, summary: () => summary };
}

describe('readInputs', () => {
  it('checks the App ID, key and choices', () => {
    assert.throws(() => readInputs({ 'INPUT_APP-ID': 'nope', 'INPUT_API-KEY': 'k' }), /app-id must be/);
    assert.throws(() => readInputs({ 'INPUT_APP-ID': APP }), /api-key is empty/);
    assert.throws(
      () => readInputs({ 'INPUT_APP-ID': APP, 'INPUT_API-KEY': 'k', 'INPUT_FAIL-ON': 'sometimes' }),
      /fail-on must be one of/,
    );
    assert.deepEqual(readInputs({ 'INPUT_APP-ID': APP, 'INPUT_API-KEY': 'k', 'INPUT_API-URL': 'https://x.test/' }), {
      appId: APP,
      apiKey: 'k',
      apiUrl: 'https://x.test',
      wait: true,
      timeoutMs: 30 * 60_000,
      failOn: 'failed',
      cancelOnTimeout: true,
    });
  });
});

describe('githubContext', () => {
  it('describes the workflow run without anything secret', () => {
    assert.deepEqual(
      githubContext({
        GITHUB_REPOSITORY: 'acme/studio',
        GITHUB_SHA: 'abc1234',
        GITHUB_REF: 'refs/heads/main',
        GITHUB_WORKFLOW: 'Docs',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_RUN_ID: '42',
        GITHUB_TOKEN: 'ghs_never',
      }),
      {
        repository: 'acme/studio',
        sha: 'abc1234',
        ref: 'refs/heads/main',
        workflow: 'Docs',
        runUrl: 'https://github.com/acme/studio/actions/runs/42',
      },
    );
    assert.equal(githubContext({}), undefined);
  });
});

describe('runAction', () => {
  it('starts the run as CI, follows it to the end and reports it', async () => {
    const h = harness({
      env: { GITHUB_REPOSITORY: 'acme/studio', GITHUB_RUN_ID: '42' },
      states: [
        run('exploring', { counters: { documents: 0, frontier: { explored: 5, pending: 3, inProgress: 0, blocked: 0, failed: 0 } } }),
        run('completed', { counters: { documents: 4, frontier: { explored: 12, pending: 0, inProgress: 0, blocked: 0, failed: 0 } }, documentsNeedingReview: 1 }),
      ],
    });
    const result = await runAction(h.deps);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(h.calls[0], {
      url: `https://api.trailframe.dev/v1/apps/${APP}/runs`,
      method: 'POST',
      body: {
        ci: true,
        github: { repository: 'acme/studio', runUrl: 'https://github.com/acme/studio/actions/runs/42' },
      },
      auth: 'Bearer tf_secret',
    });
    assert.ok(h.logs.includes('::add-mask::tf_secret'));
    assert.ok(h.logs.includes('Exploring · 5 screens captured · 3 queued'));
    assert.deepEqual(h.outputs, {
      'run-id': 'run_1',
      'run-url': 'https://app.trailframe.dev/runs/run_1',
      state: 'completed',
      articles: '4',
      flagged: '1',
    });
    assert.match(h.summary(), /\| Articles written \| 4 \|/);
    assert.match(h.summary(), /\[Review its drafts in Trailframe\]\(https:\/\/app\.trailframe\.dev\/runs\/run_1\)/);
  });

  it('fails as fail-on says', async () => {
    const outcome = async (state, failOn, extra) =>
      (await runAction(harness({ inputs: { 'fail-on': failOn }, states: [run(state, extra)] }).deps)).ok;
    assert.equal(await outcome('failed', 'failed'), false);
    assert.equal(await outcome('failed', 'never'), true);
    assert.equal(await outcome('partial', 'failed'), true);
    assert.equal(await outcome('partial', 'partial'), false);
    assert.equal(await outcome('completed', 'needs-review', { documentsNeedingReview: 2 }), false);
    assert.equal(await outcome('completed', 'needs-review', { documentsNeedingReview: 0 }), true);
  });

  it('cancels the run when the wait times out', async () => {
    const h = harness({ inputs: { 'timeout-minutes': '1' }, states: [run('exploring')] });
    const result = await runAction(h.deps);
    assert.equal(result.ok, false);
    assert.match(result.message, /didn’t finish within 1 minutes/);
    assert.equal(h.calls.at(-1).url, 'https://api.trailframe.dev/v1/runs/run_1/cancel');
  });

  it('can start the run without waiting', async () => {
    const h = harness({ inputs: { wait: 'false' } });
    assert.deepEqual(await runAction(h.deps), { ok: true });
    assert.equal(h.calls.length, 1);
    assert.equal(h.outputs.state, 'queued');
  });

  it('retries a flaky poll but never the start', async () => {
    let flaky = 2;
    const h = harness({
      states: [() => (flaky-- > 0 ? response(503, {}) : response(200, run('completed')))],
    });
    assert.deepEqual(await runAction(h.deps), { ok: true });

    const down = harness({ start: response(503, { error: 'busy' }) });
    await assert.rejects(runAction(down.deps), /answered 503/);
    assert.equal(down.calls.length, 1);
  });

  it('explains what to do when the run can’t start', async () => {
    const start = async (status, error) =>
      runAction(harness({ start: response(status, { error }) }).deps).catch((e) => e.message);
    assert.match(await start(401, 'x'), /didn’t accept the API key/);
    assert.match(await start(404, 'No such app'), /same workspace/);
    assert.match(
      await start(409, 'This app signs in with credentials that stay with your own runners'),
      /run the CLI or Docker image in your workflow instead/,
    );
  });
});

describe('describe', () => {
  it('says where a run is', () => {
    assert.equal(describeRun(run('queued')), 'Queued');
    assert.equal(
      describeRun(run('synthesizing', { counters: { documents: 2, frontier: { explored: 9, pending: 0, inProgress: 0, blocked: 0, failed: 0 } } })),
      'Writing articles · 9 screens captured · 2 articles',
    );
  });
});
