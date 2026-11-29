import { Prisma, type PrismaClient } from "@prisma/client";
import { wingRosterSchema, wingUpdateSchema } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import type { AdminActor } from "../../shared/rbac.js";
import { requireModule } from "../../shared/require-user.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

async function loadWing(tx: Prisma.TransactionClient, wingId: string, actor: AdminActor) {
  const wing = await tx.wing.findUnique({ where: { id: wingId } });
  if (!wing) throw new HttpError(404, "Wing not found");
  requireModule(actor, "wings", "write", wing.id); // re-check against the persisted wing, never the raw body alone
  return wing;
}

async function assertApprovedMember(tx: Prisma.TransactionClient, memberId: string): Promise<void> {
  const member = await tx.member.findUnique({ where: { id: memberId }, select: { status: true } });
  if (!member || member.status !== "APPROVED") throw new HttpError(400, "Member not found or not approved");
}

async function demoteLead(tx: Prisma.TransactionClient, actor: AdminActor, wingId: string, memberId: string) {
  await tx.wingMember.updateMany({ where: { wingId, role: "LEAD" }, data: { role: "MEMBER" } });
  await writeAudit(
    {
      actorId: actor.id,
      action: "UPDATE",
      entity: "WingMember",
      entityId: `${wingId}:${memberId}`,
      before: { role: "LEAD" },
      after: { role: "MEMBER" },
    },
    tx,
  );
}

export async function updateWing(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<void> {
  requireModule(actor, "wings", "write", actor.wingId); // coarse scope before any body parsing
  const parsed = wingUpdateSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid wing");
  requireModule(actor, "wings", "write", parsed.data.wingId); // concrete scope after validation
  const { wingId, name, description, responsibilities, syllabusUrl, leadMemberId } = parsed.data;
  const data = { name, description, responsibilities, syllabusUrl: syllabusUrl ?? null };

  await db.$transaction(async (tx) => {
    const before = await loadWing(tx, wingId, actor);
    if (leadMemberId) await assertApprovedMember(tx, leadMemberId);

    const currentLead = await tx.wingMember.findFirst({
      where: { wingId: before.id, role: "LEAD" },
      select: { memberId: true },
    });
    const clearing = leadMemberId === null;
    const unchangedLead = leadMemberId === undefined || (!clearing && currentLead?.memberId === leadMemberId);
    const promotedFrom = leadMemberId && !unchangedLead
      ? await tx.wingMember.findUnique({
          where: { wingId_memberId: { wingId: before.id, memberId: leadMemberId } },
          select: { role: true },
        })
      : null;

    await tx.wing.update({ where: { id: before.id }, data });

    if (clearing) {
      if (currentLead) await demoteLead(tx, actor, before.id, currentLead.memberId);
    } else if (leadMemberId && !unchangedLead) {
      if (currentLead) await demoteLead(tx, actor, before.id, currentLead.memberId);
      await tx.wingMember.upsert({
        where: { wingId_memberId: { wingId: before.id, memberId: leadMemberId } },
        create: { wingId: before.id, memberId: leadMemberId, role: "LEAD" },
        update: { role: "LEAD" },
      });
      await writeAudit(
        {
          actorId: actor.id,
          action: promotedFrom ? "UPDATE" : "CREATE",
          entity: "WingMember",
          entityId: `${before.id}:${leadMemberId}`,
          before: promotedFrom ? { role: promotedFrom.role } : null,
          after: { role: "LEAD" },
        },
        tx,
      );
    }

    await writeAudit(
      {
        actorId: actor.id,
        action: "UPDATE",
        entity: "Wing",
        entityId: before.id,
        before: {
          name: before.name,
          description: before.description,
          responsibilities: before.responsibilities,
          syllabusUrl: before.syllabusUrl,
          leadMemberId: currentLead?.memberId ?? null,
        },
        after: { ...data, leadMemberId: leadMemberId === undefined ? (currentLead?.memberId ?? null) : leadMemberId },
      },
      tx,
    );
  }, SERIALIZABLE);
}

export async function updateRoster(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<void> {
  requireModule(actor, "wings", "write", actor.wingId); // coarse scope before any body parsing
  const parsed = wingRosterSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid roster change");
  requireModule(actor, "wings", "write", parsed.data.wingId); // concrete scope after validation
  const { wingId, memberId, role, decision } = parsed.data;

  await db.$transaction(async (tx) => {
    const wing = await loadWing(tx, wingId, actor);
    const key = { wingId_memberId: { wingId: wing.id, memberId } };
    const existing = await tx.wingMember.findUnique({ where: key, select: { role: true } });

    if (decision === "REMOVE") {
      if (!existing) return;
      await tx.wingMember.delete({ where: key });
      await writeAudit(
        {
          actorId: actor.id,
          action: "DELETE",
          entity: "WingMember",
          entityId: `${wing.id}:${memberId}`,
          before: { role: existing.role },
        },
        tx,
      );
      return;
    }

    await assertApprovedMember(tx, memberId);
    if (existing?.role === role) return; // no role change: no write and no audit row

    const previousLead = role === "LEAD"
      ? await tx.wingMember.findFirst({ where: { wingId: wing.id, role: "LEAD" }, select: { memberId: true } })
      : null;
    if (previousLead && previousLead.memberId !== memberId) {
      await demoteLead(tx, actor, wing.id, previousLead.memberId);
    }

    await tx.wingMember.upsert({
      where: key,
      create: { wingId: wing.id, memberId, role },
      update: { role },
    });
    await writeAudit(
      {
        actorId: actor.id,
        action: existing ? "UPDATE" : "CREATE",
        entity: "WingMember",
        entityId: `${wing.id}:${memberId}`,
        before: existing ? { role: existing.role } : null,
        after: { role },
      },
      tx,
    );
  }, SERIALIZABLE);
}
