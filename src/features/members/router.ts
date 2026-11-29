import { Router } from "express";
import { memberFilterSchema, memberReviewSchema } from "@diu-sec/contracts";
import type { Prisma } from "@prisma/client";
import { writeAudit } from "../../shared/audit.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { prisma } from "../../shared/db.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { clientIp } from "../../shared/rate-limit.js";
import { renderMemberCardPdf, verifyCardToken } from "./card.js";
import { membersToCsv, reviewMember, type MemberCsvRow } from "./admin.js";
import { getMemberQueue, getPublicMember, getPublicMemberCard, memberWingScope } from "./queries.js";
import { submitMember } from "./service.js";

export const membersRouter = Router();

function secret(): string {
  return process.env.AUTH_SECRET?.trim() ?? "";
}

// Public membership application; abuse protection is the shared rate limit + honeypot.
membersRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const result = await submitMember(req.body, clientIp(req), prisma);
    if (!result.memberId) {
      // Honeypot bot: silently accepted, nothing written.
      res.status(200).json({ memberId: "", cardToken: "" });
      return;
    }
    res.status(201).json(result);
  }),
);

// GET /api/members/public/:memberId — card detail; email is the only contact field exposed.
membersRouter.get(
  "/public/:memberId",
  asyncRoute(async (req, res) => {
    const rawId = req.params.memberId;
    const id = typeof rawId === "string" ? rawId : "";
    const member = await getPublicMemberCard(id, prisma);
    if (!member) throw new HttpError(404, "Member not found");
    res.status(200).json(member);
  }),
);

// Digital Member ID Card PDF; token binds :id; re-checks current status.
membersRouter.get(
  "/:id/card.pdf",
  asyncRoute(async (req, res) => {
    const rawId = req.params.id;
    const id = typeof rawId === "string" ? rawId : "";
    const token = typeof req.query.token === "string" ? req.query.token : "";
    if (!verifyCardToken(token, id, secret())) throw new HttpError(403, "Invalid card token");

    const member = await getPublicMember(id, prisma);
    if (!member) throw new HttpError(404, "Member not found");
    // Current status decides validity; only PENDING/APPROVED render a card.
    if (member.status !== "PENDING" && member.status !== "APPROVED") throw new HttpError(403, "Member card is not active");

    const bytes = await renderMemberCardPdf(member);
    res
      .status(200)
      .set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="diu-sec-id-${member.studentId}.pdf"`,
        "Content-Length": String(bytes.byteLength),
      })
      .send(Buffer.from(bytes));
  }),
);

// ───────── Admin membership review & export (A-02; mounted at /api/admin/members) ─────────

export const adminMembersRouter = Router();

// GET /api/admin/members?status=&wingPrefId= — admin queue; wing leads forced to own wing.
adminMembersRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    const parsed = memberFilterSchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, "Invalid member filters");
    const members = await getMemberQueue(parsed.data, actor, prisma);
    res.status(200).json({ members });
  }),
);

// GET /api/admin/members/export[.csv] — same audited CSV handler on both URLs.
adminMembersRouter.get(
  ["/export", "/export.csv"],
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    const parsed = memberFilterSchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, "Invalid member filters");
    const filter = parsed.data;

    const wingScope = memberWingScope(actor, filter.wingPrefId ?? null);
    requireModule(actor, "members", "read", wingScope);

    const where: Prisma.MemberWhereInput = {};
    if (filter.status) where.status = filter.status;
    if (wingScope) where.wingPrefId = wingScope;

    const members = await prisma.member.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { wingPref: { select: { name: true } } },
    });

    const rows: MemberCsvRow[] = members.map((member) => ({
      studentId: member.studentId,
      name: member.name,
      email: member.email,
      batch: member.batch,
      wing: member.wingPref?.name ?? null,
      status: member.status,
      memberCardNo: member.memberCardNo,
    }));

    await writeAudit(
      { actorId: actor.id, action: "EXPORT", entity: "Member", after: { rows: rows.length, status: filter.status ?? null, wingId: wingScope } },
      prisma,
    );

    res
      .status(200)
      .set({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="diu-sec-members.csv"',
      })
      .send(membersToCsv(rows));
  }),
);

// POST /api/admin/members/:id/review { decision } — admin decision; `members` write, wing-scoped.
adminMembersRouter.post(
  "/:id/review",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "members", "write"); // authorize module before validating; resource-scoped assertCan runs in reviewMember
    const rawId = req.params.id;
    const id = typeof rawId === "string" ? rawId : "";
    const parsed = memberReviewSchema.safeParse({ memberId: id, decision: (req.body as { decision?: unknown } | undefined)?.decision });
    if (!parsed.success) throw new HttpError(400, "Invalid review decision");
    const member = await reviewMember(actor, parsed.data.memberId, parsed.data.decision, prisma);
    res.status(200).json(member);
  }),
);
