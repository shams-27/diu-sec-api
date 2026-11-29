import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { resourceSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { toResource, type ResourceRow } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

function resourceSnapshot(row: ResourceRow): Prisma.InputJsonValue {
  const value = toResource(row);
  return {
    id: value.id,
    type: value.type,
    title: value.title,
    url: value.url,
    tags: value.tags,
    createdAt: value.createdAt,
  };
}

export async function upsertResource(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.ResourceDto; created: boolean }> {
  const parsed = resourceSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid resource");
  const value = parsed.data;
  const id = value.id ?? randomUUID();
  const create = { id, type: value.type, title: value.title, url: value.url, tags: value.tags };
  const update: Prisma.ResourceUncheckedUpdateInput = {
    type: value.type,
    title: value.title,
    url: value.url,
    tags: value.tags,
  };

  return db.$transaction(async (tx) => {
    const before = await tx.resource.findUnique({ where: { id } });
    const created = !before;
    const saved = await tx.resource.upsert({ where: { id }, create, update });
    await writeAudit(
      {
        actorId,
        action: created ? "CREATE" : "UPDATE",
        entity: "Resource",
        entityId: saved.id,
        before: before ? resourceSnapshot(before) : null,
        after: resourceSnapshot(saved),
      },
      tx,
    );
    return { saved: toResource(saved), created };
  }, SERIALIZABLE);
}
