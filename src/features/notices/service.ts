import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { hasUtcOffset, noticeSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { toNotice, type NoticeRow } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

function noticeSnapshot(row: NoticeRow): Prisma.InputJsonValue {
  const value = toNotice(row);
  return {
    id: value.id,
    title: value.title,
    body: value.body,
    category: value.category,
    pinned: value.pinned,
    publishAt: value.publishAt,
    expireAt: value.expireAt,
    createdAt: value.createdAt,
  };
}

export async function upsertNotice(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.NoticeDto; created: boolean }> {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  if (hasUtcOffset(raw.publishAt) || hasUtcOffset(raw.expireAt)) throw new HttpError(400, "Invalid notice");
  const parsed = noticeSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid notice");
  const value = parsed.data;
  const id = value.id ?? randomUUID();

  const create = {
    id,
    title: value.title,
    body: value.body,
    category: value.category,
    pinned: value.pinned,
    publishAt: value.publishAt,
    expireAt: value.expireAt ?? null,
  };
  const update: Prisma.NoticeUncheckedUpdateInput = {
    title: value.title,
    body: value.body,
    category: value.category,
    pinned: value.pinned,
    publishAt: value.publishAt,
  };
  if (value.expireAt !== undefined) update.expireAt = value.expireAt;

  return db.$transaction(async (tx) => {
    const before = await tx.notice.findUnique({ where: { id } });
    const created = !before;
    const effectiveExpiry = value.expireAt !== undefined ? value.expireAt : before?.expireAt ?? null;
    if (effectiveExpiry && effectiveExpiry <= value.publishAt) {
      throw new HttpError(400, "Expiry must be after the publish time");
    }
    const saved = await tx.notice.upsert({ where: { id }, create, update });
    await writeAudit(
      {
        actorId,
        action: created ? "CREATE" : "UPDATE",
        entity: "Notice",
        entityId: saved.id,
        before: before ? noticeSnapshot(before) : null,
        after: noticeSnapshot(saved),
      },
      tx,
    );
    return { saved: toNotice(saved), created };
  }, SERIALIZABLE);
}
