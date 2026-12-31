#!/bin/sh
# Forced command on QNAP. Never evaluate the client's command or accept Docker arguments.
set -eu
export PATH=/bin:/usr/bin:/sbin:/usr/sbin LC_ALL=C
challenge=${SSH_ORIGINAL_COMMAND:-}
[ "${#challenge}" -eq 36 ] || exit 1
case "$challenge" in *[!0-9a-f-]*) exit 1 ;; esac
docker="$(/sbin/getcfg container-station Install_Path -f /etc/config/qpkg.conf)/bin/docker"

snapshot() {
  "$docker" inspect --type container --format '{{.Name}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{.State.Status}} {{.State.Health.Status}} {{.Id}} {{.Image}} {{.State.StartedAt}}' vakwen-prod-api vakwen-prod-web
}

build() {
  "$docker" buildx history inspect --format '{{.Ref}} {{.Status}} {{.Name}} {{.Dockerfile}} {{.VCSRepository}} {{.VCSRevision}}{{range .BuildArgs}}{{if eq .Name "CACHE_BUST"}} {{.Value}}{{end}}{{end}}{{range .Attachments}}{{if eq .Type "application/vnd.docker.container.image.v1+json"}} {{.Digest}}{{end}}{{end}}{{range .Attachments}}{{if eq .Type "https://slsa.dev/provenance/v0.2"}} {{.Digest}}{{end}}{{end}}' "$1"
  # The attachment includes build inputs. Return only its digest and revision.
  # Preserve exact bytes, including any trailing newlines, through command substitution.
  proof=$("$docker" buildx history inspect attachment --type https://slsa.dev/provenance/v0.2 "$1" && printf .)
  proof=${proof%.}
  digest=$(printf '%s' "$proof" | sha256sum)
  revision=$(printf '%s\n' "$proof" | sed -n 's/^[[:space:]]*"revision": "\([0-9a-f]*\)",*$/\1/p')
  printf '%s %s\n' "${digest%% *}" "$revision"
}

printf '%s\n' "$challenge"
snapshot
build y9ksa7fc5zhulob70egvm8eg3
build 7645ng6n7dcwspxgi8f6fq3go
snapshot
