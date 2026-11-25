#!/usr/bin/env node
// Resolves a conflicted package.json during an upstream merge by merging its
// JSON keys three ways instead of its lines. A key changed on one side only
// takes that side's value, `version` takes upstream's (the sync bumps it to
// <upstream>-plus.1 next), and a dependency both sides bumped takes the higher
// version. Anything else both sides changed differently is left as a conflict.
//
// Run from the repository root while the merge is in progress:
//   node scripts/merge-package-json.mjs
// Exits 1 and lists the conflicting keys when it can't resolve the file.

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const DEPENDENCY_FIELDS = new Set([
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
]);

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Parses `1.2.3`, `^1.2.3` or `1.2.3-beta.1` into comparable parts, or null. */
export function parseVersion(spec) {
  const match = /^[\^~]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(spec);
  if (!match) return null;
  return {
    prefix: spec.match(/^[\^~]?/)[0],
    parts: match.slice(1, 4).map(Number),
    prerelease: match[4],
  };
}

/** Returns whichever of two dependency specs names the higher version, or null. */
export function higherVersion(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb || va.prefix !== vb.prefix) return null;
  for (let i = 0; i < 3; i++) {
    if (va.parts[i] !== vb.parts[i]) return va.parts[i] > vb.parts[i] ? a : b;
  }
  // A release outranks its prereleases; two different prereleases are ambiguous.
  if (!va.prerelease) return a;
  if (!vb.prerelease) return b;
  return null;
}

/**
 * Merges `ours` and `theirs` against their common `base`. Returns the merged
 * value (undefined when the key should be absent) and the paths that conflict.
 */
export function mergeJson(base, ours, theirs, path = []) {
  if (isDeepStrictEqual(ours, theirs)) return { value: ours, conflicts: [] };
  if (isDeepStrictEqual(base, ours)) return { value: theirs, conflicts: [] };
  if (isDeepStrictEqual(base, theirs)) return { value: ours, conflicts: [] };

  if (path.length === 1 && path[0] === "version") return { value: theirs, conflicts: [] };

  if (
    path.length === 2 &&
    DEPENDENCY_FIELDS.has(path[0]) &&
    typeof ours === "string" &&
    typeof theirs === "string"
  ) {
    const higher = higherVersion(ours, theirs);
    if (higher) return { value: higher, conflicts: [] };
  }

  if (isObject(ours) && isObject(theirs)) {
    const baseObject = isObject(base) ? base : {};
    // Our key order, with keys only upstream has appended in its order.
    const keys = [...new Set([...Object.keys(ours), ...Object.keys(theirs)])];
    const value = {};
    const conflicts = [];
    for (const key of keys) {
      const merged = mergeJson(baseObject[key], ours[key], theirs[key], [...path, key]);
      conflicts.push(...merged.conflicts);
      if (merged.value !== undefined) value[key] = merged.value;
    }
    if (DEPENDENCY_FIELDS.has(path[0]) && path.length === 1) {
      return {
        value: Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))),
        conflicts,
      };
    }
    return { value, conflicts };
  }

  return { value: ours, conflicts: [path.join(".") || "(root)"] };
}

function readStage(stage) {
  try {
    return JSON.parse(
      execFileSync("git", ["show", `:${stage}:package.json`], { encoding: "utf8" }),
    );
  } catch {
    return undefined;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { value, conflicts } = mergeJson(readStage(1), readStage(2), readStage(3));
  if (conflicts.length > 0) {
    console.error(`package.json conflicts in: ${conflicts.join(", ")}`);
    process.exit(1);
  }
  writeFileSync("package.json", JSON.stringify(value, null, 2) + "\n");
  execFileSync("git", ["add", "package.json"]);
}
