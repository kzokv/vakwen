export const impacts = new Map([
  ["maintenance", 2], ["fix", 2], ["correction", 2],
  ["feature", 1], ["optional-method", 1],
  ["breaking-api", 0], ["breaking-mcp", 0], ["breaking-format", 0], ["methodology", 0],
]);

export const versionPattern = /^v([1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parts(version: string) {
  const numbers = versionPattern.exec(version)?.slice(1).map(Number);
  if (!numbers?.every(Number.isSafeInteger)) throw Error("Invalid release version " + version);
  return numbers;
}

// Choose the first free version within the requested compatibility class.
// A pending minor must not consume the patch line needed for an urgent fix.
export function allocate(base: string | null, changes: string[], reserved: string[], override?: string) {
  if (base === null) {
    if (changes.length || reserved.length || (override !== undefined && override !== "v1.0.0")) {
      throw Error("Only one v1.0.0 baseline may be reserved");
    }
    return "v1.0.0";
  }
  if (!changes.length) throw Error("Missing release classification");
  const minimum = Math.min(...changes.map(change => {
    const rank = impacts.get(change);
    if (rank === undefined) throw Error("Unknown impact " + change);
    return rank;
  }));
  const current = parts(base);
  const next = override === undefined ? current.slice() : parts(override);
  if (override !== undefined) {
    const changed = next.findIndex((n, i) => n !== current[i]);
    if (changed < 0 || changed > minimum || next[changed] < current[changed] ||
        next.slice(changed + 1).some(n => n !== 0) || reserved.includes(override)) {
      throw Error("Conflicting or incompatible override");
    }
    return override;
  }
  next.fill(0, minimum + 1);
  do {
    if (!Number.isSafeInteger(++next[minimum])) throw Error("Version overflow");
  } while (reserved.includes("v" + next.join(".")));
  return "v" + next.join(".");
}
