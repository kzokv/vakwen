import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./sync-linear-advisories.mjs', import.meta.url));
const runUrl = 'https://github.com/owner/repo/actions/runs/10';
const id = 'GHSA-1111-2222-3333';

function runSync(t, report, issue) {
  const directory = mkdtempSync(join(tmpdir(), 'vakwen-linear-advisory-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'report.json');
  writeFileSync(input, JSON.stringify(report));
  const preload = `
    globalThis.fetch = async (_, options) => {
      const { query, variables } = JSON.parse(options.body);
      if (query.includes('query AdvisoryIssues')) {
        const issue = ${JSON.stringify(issue ?? null)};
        return Response.json({ data: { issues: { nodes: issue ? [issue] : [], pageInfo: { hasNextPage: false } } } });
      }
      const mutation = query.match(/mutation (?:Create|Update|Restore)AdvisoryIssue/)[0];
      console.log(JSON.stringify({ mutation, variables }));
      return Response.json({ data: {
        issueCreate: { success: true }, issueUpdate: { success: true }, issueUnarchive: { success: true },
      } });
    };
  `;
  const result = spawnSync(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(preload)}`, script, input,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      LINEAR_ADVISORY_TOKEN: 'test-credential',
      LINEAR_ADVISORY_TEAM_ID: 'test-team',
      LINEAR_ADVISORY_OPEN_STATE_ID: 'open',
      LINEAR_ADVISORY_REVIEW_STATE_ID: 'review',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_RUN_ID: '10',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const blocking = {
  id, title: 'Advisory title', scope: 'production', blocking: true,
  production: ['node_modules/example (1.0.0)'],
};
const issue = {
  id: 'existing-issue',
  description: `vakwen-npm-advisory:${id}\n\n## Latest CI evidence\n\nOld evidence\n\n## Maintainer notes\n\nPreserve this note.`,
  state: { id: 'open', type: 'unstarted' },
};

test('creates a blocker issue once and reuses the same issue on later runs', (t) => {
  const report = { expired: [], findings: [blocking] };
  const [created] = runSync(t, report);
  assert.match(created.mutation, /CreateAdvisoryIssue/);
  assert.ok(created.variables.input.description.includes(runUrl));
  const [updated] = runSync(t, report, issue);
  assert.match(updated.mutation, /UpdateAdvisoryIssue/);
  assert.equal(updated.variables.id, issue.id);
  assert.match(updated.variables.input.description, /Preserve this note/);
});

test('marks a verified fix ready for maintainer review on a clean run', (t) => {
  const [updated] = runSync(t, { expired: [], findings: [] }, issue);
  assert.equal(updated.variables.input.stateId, 'review');
  assert.match(updated.variables.input.description, /Production advisory cleared/);
  assert.ok(updated.variables.input.description.includes(runUrl));
});

test('keeps approved exceptions open and restores a recurring archived issue', (t) => {
  const excepted = { ...blocking, blocking: false, exception: { deadline: '2026-12-20' } };
  const [restored, updated] = runSync(t, { expired: [], findings: [excepted] }, {
    ...issue, archivedAt: '2026-12-01', state: { id: 'closed', type: 'completed' },
  });
  assert.match(restored.mutation, /RestoreAdvisoryIssue/);
  assert.equal(updated.variables.input.stateId, 'open');
  assert.match(updated.variables.input.description, /Exception approved through/);
});
