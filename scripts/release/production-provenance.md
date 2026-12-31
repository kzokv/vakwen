# Historical production evidence

[KZO-284](https://linear.app/kzokv/issue/KZO-284) covers the one-time baseline only. **[KZO-285 verified restricted SSH access](activation.md#restricted-ssh-verified) on 2026-12-31. Repeat the live check during the freeze.** No release decision, tag, deploy or production restore is part of this procedure.

## Observations on 2026-12-31 UTC

At 02:02 the production host reported these running, healthy containers. At 02:03 the API liveness endpoint and web root responded successfully. The image IDs below come from the running containers. The retained BuildKit records for `apps/api/Dockerfile` and `apps/web/Dockerfile` both report repository `https://github.com/kzokv/vakwen.git` and revision `d5aacf005582c4e159a013c61a8c1e8b92d4aeb2`.

| Container | BuildKit build | Docker config digest | SLSA v0.2 attachment digest |
| --- | --- | --- | --- |
| `vakwen-prod-api` | `y9ksa7fc5zhulob70egvm8eg3` | `sha256:cf6c8e250df67bff76d4b667e9a33b6c2874e0ab5ee122b1baaf94f25494942a` | `sha256:3085a7c972cbbd772efe9335521e13c4f0d9f9c200d101e11e396a48e70d8ba1` |
| `vakwen-prod-web` | `7645ng6n7dcwspxgi8f6fq3go` | `sha256:70a2f3ce64d9396fe1d56891ece68f9d0e911c66fe648231e7d1f634a46215cf` | `sha256:413ff3a8b48f4ae21bee144ec22ed7a533e4a72cc63b5047861624da3e6825bb` |

The historical images lack OCI revision labels. Each completed build binds its Docker config digest to a provenance attachment. The attachment bytes matched their recorded SHA-256 digests. The embedded revisions matched BuildKit VCS metadata and the `CACHE_BUST` build argument. Both builds started at 05:09:45 UTC on 2026-12-19, inside the [successful remote deployment step](https://github.com/kzokv/vakwen/actions/runs/50445473387/job/155656331150). The log independently listed both build output IDs. There was no Actions artifact.

At 02:11 and again at 02:31 the reader and [KZO-282 attempt verifier](deployment-evidence.mts) agreed on both running revisions and the [pinned attempt](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2). The full checkout contained that commit. Both rehearsals streamed the probe over the operator's existing login without installing it or changing host access. The installed client requires a dedicated credential.

This evidence trusts the inspected host and builder. The pinned digests detect changes to the retained records. They provide no independent builder signature. If records expire, attachments change, either container changes during inspection, or any source disagrees, stop for maintainer review. Never substitute a tag, deployment log, branch tip or expected SHA. Do not redeploy to obtain a baseline.

## Database evidence

At 02:04 the production read-only query returned all 115 migration names through `125_meta_muse_oauth_client.sql`. The SHA-256 of the names ordered with C collation, one per line including the final newline, matched the numbered SQL files at the deployed commit (`cfdf2ce902424f39eb5097a6cf1a27f0297eb202097954bb2fb9818d3eecebd8`).

All 115 ledger checksum fields were null. At 02:17 an independent read of the running API's numbered migration files matched the deployed Git blobs byte for byte. The SHA-256 of the C-sorted `sha256sum` listing was `2dd69470bf3aaebe4141a449343d5fb7d048ac304a23bc52046bf2cf3449ba7e`. PostgreSQL reported zero invalid indexes and zero unvalidated constraints. This confirms the current file set and ledger names. The ledger cannot independently attest to the historical SQL bytes executed.

The deployment log identified the pre-migration dump with timestamp `20261219_050814`. The matching gzip passed integrity checking. Size was 97,336,158 bytes and SHA-256 was `f8a5904dec0a29ef94eb417e110d290fc6ee1e4790a88700f98b8bf40dacbfcb`.

At 02:28 UTC the 16.12 dump restored into PostgreSQL 16.13 on local Docker Desktop with networking disabled, socket-only access and temporary memory-backed storage. The in-container restore exited 0. All 115 migration names matched the same digest above. The restored users, accounts, daily holding snapshots and currency wallet snapshots were readable and nonempty. No invalid indexes or unvalidated constraints were reported. The disposable container and its storage were removed. This tests recoverability of that snapshot only. It does not cover later writes or prove financial reconciliation.

### Repeat the isolated restore

For the [KZO-285 rehearsal](activation.md#trusted-restore-rehearsal), the operator used a temporary SSH tunnel from the guest VM to Docker Desktop on the physical Mac. Recreate it for each check. The default VM Docker TCP relay is unsuitable for the backup.

1. On the physical Mac, confirm the SSH host key fingerprint and Docker Desktop Unix socket path independently. Pin that host key in a dedicated known-hosts file before authenticating. Stop on any mismatch.
2. Use SSH local Unix socket forwarding from a private directory in the VM to the confirmed Mac socket. Require strict host key checking and successful forward setup. In the restore process, clear inherited Docker host, context and TLS overrides. Explicitly select the forwarded socket with `docker --host unix://<absolute-local-socket>` and a private client configuration.
3. Check an empty container first. Require network mode `none`, socket-only PostgreSQL, no host mounts, tmpfs for database and temporary files, disabled container swap and no database or container logging of SQL or row data. Verify the same settings on a fresh instance before streaming the dump over SSH directly to tmpfs.
4. At cutover, identify the intended backup from the deploy record, verify its size, digest and gzip integrity, then repeat the isolated restore. Use a disposable PostgreSQL 16 instance with networking disabled, no host mounts, and memory-only data storage. Check the digest again inside the container. Feed the verified dump through `gzip -dc` into `psql -Xq --single-transaction -v ON_ERROR_STOP=1 -f -` with pipeline failure checking. Keep SQL and row data out of logs. Check the exit status of the pipeline inside the container before querying. An earlier check of the client status alone failed to establish ledger visibility. Compare the restored ledger with the pre-migration state, check constraints and representative tables, then destroy the instance and its storage. Reconcile any subsequent writes before considering recovery. Follow the [database rollback procedure](../../docs/002-operations/runbook.md#91-automatic-rollback).
5. After success or failure, remove only the disposable containers and their storage. Verify their absence before closing the tunnel, then remove its temporary files. Leave the normal Docker client configuration untouched.

## Restricted access required before cutover

The initial installation is complete. On the configured operator Mac, verify the installed files against the reviewed revision and run the evidence check in step 4 without reinstalling. Steps 1–3 describe provisioning if the reader must be replaced.

1. In a separately authorized maintenance window, have the host administrator review and install [baseline-probe.sh](baseline-probe.sh) at a persistent absolute path protected from changes by the reader. Confirm the installed copy matches the reviewed file. The QNAP command needs Container Station's Docker CLI, its original BuildKit history, `sha256sum` and `sed`. Keep the Docker socket and interactive deploy login inaccessible to the reader.
2. Provision a new key solely for this probe. On the host use an [OpenSSH forced command](https://man.openbsd.org/sshd.8#AUTHORIZED_KEYS_FILE_FORMAT) with restrictions, for example `restrict,command="/absolute/trusted/path/baseline-probe.sh" ssh-ed25519 <public-key>`. Confirm the host supports and enforces these options. The probe treats `SSH_ORIGINAL_COMMAND` as challenge data only. Verify arbitrary commands, shells, PTYs and forwarding are unavailable. Never grant a general login as a fallback.
3. On the operator Mac, create a private [SSH client configuration](https://man.openbsd.org/ssh_config.5) at `~/.ssh/vakwen-baseline.conf`. Use only this host entry with the approved endpoint, user and dedicated key. Verify and pin the host key independently before connecting.

```sshconfig
Host vakwen-baseline
    HostName <verified-host>
    User <restricted-user>
    IdentityFile ~/.ssh/<dedicated-private-key>
    UserKnownHostsFile ~/.ssh/<verified-host-keys>
```

4. Use a reviewed, full checkout with trusted Node and SSH on PATH. Only for a new installation, provision the [reader](baseline-reader.mts) and operator settings first.

```bash
install -d -m 700 "$HOME/.local/libexec/vakwen"
install -m 700 scripts/release/baseline-reader.mts "$HOME/.local/libexec/vakwen/baseline-reader.mts"
install -m 600 scripts/release/baseline.env "$HOME/.local/libexec/vakwen/baseline.env"
```

For each evidence check, supply a `GITHUB_TOKEN` with Actions read access securely in the operator session. The reader receives no release tokens. Stop if the installed files differ from the reviewed copies.

```bash
(
  set -eu
  test "$(git rev-parse --is-shallow-repository)" = false
  test "$(git cat-file -t d5aacf005582c4e159a013c61a8c1e8b92d4aeb2)" = commit
  cmp scripts/release/baseline-reader.mts "$HOME/.local/libexec/vakwen/baseline-reader.mts"
  cmp scripts/release/baseline.env "$HOME/.local/libexec/vakwen/baseline.env"
  . "$HOME/.local/libexec/vakwen/baseline.env"
  node --input-type=module -e 'import {baselineServices} from "./scripts/release/baseline-services.mts"; console.log(baselineServices().readEvidence())'
)
```

5. Repeat the final read during the freeze. The check runs in a subshell. For any later, separately authorized baseline command, source `. "$HOME/.local/libexec/vakwen/baseline.env"` again in the operator session. The verifier generates a fresh UUID for every invocation. It requires the echoed challenge and both revisions to agree with the verified attempt. The read creates no ticket, reservation or tag. Record only sanitized results. Remove the dedicated key and probe after the baseline is verified or if access is withdrawn. Preserve the [separate approval process](README.md#approval-and-recovery).
