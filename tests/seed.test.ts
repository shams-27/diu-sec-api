import { readFile } from "node:fs/promises";
import path from "node:path";
import { RESOURCE_TYPES, SPONSOR_KINDS } from "@diu-sec/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runSeed } from "../prisma/seed.js";

type AnyFn = ReturnType<typeof vi.fn>;
type UpsertCall = {
  where: Record<string, string>;
  create: Record<string, unknown>;
  update: Record<string, unknown>;
};
const SUPPORT_MODELS = ["resource", "sponsor", "galleryAlbum", "galleryPhoto", "faq"] as const;

function upserts(calls: Record<string, AnyFn>, name: string): UpsertCall[] {
  return calls[name].mock.calls.map((args) => args[0] as UpsertCall);
}

function mockPrisma(overrides: { userFindUnique?: unknown } = {}) {
  const calls: Record<string, AnyFn> = {};
  const model = (name: string, methods: string[], returns: Record<string, unknown> = {}) => {
    const obj: Record<string, AnyFn> = {};
    for (const method of methods) {
      obj[method] = vi.fn(async (args: { where?: Record<string, string>; create?: Record<string, unknown> } = {}) => {
        const base = returns[method];
        if (typeof base === "function") return (base as (a: unknown) => unknown)(args);
        return base ?? {};
      });
      calls[`${name}.${method}`] = obj[method];
    }
    return obj;
  };

  const prisma = {
    user: model("user", ["upsert", "findUnique"], {
      upsert: (args: { create?: Record<string, unknown> }) => ({ id: "user-1", ...args.create }),
      findUnique: () => overrides.userFindUnique ?? null,
    }),
    wing: model("wing", ["upsert"], {
      upsert: (args: { where?: Record<string, string>; create?: Record<string, unknown> }) => ({
        id: `wing-${args.where?.slug ?? "x"}`,
        ...args.create,
        slug: args.where?.slug ?? (args.create?.slug as string),
      }),
    }),
    member: model("member", ["upsert", "create"], {
      upsert: (args: { where?: Record<string, string>; create?: Record<string, unknown> }) => ({
        id: `member-${args.where?.email ?? "x"}`,
        ...args.create,
      }),
    }),
    wingMember: model("wingMember", ["upsert"]),
    event: model("event", ["upsert"], {
      upsert: (args: { where?: Record<string, string>; create?: Record<string, unknown> }) => ({
        id: `event-${args.where?.slug ?? "x"}`,
        title: "Event",
        ...args.create,
        slug: args.where?.slug ?? (args.create?.slug as string),
      }),
    }),
    registration: model("registration", ["upsert"]),
    certificate: model("certificate", ["upsert", "findUnique"], { findUnique: () => null }),
    resource: model("resource", ["upsert"]),
    sponsor: model("sponsor", ["upsert"]),
    galleryAlbum: model("galleryAlbum", ["upsert"]),
    galleryPhoto: model("galleryPhoto", ["upsert"]),
    faq: model("faq", ["upsert"]),
  };
  return { prisma: prisma as never, calls };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runSeed", () => {
  it("bootstraps only the admin and five wings by default", async () => {
    const { prisma, calls } = mockPrisma({ userFindUnique: null });
    await runSeed(prisma, { SEED_DEMO: "false" });
    expect(calls["wing.upsert"]).toHaveBeenCalledTimes(5);
    expect(calls["member.create"] ?? vi.fn()).not.toHaveBeenCalled();
    expect(calls["member.upsert"] ?? vi.fn()).not.toHaveBeenCalled();
    // admin upserted with role SUPER_ADMIN, update: {} so reruns keep edits
    expect(calls["user.upsert"]).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: "president@diu.edu.bd" },
        create: expect.objectContaining({ email: "president@diu.edu.bd", role: "SUPER_ADMIN" }),
        update: {},
      }),
    );
  });

  it("uses a lowercased SUPER_ADMIN_EMAIL", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SUPER_ADMIN_EMAIL: "President@DIU.edu.bd" });
    expect(calls["user.upsert"]).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "president@diu.edu.bd" } }),
    );
  });

  it("accepts BOOTSTRAP_ONLY=true as an alias for non-demo seed", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true", BOOTSTRAP_ONLY: "true" });
    expect(calls["wing.upsert"]).toHaveBeenCalledTimes(5);
    expect(calls["member.upsert"] ?? vi.fn()).not.toHaveBeenCalled();
  });

  it("creates the two pending applicants in demo mode", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });
    const pendingEmails = calls["member.upsert"]
      .mock.calls.map((args) => (args[0] as { create?: { email?: string; status?: string } }).create)
      .filter((c): c is { email?: string; status?: string } => Boolean(c))
      .filter((c) => c.status === "PENDING")
      .map((c) => c.email);
    expect(pendingEmails).toContain("pending.web@diu.edu.bd");
    expect(pendingEmails).toContain("pending.ai@diu.edu.bd");
  });

  it("demo mode adds approved members, wing lead, events, registrations and DIU-SEC-CERT-A1B2C3", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    expect(calls["event.upsert"]).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ slug: "freshers-hackathon-2026", status: "PUBLISHED" }) }),
    );
    expect(calls["event.upsert"]).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ slug: "web-workshop-2026", status: "PUBLISHED" }) }),
    );
    expect(calls["registration.upsert"]).toHaveBeenCalled();
    expect(calls["certificate.upsert"]).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ certId: "DIU-SEC-CERT-A1B2C3" }) }),
    );
    expect(calls["user.upsert"]).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "lead.web@diu.edu.bd" }, create: expect.objectContaining({ role: "WING_LEAD" }) }),
    );
    const memberCreates = calls["member.upsert"].mock.calls
      .map((args) => (args[0] as { create?: { status?: string } }).create?.status)
      .filter(Boolean);
    expect(memberCreates).toContain("APPROVED");
  });

  for (const env of [{ SEED_DEMO: "false" }, { SEED_DEMO: "true", BOOTSTRAP_ONLY: "true" }]) {
    it(`leaves supporting content untouched for ${JSON.stringify(env)}`, async () => {
      const { prisma, calls } = mockPrisma();
      await runSeed(prisma, env);
      for (const name of SUPPORT_MODELS) {
        expect(calls[`${name}.upsert`]).toBeDefined();
        expect(calls[`${name}.upsert`]).not.toHaveBeenCalled();
      }
    });
  }

  it("demo mode seeds every resource and sponsor kind, two photo albums and FAQs without overwriting edits", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    for (const name of SUPPORT_MODELS) expect(calls[`${name}.upsert`]).toBeDefined();
    const resources = upserts(calls, "resource.upsert");
    for (const type of RESOURCE_TYPES) expect(resources.some((row) => row.create.type === type)).toBe(true);
    const sponsors = upserts(calls, "sponsor.upsert");
    for (const kind of SPONSOR_KINDS) expect(sponsors.some((row) => row.create.kind === kind)).toBe(true);

    const albums = upserts(calls, "galleryAlbum.upsert");
    const photos = upserts(calls, "galleryPhoto.upsert");
    expect(albums.length).toBeGreaterThanOrEqual(2);
    expect(photos.length).toBeGreaterThanOrEqual(albums.length);
    for (const album of albums) {
      expect(photos.some((photo) => photo.create.albumId === album.create.id)).toBe(true);
    }
    const faqs = upserts(calls, "faq.upsert");
    expect(faqs.length).toBeGreaterThanOrEqual(4);
    expect(faqs.length).toBeLessThanOrEqual(6);
    const faqText = faqs
      .map((row) => `${String(row.create.question ?? "")} ${String(row.create.answer ?? "")}`.toLowerCase())
      .join("\n");
    for (const keywords of [
      ["eligib", "who can join", "who may join"],
      ["lab", "campus"],
      ["event", "workshop", "contest"],
      ["contact", "message", "reach"],
    ]) {
      expect(keywords.some((word) => faqText.includes(word)), `FAQ topics: ${keywords.join(", ")}`).toBe(true);
    }

    for (const name of SUPPORT_MODELS) {
      for (const { where, create, update } of upserts(calls, `${name}.upsert`)) {
        expect(update).toEqual({});
        expect(typeof create.id).toBe("string");
        expect(where).toEqual({ id: create.id });
      }
    }
  });

  it("writes local SVG placeholders for every seeded image URL", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    const images = [
      ...upserts(calls, "sponsor.upsert").map((row) => row.create.logoUrl),
      ...upserts(calls, "galleryAlbum.upsert").map((row) => row.create.coverUrl),
      ...upserts(calls, "galleryPhoto.upsert").map((row) => row.create.url),
    ];
    expect(images.length).toBeGreaterThan(0);
    for (const url of images) {
      expect(String(url).startsWith("/uploads/")).toBe(true);
      const file = path.join(process.cwd(), "uploads", String(url).slice("/uploads/".length));
      await expect(readFile(file, "utf8")).resolves.toContain("<svg");
    }
  });
});
