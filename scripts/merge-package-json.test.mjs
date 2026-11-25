import { describe, it, expect } from "vitest";
import { higherVersion, mergeJson } from "./merge-package-json.mjs";

describe("higherVersion", () => {
  it("picks the higher exact or ranged version", () => {
    expect(higherVersion("0.3.308", "0.3.309")).toBe("0.3.309");
    expect(higherVersion("2.1.0", "2.0.9")).toBe("2.1.0");
    expect(higherVersion("^1.10.0", "^1.9.0")).toBe("^1.10.0");
  });

  it("ranks a release above its prerelease", () => {
    expect(higherVersion("1.0.0-beta.1", "1.0.0")).toBe("1.0.0");
  });

  it("gives up on specs it can't compare", () => {
    expect(higherVersion("^1.0.0", "1.0.1")).toBeNull();
    expect(higherVersion("1.0.0-a", "1.0.0-b")).toBeNull();
    expect(higherVersion("latest", "1.0.0")).toBeNull();
  });
});

describe("mergeJson", () => {
  const base = {
    name: "pkg",
    publishConfig: { access: "public" },
    version: "0.94.0",
    description: "upstream",
    dependencies: { a: "1.0.0", b: "2.0.0" },
    devDependencies: { lint: "1.0.0", tsnode: "1.0.0" },
  };
  const ours = {
    name: "pkg",
    version: "0.94.0-plus.25",
    description: "fork",
    dependencies: { a: "1.0.0", b: "2.0.5" },
    devDependencies: { lint: "1.0.0" },
    private: true,
  };
  const theirs = {
    name: "pkg",
    publishConfig: { access: "public" },
    version: "0.95.0",
    description: "upstream",
    dependencies: { a: "1.1.0", b: "2.0.7", c: "3.0.0" },
    devDependencies: { lint: "1.2.0", tsnode: "1.0.0" },
  };

  it("keeps each side's own changes and takes upstream's version", () => {
    const { value, conflicts } = mergeJson(base, ours, theirs);
    expect(conflicts).toEqual([]);
    expect(value).toEqual({
      name: "pkg",
      version: "0.95.0",
      description: "fork",
      dependencies: { a: "1.1.0", b: "2.0.7", c: "3.0.0" },
      devDependencies: { lint: "1.2.0" },
      private: true,
    });
    expect(Object.keys(value)).toEqual([
      "name",
      "version",
      "description",
      "dependencies",
      "devDependencies",
      "private",
    ]);
  });

  it("keeps a dependency we bumped past upstream", () => {
    const { value } = mergeJson(base, ours, {
      ...theirs,
      dependencies: { a: "1.0.0", b: "2.0.1" },
    });
    expect(value.dependencies.b).toBe("2.0.5");
  });

  it("sorts dependencies after adding upstream's new ones", () => {
    const { value } = mergeJson(
      { dependencies: { b: "1.0.0" } },
      { dependencies: { b: "1.0.1", z: "1.0.0" } },
      { dependencies: { b: "1.0.0", a: "1.0.0" } },
    );
    expect(Object.keys(value.dependencies)).toEqual(["a", "b", "z"]);
  });

  it("reports keys both sides changed differently", () => {
    const { conflicts } = mergeJson(base, ours, { ...theirs, description: "new upstream" });
    expect(conflicts).toEqual(["description"]);
  });

  it("reports a dependency one side removed and the other bumped", () => {
    const { conflicts } = mergeJson(base, ours, {
      ...theirs,
      devDependencies: { lint: "1.0.0", tsnode: "1.1.0" },
    });
    expect(conflicts).toEqual(["devDependencies.tsnode"]);
  });
});
