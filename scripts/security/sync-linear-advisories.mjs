import { readFile } from 'node:fs/promises';

const {
  LINEAR_ADVISORY_TOKEN, LINEAR_ADVISORY_TEAM_ID,
  LINEAR_ADVISORY_OPEN_STATE_ID, LINEAR_ADVISORY_REVIEW_STATE_ID,
} = process.env;
const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
const ownerMarker = 'vakwen-npm-advisory:';
const evidenceHeading = '## Latest CI evidence';
const evidenceEnd = '## Maintainer notes';
const runUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;

async function linear(query, variables) {
  const response = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { Authorization: LINEAR_ADVISORY_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Linear request failed (HTTP ${response.status})`);
  const result = await response.json();
  if (result.errors || !result.data) throw new Error('Linear rejected the advisory sync request');
  return result.data;
}

async function readTrackedIssues() {
  const tracked = new Map();
  let after = null;
  do {
    const { issues } = await linear(`
      query AdvisoryIssues($team: ID!, $marker: String!, $after: String) {
        issues(first: 50, after: $after, includeArchived: true, filter: {
          team: { id: { eq: $team } }, description: { contains: $marker }
        }) {
          nodes { id description archivedAt state { id type } }
          pageInfo { hasNextPage endCursor }
        }
      }
    `, { team: LINEAR_ADVISORY_TEAM_ID, marker: ownerMarker, after });
    for (const issue of issues.nodes) {
      const marker = issue.description?.split('\n').find((line) => line.startsWith(ownerMarker));
      if (!marker) continue;
      const id = marker.slice(ownerMarker.length);
      if (tracked.has(id)) throw new Error(`More than one Linear issue tracks ${id}`);
      tracked.set(id, issue);
    }
    after = issues.pageInfo.hasNextPage ? issues.pageInfo.endCursor : null;
  } while (after);
  return tracked;
}

async function createIssue(title, description) {
  const { issueCreate } = await linear(`
    mutation CreateAdvisoryIssue($input: IssueCreateInput!) {
      issueCreate(input: $input) { success }
    }
  `, { input: { teamId: LINEAR_ADVISORY_TEAM_ID, title, description, stateId: LINEAR_ADVISORY_OPEN_STATE_ID } });
  if (!issueCreate.success) throw new Error('Linear advisory issue creation failed');
}

async function restoreIssue(id) {
  const { issueUnarchive } = await linear(`
    mutation RestoreAdvisoryIssue($id: String!) {
      issueUnarchive(id: $id) { success }
    }
  `, { id });
  if (!issueUnarchive.success) throw new Error('Linear advisory issue restore failed');
}

async function updateIssue(id, input) {
  const { issueUpdate } = await linear(`
    mutation UpdateAdvisoryIssue($id: String!, $input: IssueUpdateInput!) {
      issueUpdate(id: $id, input: $input) { success }
    }
  `, { id, input });
  if (!issueUpdate.success) throw new Error('Linear advisory issue update failed');
}

function findingDescription(id, finding, expired) {
  const status = expired ? `Exception expired on ${expired.deadline}` : finding.scope;
  const lines = [
    `${ownerMarker}${id}`, '', evidenceHeading, '', `Deployment scope/status: ${status}`,
    `Latest [dev advisory run](${runUrl}).`,
  ];
  for (const path of [...(finding?.production ?? []), ...(finding?.unknown ?? [])]) {
    lines.push(`- \`${path}\``);
  }
  if (finding?.exception) lines.push(`Exception approved through ${finding.exception.deadline}.`);
  if (finding?.url) lines.push(`[Advisory](${finding.url})`);
  return lines.join('\n');
}

async function main() {
  if (
    !LINEAR_ADVISORY_TOKEN || !LINEAR_ADVISORY_TEAM_ID
    || !LINEAR_ADVISORY_OPEN_STATE_ID || !LINEAR_ADVISORY_REVIEW_STATE_ID
    || LINEAR_ADVISORY_OPEN_STATE_ID === LINEAR_ADVISORY_REVIEW_STATE_ID
  ) {
    throw new Error('Configure the advisory Linear credential, team ID, and distinct open and review state IDs');
  }
  const report = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const findings = new Map(report.findings.map((item) => [item.id, item]));
  const expired = new Map(report.expired.map((item) => [item.id, item]));
  const tracked = await readTrackedIssues();
  const policyPassed = !report.expired.length && !report.findings.some((item) => item.blocking);

  for (const id of new Set([...findings.keys(), ...expired.keys(), ...tracked.keys()])) {
    const finding = findings.get(id);
    const issue = tracked.get(id);
    const expiredException = expired.get(id);
    if (finding?.blocking || expiredException || finding?.exception) {
      const evidence = findingDescription(id, finding, expiredException);
      const notes = issue?.description.split(evidenceEnd)[1]?.trim();
      const description = `${evidence}\n\n${evidenceEnd}\n\n${notes ?? ''}`.trimEnd();
      if (!issue) {
        const title = `${id}: ${finding?.title ?? 'Expired production advisory exception'}`;
        await createIssue(title.slice(0, 250), description);
      } else {
        if (issue.archivedAt) await restoreIssue(issue.id);
        const reopen = issue.archivedAt || ['completed', 'canceled'].includes(issue.state.type)
          || issue.state.id === LINEAR_ADVISORY_REVIEW_STATE_ID;
        if (issue.description !== description || reopen) {
          await updateIssue(issue.id, { description, ...(reopen ? { stateId: LINEAR_ADVISORY_OPEN_STATE_ID } : {}) });
        }
      }
    } else if (
      issue && !issue.archivedAt && policyPassed && !['completed', 'canceled'].includes(issue.state.type)
      && issue.state.id !== LINEAR_ADVISORY_REVIEW_STATE_ID
    ) {
      const [evidence, notes] = issue.description.split(evidenceEnd);
      const description = [
        evidence.trimEnd(), `Production advisory cleared in [dev advisory run](${runUrl}).`,
        evidenceEnd, notes?.trim() ?? '',
      ].join('\n\n').trimEnd();
      await updateIssue(issue.id, { description, stateId: LINEAR_ADVISORY_REVIEW_STATE_ID });
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(`Linear advisory sync failed: ${error.message}`);
  process.exitCode = 1;
}
