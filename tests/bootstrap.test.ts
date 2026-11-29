import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`],
  );

describe("api bootstrap", () => {
  it("has the required files", () => {
    for (const path of [
      "package.json",
      "tsconfig.json",
      "prisma/schema.prisma",
      "src/app.ts",
      "src/server.ts",
      "src/config/env.ts",
      "src/shared/db.ts",
      "src/shared/errors.ts",
      "src/shared/audit.ts",
      "src/packages/contracts/src/validators.ts",
      "src/shared/validators.ts",
      "prisma/seed.ts",
    ]) {
      expect(existsSync(path), path).toBe(true);
    }
  });

  it("keeps validators in one source", () => {
    const shared = readFileSync("src/shared/validators.ts", "utf8");
    expect(shared).toContain("@diu-sec/contracts");
    for (const file of walk("src").filter((file) => file.endsWith(".ts"))) {
      if (file === "src/packages/contracts/src/validators.ts") continue;
      expect(readFileSync(file, "utf8"), file).not.toMatch(/\^\\d\{3\}-35-/);
    }
  });

  it("keeps React out of the API", () => {
    for (const file of walk("src").filter((file) => file.endsWith(".ts"))) {
      expect(readFileSync(file, "utf8"), file).not.toContain('from "react"');
    }
  });
});
