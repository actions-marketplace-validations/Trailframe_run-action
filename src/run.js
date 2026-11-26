// Runs a saved Trailframe App in Trailframe's cloud and follows it to the end.
// No dependencies: inputs come from INPUT_* variables, outputs and the job summary go to
// the files GitHub names in GITHUB_OUTPUT and GITHUB_STEP_SUMMARY.

export const TERMINAL = ['completed', 'partial', 'failed', 'cancelled'];
export const FAIL_ON = ['failed', 'partial', 'needs-review', 'never'];
const USER_AGENT = 'trailframe-run-action/1';

/** A failure the step reports as-is. */
export class ActionError extends Error {}

/** Reads the action's inputs (INPUT_APP-ID, …), checked. */
export function readInputs(env) {
  const input = (name, fallback = '') =>
    (env[`INPUT_${name.toUpperCase()}`] ?? fallback).trim();
  const appId = input('app-id');
  const apiKey = input('api-key');
  if (!/^app_[a-f0-9]{16}$/.test(appId)) {
    throw new ActionError(
      `app-id must be an App ID like app_0123456789abcdef (from the app's page in Trailframe), got "${appId}"`,
    );
  }
  if (!apiKey) {
    throw new ActionError(
      'api-key is empty. Create a key under Settings → API keys in Trailframe and pass it from a secret: api-key: ${{ secrets.TRAILFRAME_API_KEY }}',
    );
  }
  const apiUrl = input('api-url', 'https://api.trailframe.dev').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(apiUrl)) {
    throw new ActionError(`api-url must be a URL, got "${apiUrl}"`);
  }
  const failOn = input('fail-on', 'failed');
  if (!FAIL_ON.includes(failOn)) {
    throw new ActionError(`fail-on must be one of ${FAIL_ON.join(', ')}`);
  }
  const minutes = Number(input('timeout-minutes', '30'));
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new ActionError('timeout-minutes must be a positive number');
  }
  const flag = (name, fallback) => {
    const value = input(name, fallback).toLowerCase();
    if (value !== 'true' && value !== 'false') {
      throw new ActionError(`${name} must be true or false`);
    }
    return value === 'true';
  };
  return {
    appId,
    apiKey,
    apiUrl,
    wait: flag('wait', 'true'),
    timeoutMs: minutes * 60_000,
    failOn,
    cancelOnTimeout: flag('cancel-on-timeout', 'true'),
  };
}

/** The workflow run this is part of, from GitHub's default variables (nothing secret). */
export function githubContext(env) {
  if (!env.GITHUB_REPOSITORY) return undefined;
  const server = env.GITHUB_SERVER_URL ?? 'https://github.com';
  return {
    repository: env.GITHUB_REPOSITORY,
    ...(env.GITHUB_SHA && { sha: env.GITHUB_SHA }),
    ...(env.GITHUB_REF && { ref: env.GITHUB_REF }),
    ...(env.GITHUB_WORKFLOW && { workflow: env.GITHUB_WORKFLOW.slice(0, 200) }),
    ...(env.GITHUB_RUN_ID &&
      server.startsWith('https://') && {
        runUrl: `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
      }),
  };
}

/** What went wrong, in terms of what to do about it. */
function explain(status, message, appId) {
  switch (status) {
    case 401:
      return 'Trailframe didn’t accept the API key. Check the secret, or create a new key under Settings → API keys.';
    case 403:
      return `This key can’t run apps: ${message}`;
    case 404:
      return `No app ${appId} in the workspace this API key belongs to. Check the App ID on the app’s page, and that the key comes from the same workspace.`;
    case 409:
      return `${message}. Trailframe’s cloud can only run apps without sign-in; for this app, run the CLI or Docker image in your workflow instead (Set up CI on the app’s page).`;
    case 402:
    case 429:
      return `Trailframe can’t start another run right now: ${message}`;
    default:
      return `Trailframe answered ${status}: ${message}`;
  }
}

/** Calls the API, retrying network errors and 5xx a few times. */
export async function call(deps, inputs, path, { method = 'GET', body, retries = 4 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await deps.fetch(`${inputs.apiUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${inputs.apiKey}`,
          'user-agent': USER_AGENT,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    } catch (error) {
      if (attempt < retries) {
        await deps.sleep(2 ** attempt * 1000);
        continue;
      }
      throw new ActionError(
        `Can’t reach Trailframe at ${inputs.apiUrl}: ${error?.message ?? error}`,
      );
    }
    if (response.status >= 500 && attempt < retries) {
      await deps.sleep(2 ** attempt * 1000);
      continue;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(
        new ActionError(explain(response.status, data.error ?? response.statusText, inputs.appId)),
        { status: response.status },
      );
    }
    return data;
  }
}

/** "Exploring · 38 screens captured · 12 queued". */
export function describe(run) {
  const labels = {
    queued: 'Queued',
    authenticating: 'Signing in',
    exploring: 'Exploring',
    synthesizing: 'Writing articles',
    verifying: 'Verifying',
    completed: 'Completed',
    partial: 'Stopped early',
    failed: 'Failed',
    cancelled: 'Cancelled',
  };
  const parts = [labels[run.state] ?? run.state];
  const f = run.counters?.frontier;
  if (f && run.state !== 'queued') {
    parts.push(`${f.explored} screen${f.explored === 1 ? '' : 's'} captured`);
    const queued = f.pending + f.inProgress;
    if (run.state === 'exploring' && queued) parts.push(`${queued} queued`);
  }
  if (run.counters?.documents) {
    parts.push(`${run.counters.documents} article${run.counters.documents === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}

/** Whether the run's outcome fails the step, for `fail-on`. */
export function failure(run, failOn) {
  if (failOn === 'never') return undefined;
  if (run.state === 'failed') {
    return `The run failed: ${run.error?.message ?? 'see the run in Trailframe'}`;
  }
  if (run.state === 'cancelled') return 'The run was cancelled.';
  if (run.state === 'partial' && failOn !== 'failed') {
    return 'The run stopped early, at one of its limits.';
  }
  if (failOn === 'needs-review' && (run.documentsNeedingReview ?? 0) > 0) {
    return `${run.documentsNeedingReview} article(s) were flagged for review.`;
  }
  return undefined;
}

function summary(run, url) {
  const rows = [
    ['Run', `[${run.runId}](${url})`],
    ['App', run.appName ?? run.appId ?? ''],
    ['Status', describe(run)],
    ['Articles written', String(run.counters?.documents ?? 0)],
    ['Flagged for review', String(run.documentsNeedingReview ?? 0)],
  ];
  return [
    '### Trailframe run',
    '',
    '| | |',
    '| --- | --- |',
    ...rows.map(([k, v]) => `| ${k} | ${String(v).replace(/\|/g, '\\|')} |`),
    '',
    `[Review its drafts in Trailframe](${url})`,
    '',
  ].join('\n');
}

/**
 * Starts the run, then (unless `wait` is false) follows it until it finishes or the
 * timeout passes. Returns the step's outcome; never throws for the run's own result.
 */
export async function runAction(deps) {
  const { env, log, setOutput, appendSummary, now, sleep } = deps;
  const inputs = readInputs(env);
  log(`::add-mask::${inputs.apiKey}`);

  const github = githubContext(env);
  const started = await call(deps, inputs, `/v1/apps/${inputs.appId}/runs`, {
    method: 'POST',
    body: { ci: true, ...(github && { github }) },
    retries: 0, // a retried POST could start two runs
  });
  const runId = started.runId;
  const url = started.url ?? `${inputs.apiUrl}/v1/runs/${runId}`;
  setOutput('run-id', runId);
  setOutput('run-url', url);
  log(`Started ${runId}${started.appName ? ` for ${started.appName}` : ''}: ${url}`);

  if (!inputs.wait) {
    setOutput('state', started.state);
    appendSummary(summary(started, url));
    return { ok: true };
  }

  let cancelled = false;
  const cancel = async (why) => {
    if (cancelled || !inputs.cancelOnTimeout) return;
    cancelled = true;
    log(`${why} Cancelling ${runId} in Trailframe.`);
    try {
      await call(deps, inputs, `/v1/runs/${runId}/cancel`, { method: 'POST', body: {}, retries: 1 });
    } catch (error) {
      log(`::warning::Couldn’t cancel ${runId}: ${error.message}`);
    }
  };
  deps.onStop?.(() => cancel('The workflow was cancelled.'));

  const deadline = now() + inputs.timeoutMs;
  let run = started;
  let last = '';
  while (!TERMINAL.includes(run.state)) {
    if (now() >= deadline) {
      await cancel(`Timed out after ${inputs.timeoutMs / 60_000} minutes.`);
      setOutput('state', run.state);
      appendSummary(summary(run, url));
      return {
        ok: false,
        message: `The run didn’t finish within ${inputs.timeoutMs / 60_000} minutes (it was ${describe(run)}).`,
      };
    }
    await sleep(deps.pollMs ?? 10_000);
    run = await call(deps, inputs, `/v1/runs/${runId}`);
    const line = describe(run);
    if (line !== last) log(line);
    last = line;
  }

  setOutput('state', run.state);
  setOutput('articles', String(run.counters?.documents ?? 0));
  setOutput('flagged', String(run.documentsNeedingReview ?? 0));
  appendSummary(summary(run, url));
  const failed = failure(run, inputs.failOn);
  return failed ? { ok: false, message: failed } : { ok: true };
}
