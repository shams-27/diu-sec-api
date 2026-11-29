import { readFile } from "node:fs/promises";
import path from "node:path";
import { RESOURCE_TYPES, SPONSOR_KINDS } from "@diu-sec/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runSeed } from "../prisma/seed.js";

type AnyFn = ReturnType<typeof vi.fn>;
type UpsertCall = {
  where: Record<string, unknown>;
  create: Record<string, unknown>;
  update: Record<string, unknown>;
};
const SUPPORT_MODELS = [
  "execSession",
  "committeeMember",
  "magazineIssue",
  "article",
  "project",
  "hallOfFameEntry",
  "notice",
  "resource",
  "sponsor",
  "galleryAlbum",
  "galleryPhoto",
  "faq",
] as const;

function upserts(calls: Record<string, AnyFn>, name: string): UpsertCall[] {
  return calls[name].mock.calls.map((args) => args[0] as UpsertCall);
}

/** Exact bytes written by the reference seed's `seedImage` helper. */
function referenceSvg(label: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" role="img" aria-label="${label}"><rect width="800" height="600" fill="#0f172a"/><text x="400" y="310" fill="#e2e8f0" font-family="sans-serif" font-size="40" text-anchor="middle">${label}</text></svg>`;
}

async function expectSvg(url: unknown, label: string) {
  expect(String(url).startsWith("/uploads/")).toBe(true);
  const file = path.join(process.cwd(), "uploads", path.basename(String(url)));
  await expect(readFile(file, "utf8")).resolves.toBe(referenceSvg(label));
}

function mockPrisma() {
  const calls: Record<string, AnyFn> = {};
  const model = (name: string, methods: string[], returns: Record<string, unknown> = {}) => {
    const obj: Record<string, AnyFn> = {};
    for (const method of methods) {
      obj[method] = vi.fn(async (args: { where?: Record<string, unknown>; create?: Record<string, unknown> } = {}) => {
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
      findUnique: () => null,
    }),
    wing: model("wing", ["upsert"], {
      upsert: (args: { where?: Record<string, unknown>; create?: Record<string, unknown> }) => ({
        id: `wing-${String(args.where?.slug ?? "x")}`,
        ...args.create,
        slug: args.where?.slug ?? args.create?.slug,
      }),
    }),
    member: model("member", ["upsert", "create"], {
      upsert: (args: { where?: Record<string, unknown>; create?: Record<string, unknown> }) => ({
        id: `member-${String(args.where?.email ?? "x")}`,
        ...args.create,
      }),
    }),
    wingMember: model("wingMember", ["upsert"]),
    event: model("event", ["upsert"], {
      upsert: (args: { where?: Record<string, unknown>; create?: Record<string, unknown> }) => ({
        id: `event-${String(args.where?.slug ?? "x")}`,
        title: "Event",
        ...args.create,
        slug: args.where?.slug ?? args.create?.slug,
      }),
    }),
    registration: model("registration", ["upsert"]),
    certificate: model("certificate", ["upsert", "findUnique"], { findUnique: () => null }),
    execSession: model("execSession", ["upsert"], {
      upsert: (args: { where?: Record<string, unknown>; create?: Record<string, unknown> }) => ({
        id: `session-${String(args.where?.year ?? "x")}`,
        ...args.create,
      }),
    }),
    committeeMember: model("committeeMember", ["upsert"]),
    magazineIssue: model("magazineIssue", ["upsert", "findUnique"], { findUnique: () => null }),
    article: model("article", ["upsert"]),
    project: model("project", ["upsert"]),
    hallOfFameEntry: model("hallOfFameEntry", ["upsert"]),
    notice: model("notice", ["upsert"]),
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
    const { prisma, calls } = mockPrisma();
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
    const pendingEmails = upserts(calls, "member.upsert")
      .map((row) => row.create)
      .filter((c) => c?.status === "PENDING")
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
    const memberCreates = upserts(calls, "member.upsert").map((row) => row.create?.status).filter(Boolean);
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

  it("mirrors the reference executive sessions and committee roster", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    const sessions = upserts(calls, "execSession.upsert");
    expect(sessions).toHaveLength(2);
    expect(sessions[0].where).toEqual({ year: 2026 });
    expect(sessions[0].create).toMatchObject({ year: 2026, label: "2026 Executive Committee", isCurrent: true });
    expect(sessions[1].where).toEqual({ year: 2025 });
    expect(sessions[1].create).toMatchObject({ year: 2025, label: "2025 Executive Committee", archived: true });
    for (const row of sessions) expect(row.update).toEqual({});

    const members = upserts(calls, "committeeMember.upsert");
    expect(members).toHaveLength(5);
    expect(members.map((row) => row.create)).toEqual([
      expect.objectContaining({
        name: "DIU SEC President", title: "President", batch: "2022", order: 0,
        sessionId: "session-2026", socialLinks: { linkedin: "https://www.linkedin.com/" },
      }),
      expect.objectContaining({
        name: "DIU SEC General Secretary", title: "General Secretary", batch: "2022", order: 1,
        sessionId: "session-2026", socialLinks: { linkedin: "https://www.linkedin.com/" },
      }),
      expect.objectContaining({
        name: "Demo Vice President", title: "Vice President", batch: "2023", order: 2, sessionId: "session-2026",
      }),
      expect.objectContaining({
        name: "Demo Technical Lead", title: "Technical Lead", batch: "2023", order: 3, sessionId: "session-2026",
      }),
      expect.objectContaining({
        name: "Former President", title: "President", batch: "2021", order: 0, sessionId: "session-2025",
      }),
    ]);
    for (const row of members) {
      expect(String(row.where.id)).toMatch(/^c[a-z0-9]{24}$/);
      expect(row.update).toEqual({});
    }
  });

  it("mirrors the reference magazine issue and articles", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    const issues = upserts(calls, "magazineIssue.upsert");
    expect(issues).toHaveLength(1);
    expect(issues[0].where).toEqual({ id: "seed-magazine-issue-1" });
    expect(issues[0].create).toMatchObject({
      number: 1,
      title: "DIU SEC Tech Review 2026",
      featured: true,
      publishedAt: new Date("2026-10-15T00:00:00Z"),
    });
    expect(String(issues[0].create.pdfUrl)).toMatch(/^\/uploads\/.+\.pdf$/);

    const articles = upserts(calls, "article.upsert");
    expect(articles).toHaveLength(2);
    expect(articles[0].create).toMatchObject({
      id: "seed-article-1",
      title: "How our CP track prepares for ICPC",
      body: "Weekly contests, problem reviews and peer mentoring make the CP track a reliable path into competitive programming.\n\nMembers start with fundamentals, then move to regional-level problem sets.",
      authorName: "Jane Doe",
      authorEmail: "jane@diu.edu.bd",
      status: "APPROVED",
      issueId: "seed-magazine-issue-1",
    });
    expect(articles[1].create).toMatchObject({
      id: "seed-article-2",
      title: "Designing accessible club tools",
      body: "A short field guide to focus rings, semantic markup and readable contrast for student projects.",
      authorName: "John Roe",
      status: "SUBMITTED",
    });
  });

  it("mirrors the reference projects and hall of fame entries", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    const projects = upserts(calls, "project.upsert");
    expect(projects.map((row) => row.create)).toEqual([
      expect.objectContaining({
        id: "seed-project-cp-tracker",
        title: "CP Tracker",
        description: "Track solved problems, contests and weekly progress for the competitive programming track.",
        githubUrl: "https://github.com/diu-sec/cp-tracker",
        demoUrl: "https://sec.example/cp-tracker",
        techStack: ["Next.js", "TypeScript"],
        contributors: ["Jane Doe", "John Roe"],
        tags: ["cp", "dashboard"],
        status: "APPROVED",
        featured: true,
      }),
      expect.objectContaining({
        id: "seed-project-campus-map",
        title: "DIU Campus Map",
        description: "An interactive guide to labs, halls and common spaces for new Software Engineering students.",
        githubUrl: "https://github.com/diu-sec/campus-map",
        techStack: ["React", "Tailwind"],
        contributors: ["John Roe"],
        tags: ["web", "freshers"],
        status: "APPROVED",
        featured: false,
      }),
    ]);

    const entries = upserts(calls, "hallOfFameEntry.upsert");
    expect(entries.map((row) => row.create)).toEqual([
      expect.objectContaining({
        id: "seed-hof-icpc", category: "ICPC", title: "ICPC regional finalists",
        personName: "Jane Doe", year: 2026, description: "Qualified for the ICPC regional finals from DIU.", verified: true,
      }),
      expect.objectContaining({
        id: "seed-hof-gsoc", category: "GSOC", title: "Google Summer of Code contributor",
        personName: "John Roe", year: 2025, description: "Contributed to an open-source mentoring organisation.", verified: true,
      }),
      expect.objectContaining({
        id: "seed-hof-alumni", category: "ALUMNI", title: "Distinguished alumni spotlight",
        personName: "Ayesha Rahman", year: 2024, description: "Awaiting verification from the executive panel.", verified: false,
      }),
    ]);
  });

  it("mirrors the reference notices including pinned, expired and scheduled rows", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    expect(upserts(calls, "notice.upsert").map((row) => row.create)).toEqual([
      expect.objectContaining({
        id: "seed-notice-recruitment", title: "DIU SEC recruitment is open",
        body: "Applications for the 2026 batch are now open at /join.",
        category: "RECRUITMENT", pinned: true, publishAt: new Date("2026-11-01T00:00:00Z"),
      }),
      expect.objectContaining({
        id: "seed-notice-contest", title: "Weekly CP contest opens",
        body: "Registration for this week's contest is open until Thursday evening.",
        category: "CONTEST", pinned: false, publishAt: new Date("2026-11-25T00:00:00Z"),
      }),
      expect.objectContaining({
        id: "seed-notice-expired", title: "Old committee meeting",
        body: "This notice is kept to demonstrate the expired-notice filter.",
        category: "COMMITTEE", pinned: false, publishAt: new Date("2026-10-01T00:00:00Z"),
        expireAt: new Date("2026-11-01T00:00:00Z"),
      }),
      expect.objectContaining({
        id: "seed-notice-scheduled", title: "Winter workshop schedule",
        body: "The winter workshop schedule will be published next month.",
        category: "CAMPUS", pinned: false, publishAt: new Date("2026-12-01T00:00:00Z"),
      }),
    ]);
  });

  it("mirrors the reference resource values for every type", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    const resources = upserts(calls, "resource.upsert");
    expect(resources.map((row) => row.create)).toEqual([
      expect.objectContaining({
        id: "seed-resource-cp-sheet", type: "CP_SHEET", title: "DIU SEC CP problem sheet",
        url: "https://github.com/diu-sec/cp-sheet", tags: ["cp", "beginner"],
      }),
      expect.objectContaining({
        id: "seed-resource-roadmap", type: "ROADMAP", title: "Freshers' software engineering roadmap",
        url: "https://github.com/diu-sec/roadmap", tags: ["freshers", "roadmap"],
      }),
      expect.objectContaining({
        id: "seed-resource-github", type: "GITHUB_REPO", title: "Club open-source repositories",
        url: "https://github.com/diu-sec", tags: ["open-source", "projects"],
      }),
      expect.objectContaining({
        id: "seed-resource-interview", type: "INTERVIEW_GUIDE", title: "Technical interview guide",
        url: "https://github.com/diu-sec/interview-guide", tags: ["interview", "career"],
      }),
    ]);
    for (const type of RESOURCE_TYPES) expect(resources.some((row) => row.create.type === type)).toBe(true);
  });

  it("mirrors the reference sponsors and writes byte-identical SVG logos", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    const sponsors = upserts(calls, "sponsor.upsert");
    const expected = [
      { id: "seed-sponsor-partner", kind: "PARTNER", name: "Daffodil Software", websiteUrl: "https://www.daffodilsoft.com/", tier: "Gold", bio: "Industry partner supporting club workshops and project mentoring.", order: 0 },
      { id: "seed-sponsor-sponsor", kind: "SPONSOR", name: "DevTools Bangladesh", websiteUrl: "https://example.com/devtools", tier: "Silver", bio: "Sponsors contest prizes and community meetups.", order: 1 },
      { id: "seed-sponsor-advisor", kind: "FACULTY_ADVISOR", name: "Dr. SWE Advisor", websiteUrl: "https://swe.diu.edu.bd/", tier: "Advisor", bio: "Faculty advisor from the Department of Software Engineering (code 35).", order: 2 },
    ];
    expect(sponsors.map((row) => row.create)).toEqual(
      expected.map((row) => expect.objectContaining({ ...row, logoUrl: `/uploads/${row.id}.svg` })),
    );
    for (const kind of SPONSOR_KINDS) expect(sponsors.some((row) => row.create.kind === kind)).toBe(true);
    for (const [i, row] of sponsors.entries()) await expectSvg(row.create.logoUrl, expected[i].name);
  });

  it("mirrors the reference albums and photos and writes byte-identical SVG placeholders", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    const albums = upserts(calls, "galleryAlbum.upsert");
    const photos = upserts(calls, "galleryPhoto.upsert");
    const expected = [
      {
        id: "seed-album-orientation", title: "Orientation 2026", category: "ORIENTATION",
        captions: ["Welcome session", "Lab walkthrough"],
      },
      {
        id: "seed-album-contest", title: "Intra-university CP contest", category: "CONTEST",
        captions: ["Opening round", "Awards ceremony"],
      },
      {
        id: "seed-album-techfest", title: "Tech fest builds", category: "TECH_FEST",
        captions: ["Project demo", "Mentoring desk"],
      },
    ];
    expect(albums.map((row) => row.create)).toEqual(
      expected.map((row) => expect.objectContaining({
        id: row.id, title: row.title, category: row.category, coverUrl: `/uploads/${row.id}-cover.svg`,
      })),
    );
    expect(photos).toHaveLength(6);
    for (const [albumIndex, album] of expected.entries()) {
      await expectSvg(albums[albumIndex].create.coverUrl, album.title);
      for (const [photoIndex, caption] of album.captions.entries()) {
        const id = `${album.id}-photo-${photoIndex}`;
        expect(photos).toEqual(expect.arrayContaining([
          expect.objectContaining({
            where: { id },
            create: expect.objectContaining({ id, albumId: album.id, caption, order: photoIndex, url: `/uploads/${id}.svg` }),
          }),
        ]));
        await expectSvg(`/uploads/${id}.svg`, caption);
      }
    }
  });

  it("mirrors the reference FAQs", async () => {
    const { prisma, calls } = mockPrisma();
    await runSeed(prisma, { SEED_DEMO: "true" });

    expect(upserts(calls, "faq.upsert").map((row) => row.create)).toEqual([
      expect.objectContaining({
        id: "seed-faq-0",
        question: "Who can apply for DIU SEC membership?",
        answer: "Any DIU SWE student with a valid XXX-35-XXX ID and an institutional email.",
        order: 0,
      }),
      expect.objectContaining({
        id: "seed-faq-1",
        question: "Where are the club labs located?",
        answer: "The SWE labs are on the DIU campus; check the latest notice for the room number.",
        order: 1,
      }),
    ]);
  });

  for (const name of SUPPORT_MODELS.filter((model) => model !== "execSession")) {
    it(`keeps ${name} demo upserts non-destructive`, async () => {
      const { prisma, calls } = mockPrisma();
      await runSeed(prisma, { SEED_DEMO: "true" });
      for (const { where, create, update } of upserts(calls, `${name}.upsert`)) {
        expect(update).toEqual({});
        expect(typeof create.id).toBe("string");
        expect(where).toEqual({ id: create.id });
      }
    });
  }
});
