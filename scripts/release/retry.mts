// Retry only from an idempotent reconciliation boundary, never a bare POST.
export class TransientFailure extends Error {}

export function requestFailure(service: string, status: number) {
  const message = service + " request failed " + status;
  return status === 408 || status === 429 || status >= 500 ? new TransientFailure(message) : Error(message);
}

export function transient(error: unknown) {
  if (error instanceof TransientFailure) return true;
  if (!(error instanceof Error)) return false;
  if ("code" in error && error.code === "ETIMEDOUT") return true;
  if (error.name === "TimeoutError" || (error instanceof TypeError && error.message === "fetch failed")) return true;
  // Git and gh report transport failures through stderr. Never print raw command output.
  return "stderr" in error && /HTTP (?:408|429|5\d\d)|timed out|connection reset|could not resolve host|temporary failure|unexpected EOF/i
    .test(String(error.stderr));
}
