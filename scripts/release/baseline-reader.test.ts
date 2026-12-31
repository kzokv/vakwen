import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { baselineServices } from "./baseline-services.mts";

const reader = resolve("scripts/release/baseline-reader.mts");
const api = "cf6c8e250df67bff76d4b667e9a33b6c2874e0ab5ee122b1baaf94f25494942a";
const web = "70a2f3ce64d9396fe1d56891ece68f9d0e911c66fe648231e7d1f634a46215cf";
const apiProof = "3085a7c972cbbd772efe9335521e13c4f0d9f9c200d101e11e396a48e70d8ba1";
const webProof = "413ff3a8b48f4ae21bee144ec22ed7a533e4a72cc63b5047861624da3e6825bb";
const sha = "a".repeat(40);
const other = "b".repeat(40);
let bin: string;

function snapshot(service: string, image: string) {
  return `/vakwen-prod-${service} vakwen-prod vakwen-prod-${service} running healthy ${image} sha256:${image} 2026-12-19T05:22:41Z`;
}

function build(service: string, ref: string, image: string, proof: string, rev = sha) {
  return `${ref} completed apps/${service} apps/${service}/Dockerfile https://github.com/kzokv/vakwen.git ${rev} ${rev} sha256:${image} sha256:${proof}\n${proof} ${rev}`;
}

const containers = snapshot("api", api) + "\n" + snapshot("web", web);
const apiBuild = build("api", "y9ksa7fc5zhulob70egvm8eg3", api, apiProof);
const webBuild = build("web", "7645ng6n7dcwspxgi8f6fq3go", web, webProof);
const report = [containers, apiBuild, webBuild, containers].join("\n");

function stub(name: string, script: string) {
  writeFileSync(join(bin, name), "#!/bin/sh\nset -eu\n" + script + "\n", { mode: 0o700 });
}
function probe(output: string, replay?: string) {
  stub("ssh", `test "$1" = -F
test "$2" = "$HOME/.ssh/vakwen-baseline.conf"
case "$*" in
  *"-oStrictHostKeyChecking=yes"*" -oIdentitiesOnly=yes -oIdentityAgent=none "*" -oClearAllForwardings=yes -oControlPath=none "*" vakwen-baseline "*) ;;
  *) exit 1 ;;
esac
for challenge do :; done
test -z "\${GITHUB_TOKEN:-}\${LINEAR_RELEASE_TOKEN:-}"
echo "${replay ?? "$challenge"}"
cat <<'SNAPSHOT'
${output}
SNAPSHOT`);
}
function read(...args: string[]) {
  return execFileSync(reader, args, { encoding: "utf8", stdio: "pipe" });
}
beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "reader-"));
  vi.stubEnv("PATH", bin + ":" + process.env.PATH);
  vi.stubEnv("GITHUB_TOKEN", "fixture");
  vi.stubEnv("LINEAR_RELEASE_TOKEN", "fixture");
  vi.stubEnv("VAKWEN_BASELINE_READER", reader);
  vi.stubEnv("VAKWEN_DEPLOYMENT_URL", "https://github.com/kzokv/vakwen/actions/runs/501/attempts/1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(bin, { recursive: true, force: true });
});

it("reader: fresh UUIDs → emit only the challenged production revisions", () => {
  probe(report);
  for (const challenge of [randomUUID(), randomUUID()]) {
    expect(read(challenge)).toBe(JSON.stringify({ challenge, apiSha: sha, webSha: sha }) + "\n");
  }
});

it("reader: wrong arity, invalid UUID or replay → reject before returning evidence", () => {
  probe(report);
  expect(() => read()).toThrow();
  expect(() => read("unexpected")).toThrow();
  expect(() => read(randomUUID(), sha)).toThrow();
  probe(report, randomUUID());
  expect(() => read(randomUUID())).toThrow();
});

it.each([
  ["stopped container", report.replaceAll("running", "exited")],
  ["unhealthy service", report.replaceAll("healthy", "unhealthy")],
  ["container changed during check", report.replace(api, "f".repeat(64))],
  ["different running image", report.replaceAll("sha256:" + api, "sha256:" + web)],
  ["missing provenance", report.replace(apiBuild, "")],
  ["untrusted repository", report.replace("kzokv", "other")],
  ["different Dockerfile", report.replace("api/Dockerfile", "web/Dockerfile")],
  ["conflicting revision", report.replace(webBuild, webBuild.replaceAll(sha, other))],
  ["conflicting build argument", report.replace(sha + " " + sha, sha + " " + other)],
  ["incorrect proof digest", report.replace(apiProof, webProof)],
  ["changed attestation", report.replace(apiProof + " " + sha, apiProof + " " + other)],
  ["duplicate evidence", report + "\n" + apiBuild],
])("reader: %s → refuse ambiguous evidence", (_reason, output) => {
  probe(output);
  expect(() => read(randomUUID())).toThrow();
});

it("baseline verifier: compare both running images with the independent deployment → reject disagreement", () => {
  probe(report);
  const readEvidence = baselineServices().readEvidence;
  function deployment(revision: string) {
    stub("gh", `if [ "$1" = api ]; then
echo '{"id":501,"run_attempt":1,"path":".github/workflows/deploy.yml","event":"workflow_dispatch","head_branch":"main","head_sha":"${revision}","status":"completed","conclusion":"success"}'
else
for field in '== Deploy complete ==' 'Environment: production' 'Tag: latest' 'Branch: main' 'SHA: ${revision}'; do
  printf 'deploy\\tRun remote deploy\\t%s\\n' "$field"
done
fi`);
  }
  deployment(sha);
  expect(readEvidence()).toMatchObject({ apiSha: sha, webSha: sha, deployedSha: sha });
  deployment(other);
  expect(readEvidence).toThrow(/Production revision mismatch/);
  deployment(sha);
  probe(report + "\n" + apiBuild);
  expect(readEvidence).toThrow();
  probe(report, randomUUID());
  expect(readEvidence).toThrow();
});

it.each(["", "\n"])("host probe: preserve attachment bytes with suffix %j → expose only digest and revision", suffix => {
  const challenge = randomUUID();
  const attachment = `{\n  "revision": "${sha}",\n  "other": "must stay on host"\n}${suffix}`;
  const digest = createHash("sha256").update(attachment).digest("hex");
  stub("docker", `case "$1 $2 $3 $4" in
  "inspect --type container --format") echo snapshot ;;
  "buildx history inspect --format") echo build ;;
  "buildx history inspect attachment") printf '%s' '${attachment}' ;;
  *) exit 1 ;;
esac`);
  const source = readFileSync("scripts/release/baseline-probe.sh", "utf8")
    .replace(/^docker=.*$/m, `docker="${bin}/docker"`);
  const run = (command: string) => execFileSync("sh", ["-s"], {
    input: source, env: { SSH_ORIGINAL_COMMAND: command }, encoding: "utf8", stdio: "pipe",
  });
  const proof = `build\n${digest} ${sha}\n`;
  expect(run(challenge)).toBe(`${challenge}\nsnapshot\n${proof}${proof}snapshot\n`);
  expect(() => run("ls")).toThrow();
});
