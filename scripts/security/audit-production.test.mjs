import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { classifyFindings, applyPolicy, readRuntimeGraph } from './audit-production.mjs';

const id = 'GHSA-1111-2222-3333';
const name = 'example-dependency';
const rootPath = `node_modules/${name}`;
const testPath = `libs/test-framework/node_modules/${name}`;
const finding = (severity = 'high', range = '<2.0.0') => ({
  vulnerabilities: {
    [name]: {
      nodes: [rootPath, testPath],
      via: [{ severity, range, url: `https://github.com/advisories/${id}`, title: 'Example' }],
    },
  },
});
const lock = (runtimeVersion, toolingVersion) => ({
  packages: {
    [rootPath]: { version: runtimeVersion },
    [testPath]: { version: toolingVersion },
  },
});
const inventory = { api: [], web: [] };

test('matches advisory ranges against each resolved instance before assigning deployment scope', () => {
  const [result] = classifyFindings(finding(), lock('2.0.0', '1.1.1'), new Set([rootPath]), inventory);
  assert.deepEqual(result.production, []);
  assert.deepEqual(result.tooling, [`${testPath} (1.1.1)`]);
  assert.equal(applyPolicy([result], [], '2026-12-13').findings[0].blocking, false);
});

test('detects traced production packages even when they fall outside the manifest runtime graph', () => {
  const [result] = classifyFindings(finding(), lock('2.0.0', '1.1.1'), new Set(), {
    ...inventory, web: [{ name, version: '1.1.1', path: 'node_modules/example-dependency/package.json' }],
  });
  assert.deepEqual(result.production, [`${testPath} (1.1.1) → web:node_modules/example-dependency/package.json`]);
  assert.equal(applyPolicy([result], [], '2026-12-13').findings[0].scope, 'production');
});

test('blocks findings with missing runtime evidence or unresolved locked versions', () => {
  const [result] = classifyFindings(finding('critical'), lock('2.0.0', undefined), new Set(), {});
  const report = applyPolicy([result], [], '2026-12-13');
  assert.equal(report.findings[0].scope, 'unknown');
  assert.equal(report.findings[0].blocking, true);
});

test('applies exceptions to just the approved advisory and reports expiry separately', () => {
  const [result] = classifyFindings(finding(), lock('1.0.0', '1.1.1'), new Set([rootPath]), inventory);
  const exception = { id, owner: 'maintainer', deploymentImpact: 'Runtime graph', approvalCommentId: 42, deadline: '2026-12-13' };
  const active = applyPolicy([result], [exception], '2026-12-13');
  assert.equal(active.findings[0].blocking, false);
  const expired = applyPolicy([result], [exception], '2026-12-14');
  assert.equal(expired.findings[0].blocking, true);
  assert.deepEqual(expired.expired, [exception]);
  assert.throws(() => applyPolicy([], [exception, exception], '2026-12-13'), /duplicate/);
});

test('rejects an incomplete npm runtime graph', () => {
  assert.throws(() => readRuntimeGraph({ dependencies: { '@vakwen/api': {} } }, '/app'), /both deployed workspaces/);
});

test('retries a registry failure three times and exits without advisory evidence', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'vakwen-advisory-retry-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const attempts = join(directory, 'attempts');
  const report = join(directory, 'report.json');
  writeFileSync(join(directory, 'npm'), `#!${process.execPath}
const { appendFileSync } = require('node:fs');
if (process.argv[2] === 'ls') {
  console.log(JSON.stringify({ dependencies: { '@vakwen/api': {}, '@vakwen/web': {} } }));
} else {
  appendFileSync(process.env.AUDIT_ATTEMPTS, '1');
  console.log(JSON.stringify({ error: { code: 'ECONNRESET' } }));
  process.exitCode = 1;
}
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ['scripts/security/audit-production.mjs', '', '', report], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, AUDIT_ATTEMPTS: attempts },
    timeout: 15_000,
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /registry unavailable after three attempts/);
  assert.equal(readFileSync(attempts, 'utf8'), '111');
  assert.equal(existsSync(report), false);
});
