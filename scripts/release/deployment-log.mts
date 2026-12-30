import { z } from "zod";

const timestamp = z.iso.datetime().transform(value => Date.parse(value));
const success = { status: z.literal("completed"), conclusion: z.literal("success") };
const windowFields = { started_at: timestamp, completed_at: timestamp };
const remoteStep = "Run remote deploy";
const jobName = "deploy / deploy";
const marker = "== Deploy complete ==";

function remoteWindow(metadata: unknown, jobs: unknown) {
  const run = z.object({
    repository: z.object({ full_name: z.literal("kzokv/vakwen") }),
    id: z.number().int().positive(), run_attempt: z.number().int().positive(),
    run_started_at: timestamp, updated_at: timestamp,
  }).parse(metadata);
  const page = z.object({
    total_count: z.number(), jobs: z.array(z.looseObject({ name: z.string() })),
  }).parse(jobs);
  const candidates = page.jobs.filter(job => job.name === jobName);
  if (page.total_count !== page.jobs.length || candidates.length !== 1) throw Error("Missing or ambiguous deploy job");
  const job = z.object({
    ...success, ...windowFields, id: z.number().int().positive(), url: z.string(),
    run_id: z.literal(run.id), run_attempt: z.literal(run.run_attempt),
    steps: z.array(z.looseObject({ name: z.string(), number: z.number().int().positive() })),
  }).parse(candidates[0]);
  const steps = job.steps.filter(step => step.name === remoteStep);
  if (job.url !== "https://api.github.com/repos/kzokv/vakwen/actions/jobs/" + job.id || steps.length !== 1 ||
      new Set(job.steps.map(step => step.number)).size !== job.steps.length) throw Error("Ambiguous remote deploy step");
  const step = z.object({ ...success, ...windowFields }).parse(steps[0]);
  if (!(run.run_started_at <= job.started_at && job.started_at <= step.started_at &&
        step.started_at < step.completed_at && step.completed_at <= job.completed_at && job.completed_at <= run.updated_at)) {
    throw Error("Invalid deployment timeline");
  }
  for (const other of job.steps) {
    if (other === steps[0] || other.conclusion === "skipped") continue;
    const interval = z.object(windowFields).parse(other);
    if (interval.started_at > interval.completed_at ||
        (other.number < steps[0].number ? interval.completed_at > step.started_at : interval.started_at < step.completed_at)) {
      throw Error("Conflicting remote step timestamps");
    }
  }
  return step;
}

function logLine(line: string) {
  const [, job, step, output] = /^([^\t]+)\t([^\t]+)\t(.*)$/.exec(line) ?? [];
  const time = /^(\d{4}-\S+) /.exec(output)?.[1];
  const text = (output ?? line).slice(time ? time.length + 1 : 0).replace(/^\[\d{2}:\d{2}:\d{2}\] /, "").trim();
  return { job, step, time, text };
}

// gh can lose the step label for historical attempts. Only the pinned attempt's
// unique remote step can supply the summary and any later health receipt.
export function deploymentSummary(log: string, metadata: unknown, jobs: () => unknown) {
  const lines = log.split(/\r?\n/).map(logLine);
  const summaries = lines.filter(line => line.text === marker);
  const [summary] = summaries;
  if (summaries.length !== 1 ||
      lines.filter(line => line.job === summary.job && line.text.startsWith("SHA:")).length !== 1) {
    throw Error("Missing or ambiguous production deployment summary");
  }
  const start = lines.indexOf(summary);
  const fields = lines.slice(start, start + 5);
  const [, environment, tag, branch, revision] = fields.map(line => line.text);
  // The workflow_run wrapper SHA can differ from the actual deployed SHA.
  const sha = revision?.match(/^SHA:\s+([0-9a-f]{40})$/)?.[1];
  if (!/^Environment:\s+production$/.test(environment) || !/^Tag:\s+\S+$/.test(tag) ||
      !/^Branch:\s+main$/.test(branch) || !sha) throw Error("Invalid production deployment summary");

  const receipts = lines.filter(line => /^VAKWEN_DEPLOYMENT\b/.test(line.text));
  if (receipts.length > 1 || (receipts.length && lines.indexOf(receipts[0]) < start + fields.length)) {
    throw Error("Ambiguous deployment receipt");
  }
  const evidence = [...fields, ...receipts];
  if (evidence.some(line => line.job !== summary.job || line.step !== summary.step)) {
    throw Error("Mixed deployment sources");
  }
  if (summary.step !== remoteStep) {
    if (summary.step !== "UNKNOWN STEP" || summary.job !== jobName) throw Error("Untrusted deployment log");
    const step = remoteWindow(metadata, jobs());
    let previous = step.started_at;
    for (const line of evidence) {
      const at = timestamp.parse(line.time);
      if (at < previous || at >= step.completed_at) throw Error("Deployment evidence outside remote step");
      previous = at;
    }
  }
  return { sha, health: receipts[0]?.text };
}
