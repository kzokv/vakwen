import { spawnSync } from 'node:child_process';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import semver from 'semver';

const blockedSeverities = new Set(['high', 'critical']);
const advisoryIdPattern = /^GHSA-(?:[a-z0-9]{4}-){2}[a-z0-9]{4}$/i;
const npmOptions = { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 60_000 };

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const packageKey = (name, version) => `${name}@${version}`;

export function readRuntimeGraph(tree, cwd) {
  if (
    tree.problems?.length
    || !tree.dependencies?.['@vakwen/api']
    || !tree.dependencies?.['@vakwen/web']
  ) {
    throw new Error('The npm production graph must include both deployed workspaces');
  }
  const paths = new Set();
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (node.path) paths.add(relative(cwd, node.path));
    pending.push(...Object.values(node.dependencies ?? {}));
  }
  return paths;
}

export function classifyFindings(audit, lock, graph, inventory) {
  const deployed = new Map();
  for (const [image, packages] of Object.entries(inventory)) {
    for (const pkg of packages) {
      const key = packageKey(pkg.name, pkg.version);
      const locations = deployed.get(key) ?? [];
      locations.push(`${image}:${pkg.path}`);
      deployed.set(key, locations);
    }
  }

  const findings = new Map();
  for (const [name, entry] of Object.entries(audit.vulnerabilities)) {
    for (const detail of entry.via.filter((item) => typeof item === 'object')) {
      if (!blockedSeverities.has(detail.severity)) continue;
      const id = detail.url?.match(/GHSA-(?:[a-z0-9]{4}-){2}[a-z0-9]{4}/i)?.[0]
        ?? `npm:${detail.source}`;
      const matches = entry.nodes.filter((path) => {
        const node = lock.packages[path];
        return !node?.version || !semver.validRange(detail.range) || semver.satisfies(node.version, detail.range);
      });
      if (!matches.length) continue;

      const finding = findings.get(id) ?? {
        id, title: detail.title, url: detail.url, severity: detail.severity,
        production: new Set(), unknown: new Set(), tooling: new Set(),
      };
      if (detail.severity === 'critical') finding.severity = 'critical';
      for (const path of matches) {
        const node = lock.packages[path];
        const version = node?.version;
        const key = packageKey(node?.name ?? name, version);
        const deployedPaths = deployed.get(key);
        const label = `${path} (${version ?? 'unresolved'})`;
        if (!version || !semver.validRange(detail.range)) {
          finding.unknown.add(label);
        } else if (deployedPaths?.length) {
          for (const location of deployedPaths) finding.production.add(`${label} → ${location}`);
        } else if (graph.has(path)) {
          finding.production.add(label);
        } else if (Object.keys(inventory).length < 2) {
          finding.unknown.add(label);
        } else {
          finding.tooling.add(label);
        }
      }
      findings.set(id, finding);
    }
  }
  return [...findings.values()].map(({ production, unknown, tooling, ...item }) => ({
    ...item, production: [...production].sort(), unknown: [...unknown].sort(), tooling: [...tooling].sort(),
  })).sort((a, b) => a.id.localeCompare(b.id));
}

function validateExceptions(exceptions) {
  const seen = new Set();
  for (const item of exceptions) {
    const { id, deploymentImpact, owner, deadline, approvalCommentId } = item;
    if (
      !(advisoryIdPattern.test(id) || /^npm:[0-9]+$/.test(id))
      || seen.has(id) || typeof deploymentImpact !== 'string' || !deploymentImpact.trim()
      || typeof owner !== 'string' || !owner.trim()
      || !/^\d{4}-\d{2}-\d{2}$/.test(deadline) || !Number.isFinite(Date.parse(deadline))
      || new Date(deadline).toISOString().slice(0, 10) !== deadline
      || !/^\d+$/.test(String(approvalCommentId))
    ) {
      throw new Error(`Invalid or duplicate advisory exception: ${id}`);
    }
    seen.add(id);
  }
}

export function applyPolicy(findings, exceptions, today) {
  validateExceptions(exceptions);
  const active = new Map(exceptions.filter((item) => item.deadline >= today).map((item) => [item.id, item]));
  return {
    expired: exceptions.filter((item) => item.deadline < today),
    findings: findings.map((finding) => {
      const scope = finding.production.length ? 'production' : finding.unknown.length ? 'unknown' : 'tooling';
      const exception = scope !== 'tooling' ? active.get(finding.id) : undefined;
      return { ...finding, scope, exception, blocking: scope !== 'tooling' && !exception };
    }),
  };
}

async function verifyApprovals(exceptions) {
  for (const item of exceptions) {
    const { id, deadline, approvalCommentId } = item;
    const repository = process.env.GITHUB_REPOSITORY ?? 'kzokv/vakwen';
    const response = await fetch(`https://api.github.com/repos/${repository}/issues/comments/${approvalCommentId}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Exception approval lookup failed for ${id}: HTTP ${response.status}`);
    const comment = await response.json();
    if (comment.user?.login !== 'kzokv' || !comment.body?.split(/\r?\n/).includes(`Approve npm advisory ${id} through ${deadline}`)) {
      throw new Error(`Missing recorded @kzokv approval for ${id} through ${deadline}`);
    }
  }
}

async function fetchNpmAudit() {
  const args = [
    'audit', '--json', '--package-lock-only', '--ignore-scripts',
    '--registry=https://registry.npmjs.org', '--fetch-retries=0', '--fetch-timeout=20000',
  ];
  for (const attempt of [1, 2, 3]) {
    const result = spawnSync('npm', args, npmOptions);
    let payload;
    try {
      payload = JSON.parse(result.stdout);
    } catch {
      // An absent or invalid payload is never treated as a clean audit.
    }
    if (!payload?.error && payload?.metadata?.vulnerabilities && payload.vulnerabilities) return payload;
    if (attempt < 3) await delay(attempt * 1_000);
  }
  return undefined;
}

function renderReport(report) {
  const lines = ['## npm advisory report', ''];
  for (const [scope, heading] of [
    ['production', 'Production exposure'],
    ['unknown', 'Deployment scope unknown'],
    ['tooling', 'Test and build tooling'],
  ]) {
    const items = report.findings.filter((item) => item.scope === scope || (scope === 'unknown' && item.unknown.length));
    lines.push(`### ${heading}`, '');
    for (const item of items) {
      const status = item.exception ? `excepted through ${item.exception.deadline}` : item.blocking ? 'blocking' : 'report only';
      lines.push(`- ${item.id} (${item.severity}, ${status})`);
      for (const path of item[scope]) lines.push(`  - ${path}`);
    }
    if (!items.length) lines.push('None.');
    lines.push('');
  }
  for (const item of report.expired) lines.push(`- Expired exception ${item.id} (${item.deadline})`);
  return `${lines.join('\n')}\n`;
}

async function main() {
  const [apiInventory, webInventory, output = 'production-advisories.json'] = process.argv.slice(2);
  const inventory = {};
  for (const [name, path] of [['api', apiInventory], ['web', webInventory]]) {
    if (path) {
      const packages = await readJson(path);
      if (!Array.isArray(packages) || !packages.length) throw new Error(`Incomplete ${name} runtime inventory`);
      inventory[name] = packages;
    }
  }
  const graphCommand = spawnSync('npm', [
    'ls', '--all', '--json', '--long', '--omit=dev', '--package-lock-only', '-w', 'apps/api', '-w', 'apps/web',
  ], npmOptions);
  if (graphCommand.status !== 0) throw new Error('Unable to resolve the production workspace graph');
  const graph = readRuntimeGraph(JSON.parse(graphCommand.stdout), process.cwd());
  const [lock, exceptions] = await Promise.all([
    readJson('package-lock.json'), readJson('scripts/security/advisory-exceptions.json'),
  ]);
  validateExceptions(exceptions);
  await verifyApprovals(exceptions);

  const audit = await fetchNpmAudit();
  if (!audit) {
    console.error('npm advisory registry unavailable after three attempts');
    process.exitCode = 2;
    return;
  }
  const report = applyPolicy(classifyFindings(audit, lock, graph, inventory), exceptions, new Date().toISOString().slice(0, 10));
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  const summary = renderReport(report);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  if (report.expired.length || report.findings.some((item) => item.blocking)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(`Advisory check could not verify policy inputs: ${error.message}`);
    process.exitCode = 3;
  }
}
