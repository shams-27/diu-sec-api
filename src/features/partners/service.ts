import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { sponsorSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { toSponsor, type SponsorRow } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

function sponsorSnapshot(row: SponsorRow): Prisma.InputJsonValue {
  const value = toSponsor(row);
  return {
    id: value.id,
    kind: value.kind,
    name: value.name,
    logoUrl: value.logoUrl,
    websiteUrl: value.websiteUrl,
    tier: value.tier,
    bio: value.bio,
    order: value.order,
    createdAt: value.createdAt,
  };
}

/** The router resolves a base64 logo to a URL first; omitted URLs preserve stored values on update. */
export async function upsertSponsor(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.SponsorDto; created: boolean }> {
  const parsed = sponsorSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid sponsor");
  const value = parsed.data;
  const id = value.id ?? randomUUID();

  const create = {
    id,
    kind: value.kind,
    name: value.name,
    logoUrl: value.logoUrl ?? null,
    websiteUrl: value.websiteUrl ?? null,
    tier: value.tier ?? null,
    bio: value.bio ?? null,
    order: value.order,
  };
  const update: Prisma.SponsorUncheckedUpdateInput = { kind: value.kind, name: value.name, order: value.order };
  if (value.logoUrl !== undefined) update.logoUrl = value.logoUrl;
  if (value.websiteUrl !== undefined) update.websiteUrl = value.websiteUrl;
  if (value.tier !== undefined) update.tier = value.tier;
  if (value.bio !== undefined) update.bio = value.bio;

  return db.$transaction(async (tx) => {
    const before = await tx.sponsor.findUnique({ where: { id } });
    const created = !before;
    const saved = await tx.sponsor.upsert({ where: { id }, create, update });
    await writeAudit(
      {
        actorId,
        action: created ? "CREATE" : "UPDATE",
        entity: "Sponsor",
        entityId: saved.id,
        before: before ? sponsorSnapshot(before) : null,
        after: sponsorSnapshot(saved),
      },
      tx,
    );
    return { saved: toSponsor(saved), created };
  }, SERIALIZABLE);
}
