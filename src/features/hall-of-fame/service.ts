import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { hallOfFameSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { toHallOfFameEntry, type HallOfFameRow } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

function entrySnapshot(row: HallOfFameRow): Prisma.InputJsonValue {
  const value = toHallOfFameEntry(row);
  return {
    id: value.id,
    category: value.category,
    title: value.title,
    personName: value.personName,
    year: value.year,
    description: value.description,
    imageUrl: value.imageUrl,
    verified: value.verified,
    createdAt: value.createdAt,
  };
}

/** Omitted image/description URLs preserve stored values on update; the router resolves uploads first. */
export async function upsertHallOfFameEntry(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.HallOfFameEntryDto; created: boolean }> {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const parsed = hallOfFameSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid hall of fame entry");
  const value = parsed.data;
  const id = value.id ?? randomUUID();
  const hasVerified = Object.prototype.hasOwnProperty.call(raw, "verified");
  const clearsDescription = typeof raw.description === "string" && raw.description.trim() === "";
  const create = {
    id,
    category: value.category,
    title: value.title,
    personName: value.personName,
    year: value.year,
    description: value.description ?? null,
    imageUrl: value.imageUrl ?? null,
    verified: value.verified,
  };
  const update: Prisma.HallOfFameEntryUncheckedUpdateInput = {
    category: value.category,
    title: value.title,
    personName: value.personName,
    year: value.year,
  };
  if (hasVerified) update.verified = value.verified;
  if (clearsDescription) update.description = null;
  else if (value.description !== undefined) update.description = value.description;
  if (value.imageUrl !== undefined) update.imageUrl = value.imageUrl;

  return db.$transaction(async (tx) => {
    const before = await tx.hallOfFameEntry.findUnique({ where: { id } });
    const created = !before;
    if (!hasVerified && before) update.verified = before.verified;
    const saved = await tx.hallOfFameEntry.upsert({ where: { id }, create, update });
    await writeAudit(
      {
        actorId,
        action: created ? "CREATE" : "UPDATE",
        entity: "HallOfFameEntry",
        entityId: saved.id,
        before: before ? entrySnapshot(before) : null,
        after: entrySnapshot(saved),
      },
      tx,
    );
    return { saved: toHallOfFameEntry(saved), created };
  }, SERIALIZABLE);
}
