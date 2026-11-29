import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  committeeDeleteSchema,
  committeeMemberSchema,
  committeeReorderSchema,
  portraitUploadSchema,
  sessionActionSchema,
  sessionCreateSchema,
} from "@diu-sec/contracts";
import type { dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import type { AdminActor } from "../../shared/rbac.js";
import { removeImageUpload, saveImageUpload } from "../../shared/storage.js";
import { toCommitteeMember } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

function sessionSnapshot(session: { year: number; label: string; isCurrent: boolean; archived: boolean }) {
  return { year: session.year, label: session.label, isCurrent: session.isCurrent, archived: session.archived };
}

/** DTO interfaces lack an index signature, so audit snapshots use plain object literals. */
function memberSnapshot(member: Parameters<typeof toCommitteeMember>[0]): Prisma.InputJsonValue {
  const value = toCommitteeMember(member);
  return {
    id: value.id,
    sessionId: value.sessionId,
    name: value.name,
    title: value.title,
    batch: value.batch,
    photoUrl: value.photoUrl,
    socialLinks: value.socialLinks,
    order: value.order,
  };
}

export async function createSession(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<dto.SessionDto> {
  const parsed = sessionCreateSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid session");

  try {
    return await db.$transaction(async (tx) => {
      const created = await tx.execSession.create({ data: parsed.data });
      await writeAudit(
        { actorId: actor.id, action: "CREATE", entity: "ExecSession", entityId: created.id, after: parsed.data },
        tx,
      );
      return {
        id: created.id,
        year: created.year,
        label: created.label,
        isCurrent: created.isCurrent,
        archived: created.archived,
      };
    }, SERIALIZABLE);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new HttpError(409, "A session for that year already exists", { cause: error });
    }
    throw error;
  }
}

export async function actOnSession(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<dto.SessionDto> {
  const parsed = sessionActionSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid session action");
  const { sessionId, decision } = parsed.data;

  return db.$transaction(async (tx) => {
    const before = await tx.execSession.findUnique({ where: { id: sessionId } });
    if (!before) throw new HttpError(404, "Session not found");

    if (decision === "SET_CURRENT") await tx.execSession.updateMany({ data: { isCurrent: false } });
    const data =
      decision === "ARCHIVE"
        ? { archived: true, isCurrent: false }
        : decision === "UNARCHIVE"
          ? { archived: false }
          : { archived: false, isCurrent: true };
    const updated = await tx.execSession.update({ where: { id: sessionId }, data });
    await writeAudit(
      {
        actorId: actor.id,
        action: "UPDATE",
        entity: "ExecSession",
        entityId: sessionId,
        before: sessionSnapshot(before),
        after: data,
      },
      tx,
    );
    return {
      id: updated.id,
      year: updated.year,
      label: updated.label,
      isCurrent: updated.isCurrent,
      archived: updated.archived,
    };
  }, SERIALIZABLE);
}

export async function saveCommitteeMember(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<dto.CommitteeMemberDto> {
  const parsed = committeeMemberSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid committee member");
  const value = parsed.data;
  const id = value.id ?? randomUUID();
  const socialLinks = value.socialLinks ?? Prisma.DbNull;
  const data = {
    id,
    sessionId: value.sessionId,
    name: value.name,
    title: value.title,
    batch: value.batch ?? null,
    photoUrl: value.photoUrl ?? null,
    socialLinks,
    order: value.order,
  };

  return db.$transaction(async (tx) => {
    const before = await tx.committeeMember.findUnique({ where: { id } });
    const update: Prisma.CommitteeMemberUncheckedUpdateInput = {
      sessionId: data.sessionId,
      name: data.name,
      title: data.title,
      order: data.order,
    };
    // Omitted means preserve; explicit ""/null maps to a database NULL via the shared schema.
    if (value.batch !== undefined) update.batch = value.batch ?? null;
    if (value.photoUrl !== undefined) update.photoUrl = value.photoUrl ?? null;
    if (value.socialLinks !== undefined) {
      update.socialLinks = value.socialLinks === null ? Prisma.DbNull : value.socialLinks;
    }

    const saved = await tx.committeeMember.upsert({ where: { id }, create: data, update });
    const beforeDto = before ? toCommitteeMember(before) : null;
    await writeAudit(
      {
        actorId: actor.id,
        action: before ? "UPDATE" : "CREATE",
        entity: "CommitteeMember",
        entityId: saved.id,
        before: before ? memberSnapshot(before) : null,
        after: {
          id,
          sessionId: value.sessionId,
          name: value.name,
          title: value.title,
          batch: value.batch !== undefined ? value.batch ?? null : beforeDto?.batch ?? null,
          photoUrl: value.photoUrl !== undefined ? value.photoUrl ?? null : beforeDto?.photoUrl ?? null,
          socialLinks: value.socialLinks !== undefined ? value.socialLinks : beforeDto?.socialLinks ?? {},
          order: value.order,
        },
      },
      tx,
    );
    return toCommitteeMember(saved);
  }, SERIALIZABLE);
}

export async function deleteCommitteeMember(id: string, actor: AdminActor, db: PrismaClient = prisma): Promise<void> {
  const parsed = committeeDeleteSchema.safeParse({ id });
  if (!parsed.success) throw new HttpError(400, "Invalid committee member id");

  await db.$transaction(async (tx) => {
    const before = await tx.committeeMember.findUnique({ where: { id: parsed.data.id } });
    if (!before) throw new HttpError(404, "Committee member not found");
    await tx.committeeMember.delete({ where: { id: parsed.data.id } });
    await writeAudit(
      {
        actorId: actor.id,
        action: "DELETE",
        entity: "CommitteeMember",
        entityId: parsed.data.id,
        before: memberSnapshot(before),
      },
      tx,
    );
  }, SERIALIZABLE);
}

export async function reorderCommittee(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<void> {
  const parsed = committeeReorderSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid reorder list");
  const { sessionId, ids } = parsed.data;

  await db.$transaction(async (tx) => {
    const rows = await tx.committeeMember.findMany({ where: { id: { in: ids } }, select: { sessionId: true } });
    if (rows.length !== ids.length || rows.some((row) => row.sessionId !== sessionId)) {
      throw new HttpError(400, "Reorder list does not match this session");
    }
    for (const [order, id] of ids.entries()) {
      await tx.committeeMember.update({ where: { id }, data: { order } });
    }
    await writeAudit(
      { actorId: actor.id, action: "UPDATE", entity: "CommitteeOrder", entityId: sessionId, after: { ids } },
      tx,
    );
  }, SERIALIZABLE);
}

export async function uploadPortrait(dataUrl: unknown, actor: AdminActor): Promise<{ photoUrl: string }> {
  const parsed = portraitUploadSchema.safeParse({ dataUrl });
  if (!parsed.success) throw new HttpError(400, "Invalid portrait upload");
  const photoUrl = await saveImageUpload(parsed.data.dataUrl, "portrait");
  try {
    await writeAudit({ actorId: actor.id, action: "UPDATE", entity: "CommitteeMember", after: { photoUrl } });
  } catch (error) {
    await removeImageUpload(photoUrl);
    throw error;
  }
  return { photoUrl };
}
