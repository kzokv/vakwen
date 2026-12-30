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
export function deploymentLines(log: string, metadata: unknown, jobs: () => unknown) {
  const lines = log.split(/\r?\n/).map(logLine);
  const summaries = lines.filter(line => line.text === marker);
  const [summary] = summaries;
  if (summaries.length !== 1 ||
      lines.filter(line => line.job === summary.job && line.text.startsWith("SHA:")).length !== 1) {
    throw Error("Missing or ambiguous production deployment summary");
  }
  if (summary.step === remoteStep) {
    return lines.filter(line => line.job === summary.job && line.step === remoteStep).map(line => line.text);
  }
  if (summary.step !== "UNKNOWN STEP" || summary.job !== jobName) throw Error("Untrusted deployment log");
  const step = remoteWindow(metadata, jobs());
  const start = lines.indexOf(summary);
  const evidence = lines.slice(start, start + 5);
  for (const [index, line] of lines.entries()) {
    if (!line.text.startsWith("VAKWEN_DEPLOYMENT ")) continue;
    if (index < start + 5) throw Error("Premature deployment receipt");
    evidence.push(line);
  }
  let previous = step.started_at;
  for (const line of evidence) {
    const at = timestamp.parse(line.time);
    if (line.job !== jobName || line.step !== summary.step || at < previous || at >= step.completed_at) {
      throw Error("Deployment evidence outside remote step");
    }
    previous = at;
  }
  return evidence.map(line => line.text);
}

// The workflow_run wrapper SHA can differ from the actual deployed SHA.
export function deployedCommit(lines: string[]) {
  const start = lines.indexOf(marker);
  const sha = lines[start + 4]?.match(/^SHA:\s+([0-9a-f]{40})$/)?.[1];
  if (start < 0 || !/^Environment:\s+production$/.test(lines[start + 1]) ||
      !/^Tag:\s+\S+$/.test(lines[start + 2]) || !/^Branch:\s+main$/.test(lines[start + 3]) || !sha) {
    throw Error("Missing or ambiguous production deployment summary");
  }
  return sha;
}
