#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

// One-time historical deployment. Pin immutable outputs and provenance, never the expected Git SHA.
const builds = {
  api: {
    ref: "y9ksa7fc5zhulob70egvm8eg3",
    image: "cf6c8e250df67bff76d4b667e9a33b6c2874e0ab5ee122b1baaf94f25494942a",
    proof: "3085a7c972cbbd772efe9335521e13c4f0d9f9c200d101e11e396a48e70d8ba1",
  },
  web: {
    ref: "7645ng6n7dcwspxgi8f6fq3go",
    image: "70a2f3ce64d9396fe1d56891ece68f9d0e911c66fe648231e7d1f634a46215cf",
    proof: "413ff3a8b48f4ae21bee144ec22ed7a533e4a72cc63b5047861624da3e6825bb",
  },
};

type ServiceEvidence = { before: string; after: string; build: string; attachment: string };

function revision(service: keyof typeof builds, { before, after, build, attachment }: ServiceEvidence) {
  const { ref, image, proof } = builds[service];
  const name = "vakwen-prod-" + service;
  const [, , , , , id, , started] = before.split(" ");
  if (before !== after || !/^[a-f0-9]{64}$/.test(id) || !Number.isFinite(Date.parse(started)) ||
      before !== `/${name} vakwen-prod ${name} running healthy ${id} sha256:${image} ${started}`) {
    throw Error("Unexpected container");
  }
  const sha = attachment.split(" ")[1];
  const source = `${ref} completed apps/${service} apps/${service}/Dockerfile https://github.com/kzokv/vakwen.git`;
  if (!/^[a-f0-9]{40}$/.test(sha) || attachment !== `${proof} ${sha}` ||
      build !== `${source} ${sha} ${sha} sha256:${image} sha256:${proof}`) {
    throw Error("Missing or conflicting provenance");
  }
  return sha;
}

function read(challenge: string) {
  if (process.argv.length !== 3 || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(challenge)) {
    throw Error("Expected one UUID");
  }
  const output = execFileSync("ssh", [
    "-F", join(homedir(), ".ssh", "vakwen-baseline.conf"), "-T", "-oBatchMode=yes",
    "-oStrictHostKeyChecking=yes", "-oUpdateHostKeys=no", "-oIdentitiesOnly=yes", "-oIdentityAgent=none",
    "-oForwardAgent=no", "-oClearAllForwardings=yes", "-oControlPath=none",
    "-oPreferredAuthentications=publickey", "-oConnectTimeout=10", "vakwen-baseline", challenge,
  ], { encoding: "utf8", timeout: 25000, maxBuffer: 8192, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const lines = output.split("\n");
  const [echo, api, web, apiBuild, apiProof, webBuild, webProof, apiAfter, webAfter, end] = lines;
  if (lines.length !== 10 || end !== "" || echo !== challenge) {
    throw Error("Stale or unstable snapshot");
  }
  const apiSha = revision("api", { before: api, after: apiAfter, build: apiBuild, attachment: apiProof });
  const webSha = revision("web", { before: web, after: webAfter, build: webBuild, attachment: webProof });
  if (apiSha !== webSha) throw Error("Production revision mismatch");
  return { challenge, apiSha, webSha };
}

try {
  console.log(JSON.stringify(read(process.argv[2])));
} catch {
  console.error("Baseline blocked. Check restricted SSH access, container health and pinned BuildKit evidence.");
  process.exitCode = 1;
}
