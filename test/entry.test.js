import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';

/** Runs src/index.js the way the Actions runner does, against a fake Trailframe API. */
it('runs as an action: outputs, summary and exit code', async () => {
  const seen = [];
  let polls = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/v1/apps/app_0123456789abcdef/runs') {
      return send(202, { runId: 'run_9', state: 'queued', url: 'https://app.test/runs/run_9' });
    }
    polls += 1;
    return send(200, {
      runId: 'run_9',
      state: polls < 2 ? 'exploring' : 'completed',
      counters: { documents: 3, frontier: { explored: 7, pending: 0, inProgress: 0, blocked: 0, failed: 0 } },
      documentsNeedingReview: 0,
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const dir = mkdtempSync(join(tmpdir(), 'run-action-'));
  const output = join(dir, 'output');
  const summary = join(dir, 'summary');
  writeFileSync(output, '');
  writeFileSync(summary, '');

  const child = spawn(process.execPath, ['src/index.js'], {
    env: {
      PATH: process.env.PATH,
      'INPUT_APP-ID': 'app_0123456789abcdef',
      'INPUT_API-KEY': 'tf_key',
      'INPUT_API-URL': `http://127.0.0.1:${port}`,
      INPUT_WAIT: 'true',
      'INPUT_TIMEOUT-MINUTES': '1',
      'INPUT_FAIL-ON': 'failed',
      'INPUT_CANCEL-ON-TIMEOUT': 'true',
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_REPOSITORY: 'acme/studio',
      TRAILFRAME_POLL_MS: '10',
    },
  });
  let stdout = '';
  child.stdout.on('data', (d) => (stdout += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  server.close();

  assert.equal(code, 0, stdout);
  assert.match(stdout, /::add-mask::tf_key/);
  assert.match(stdout, /Completed · 7 screens captured · 3 articles/);
  assert.equal(seen[0].auth, 'Bearer tf_key');
  assert.deepEqual(JSON.parse(seen[0].body), { ci: true, github: { repository: 'acme/studio' } });
  const outputs = readFileSync(output, 'utf-8');
  assert.match(outputs, /^run-id<<ghadelimiter_.+\nrun_9\n/m);
  assert.match(outputs, /state<<ghadelimiter_.+\ncompleted\n/);
  assert.match(outputs, /articles<<ghadelimiter_.+\n3\n/);
  assert.match(readFileSync(summary, 'utf-8'), /### Trailframe run/);
});
