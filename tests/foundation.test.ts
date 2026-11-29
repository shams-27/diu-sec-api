import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { loadEnv, normalizeSiteUrl, siteUrl } from "../src/config/env.js";
import { asyncRoute, HttpError, sendError } from "../src/shared/errors.js";
import { writeAudit } from "../src/shared/audit.js";
import { createApp } from "../src/app.js";

describe("loadEnv", () => {
  const base = {
    DATABASE_URL: "postgres://x",
    AUTH_SECRET: "secret",
    AUTH_GOOGLE_ID: "google-id",
    AUTH_GOOGLE_SECRET: "google-secret",
  };

  it("rejects a missing AUTH_SECRET", () => {
    expect(() => loadEnv({ DATABASE_URL: "postgres://x", AUTH_SECRET: "" })).toThrow(/AUTH_SECRET/);
  });

  it("rejects missing DATABASE_URL, AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET", () => {
    expect(() => loadEnv({ ...base, DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ ...base, AUTH_GOOGLE_ID: "" })).toThrow(/AUTH_GOOGLE_ID/);
    expect(() => loadEnv({ ...base, AUTH_GOOGLE_SECRET: "" })).toThrow(/AUTH_GOOGLE_SECRET/);
  });

  it("applies defaults and parses booleans", () => {
    const env = loadEnv({ ...base });
    expect(env.publicSiteUrl).toBe("http://localhost:4000");
    expect(env.superAdminEmail).toBe("president@diu.edu.bd");
    expect(env.seedDemo).toBe(false);
    expect(env.bootstrapOnly).toBe(false);

    const flagged = loadEnv({
      ...base,
      PUBLIC_SITE_URL: "https://sec.diu.edu.bd",
      SUPER_ADMIN_EMAIL: "President@DIU.edu.bd",
      SEED_DEMO: "true",
      BOOTSTRAP_ONLY: "true",
    });
    expect(flagged.publicSiteUrl).toBe("https://sec.diu.edu.bd");
    expect(flagged.superAdminEmail).toBe("president@diu.edu.bd");
    expect(flagged.seedDemo).toBe(true);
    expect(flagged.bootstrapOnly).toBe(true);
    expect(flagged.databaseUrl).toBe("postgres://x");
    expect(flagged.authSecret).toBe("secret");
    expect(flagged.googleClientId).toBe("google-id");
    expect(flagged.googleClientSecret).toBe("google-secret");
  });
});

describe("site URL resolver", () => {
  it("trims, defaults and strips trailing slashes on every runtime read", () => {
    expect(normalizeSiteUrl("  https://sec.example///  ")).toBe("https://sec.example");
    expect(normalizeSiteUrl(undefined)).toBe("http://localhost:4000");
    expect(siteUrl({ PUBLIC_SITE_URL: " https://sec.example/ " })).toBe("https://sec.example");
    expect(siteUrl({})).toBe("http://localhost:4000");
  });

  it("keeps PUBLIC_SITE_URL resolution in the config helper", () => {
    for (const file of [
      "src/features/certificates/service.ts",
      "src/features/certificates/router.ts",
      "src/features/auth/router.ts",
    ]) {
      expect(readFileSync(file, "utf8")).not.toContain("process.env.PUBLIC_SITE_URL");
    }
  });
});

describe("server startup", () => {
  it("validates required env before listening", () => {
    const source = readFileSync("src/server.ts", "utf8");
    expect(source).toMatch(/loadEnv\(\)[\s\S]*createApp\(\)\.listen\(/);
  });
});

describe("app foundation", () => {
  it("keeps the health route outside the DB layer", async () => {
    const server = createApp().listen(0);
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ status: "ok" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("writeAudit", () => {
  it("writes audit rows with null-safe actor and JSON fields", async () => {
    const create = vi.fn().mockResolvedValue({});
    await writeAudit(
      { actorEmail: "a@diu.edu.bd", action: "CREATE", entity: "Member", entityId: "m1", after: { id: "m1" } },
      { auditLog: { create } } as never,
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ actorId: null, actorEmail: "a@diu.edu.bd", action: "CREATE", entity: "Member" }),
      }),
    );
  });

  it("maps null-safe fields and leaves createdAt to Prisma", async () => {
    const create = vi.fn().mockResolvedValue({});
    await writeAudit({ action: "UPDATE", entity: "Wing" }, { auditLog: { create } } as never);
    expect(create).toHaveBeenCalledWith({
      data: {
        actorId: null,
        actorEmail: null,
        action: "UPDATE",
        entity: "Wing",
        entityId: null,
        before: undefined,
        after: undefined,
      },
    });
  });

  it("never exposes an audit update or delete path", () => {
    const source = readFileSync("src/shared/audit.ts", "utf8");
    expect(source).not.toMatch(/\.(update|delete|deleteMany|truncate)\s*\(/);
  });

  it("keeps the append-only TRUNCATE trigger in the copied SQL", () => {
    const sql = readFileSync("prisma/migrations/20261127182437_rate_limit_buckets/migration.sql", "utf8");
    expect(sql).toContain('BEFORE TRUNCATE ON "AuditLog"');
  });
});

describe("errors", () => {
  it("asyncRoute forwards async errors to next", async () => {
    const next = vi.fn();
    const boom = new Error("boom");
    const handler = asyncRoute(async () => {
      throw boom;
    });
    await handler({} as never, {} as never, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(boom));
  });

  it("sendError maps HttpError.status and hides unknown error details", () => {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    sendError({ status } as never, new HttpError(404, "Not found"));
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith({ error: "Not found" });

    const json2 = vi.fn();
    const status2 = vi.fn().mockReturnValue({ json: json2 });
    sendError({ status: status2 } as never, new Error("secret stack"));
    expect(status2).toHaveBeenCalledWith(500);
    expect(json2).toHaveBeenCalledWith({ error: "Internal server error" });
    expect(json2).not.toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("secret") }));
  });
});

describe("PDF-safe text has one source", () => {
  it("reuses the contracts regex in card rendering and the seed instead of local copies", () => {
    for (const file of ["src/features/members/card.ts", "prisma/seed.ts"]) {
      const source = readFileSync(file, "utf8");
      expect(source).toContain("PDF_SAFE_TEXT_REGEX");
      expect(source).not.toMatch(/WIN_ANSI_CHAR|PDF_SAFE_NAME_REGEX|x20-\\x7E/);
    }
  });
});
