import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    faq: { findMany: vi.fn() },
    contactMessage: { create: vi.fn() },
    auditLog: { create: vi.fn(async (args: { data: Record<string, unknown> }) => args.data) },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

import { createApp } from "../src/app.js";
import { getFaqs } from "../src/features/faq/queries.js";
import { submitContact } from "../src/features/contact/service.js";
import { TOO_MANY } from "../src/features/members/service.js";
import { prisma } from "../src/shared/db.js";
import { HONEYPOT_FIELD, isBot } from "../src/shared/honeypot.js";

const validInput = {
  name: "Ada Lovelace",
  email: "ada@diu.edu.bd",
  message: "I would like to join the club this semester.",
};

const tx = {
  contactMessage: {
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "c1", ...data })),
  },
  auditLog: { create: vi.fn(async (args: { data: Record<string, unknown> }) => args.data) },
};

async function listen() {
  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

function auditData(): Record<string, unknown> {
  const data = vi.mocked(tx.auditLog.create).mock.calls[0][0].data;
  // writeAudit maps a null snapshot to an omitted key; both mean DB NULL.
  return { ...data, before: data.before ?? null };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.faq.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 1 }] as never);
  vi.mocked(prisma.$executeRaw).mockResolvedValue(0 as never);
  vi.mocked(prisma.$transaction).mockImplementation((async (fn: (t: typeof tx) => unknown) => fn(tx)) as never);
});

describe("GET /api/faq", () => {
  it("returns FAQs ordered by order with exactly the four DTO fields", async () => {
    // The mocked DB returns rows in the requested `order` sequence.
    vi.mocked(prisma.faq.findMany).mockResolvedValue([
      {
        id: "f1",
        question: "Who can join?",
        answer: "SWE students",
        order: 1,
        createdAt: new Date("2026-11-28T12:00:00Z"),
      },
      { id: "f2", question: "Where is the lab?", answer: "Lab 402", order: 2 },
    ] as never);

    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/faq`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { faqs: Record<string, unknown>[] };
      expect(prisma.faq.findMany).toHaveBeenCalledWith({ orderBy: { order: "asc" } });
      expect(body.faqs).toEqual([
        { id: "f1", question: "Who can join?", answer: "SWE students", order: 1 },
        { id: "f2", question: "Where is the lab?", answer: "Lab 402", order: 2 },
      ]);
      expect(body.faqs[1]).not.toHaveProperty("createdAt");
    } finally {
      server.close();
    }
  });

  it("getFaqs returns a page of mapped DTOs, including an empty list", async () => {
    await expect(getFaqs()).resolves.toEqual({ faqs: [] });
    vi.mocked(prisma.faq.findMany).mockResolvedValue([
      { id: "f1", question: "Who can join?", answer: "SWE students", order: 1 },
    ] as never);
    await expect(getFaqs()).resolves.toEqual({
      faqs: [{ id: "f1", question: "Who can join?", answer: "SWE students", order: 1 }],
    });
  });

  it("exposes no admin FAQ route", async () => {
    const { server, base } = await listen();
    try {
      expect((await fetch(`${base}/api/admin/faq`)).status).toBe(404);
      expect((await fetch(`${base}/api/admin/faq`, { method: "POST" })).status).toBe(404);
      expect((await fetch(`${base}/api/faq`, { method: "POST" })).status).toBe(404);
      expect(prisma.faq.findMany).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("contact honeypot and rate limit", () => {
  it("silently accepts a filled honeypot with no rate limit, write or audit", async () => {
    const bot = { ...validInput, [HONEYPOT_FIELD]: "https://spam.example" };
    expect(isBot(bot)).toBe(true);
    await expect(submitContact(bot, "127.0.0.1", prisma)).resolves.toEqual({ sent: true });
    // The shortcut precedes Zod: a bot with no valid fields is still silently accepted.
    await expect(submitContact({ [HONEYPOT_FIELD]: "spam" }, "127.0.0.1", prisma)).resolves.toEqual({ sent: true });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.contactMessage.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("returns { sent: true } over HTTP for a bot without writing", async () => {
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...validInput, [HONEYPOT_FIELD]: "spam" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sent: true });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("returns 429 with the shared TOO_MANY message before validating or writing", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 999 }] as never);
    await expect(submitContact({ bogus: true }, "127.0.0.1", prisma)).rejects.toMatchObject({
      status: 429,
      message: TOO_MANY,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.7" },
        body: JSON.stringify(validInput),
      });
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: TOO_MANY });
      expect(prisma.contactMessage.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("takes the honeypot field name only from HONEYPOT_FIELD", () => {
    const source = readFileSync("src/features/contact/service.ts", "utf8");
    expect(source).not.toMatch(/["']website["']/);
    expect(source).toMatch(/isBot/);
    expect(HONEYPOT_FIELD).toBe("website");
  });
});

describe("POST /api/contact", () => {
  it("rejects missing and short fields with 400 and no write", async () => {
    await expect(submitContact({}, "127.0.0.1", prisma)).rejects.toMatchObject({ status: 400 });
    await expect(
      submitContact({ name: "A", email: "not-an-email", message: "short" }, "127.0.0.1", prisma),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.contactMessage.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();

    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...validInput, message: "too short" }),
      });
      expect(response.status).toBe(400);
      expect(prisma.contactMessage.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("stores a valid message and audits CREATE with a null actor inside a transaction", async () => {
    await expect(submitContact(validInput, "127.0.0.1", prisma)).resolves.toEqual({ sent: true });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: expect.any(String),
    });
    expect(prisma.contactMessage.create).not.toHaveBeenCalled();
    expect(tx.contactMessage.create).toHaveBeenCalledWith({ data: validInput });
    expect(auditData()).toEqual(
      expect.objectContaining({
        actorId: null,
        actorEmail: validInput.email,
        action: "CREATE",
        entity: "ContactMessage",
        entityId: "c1",
        before: null,
        after: validInput,
      }),
    );
  });

  it("responds with only { sent: true } for a valid message", async () => {
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.9" },
        body: JSON.stringify(validInput),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sent: true });
      expect(tx.contactMessage.create).toHaveBeenCalledWith({ data: validInput });
    } finally {
      server.close();
    }
  });
});
