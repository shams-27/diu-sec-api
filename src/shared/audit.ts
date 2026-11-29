import { type AuditAction, type Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "./db.js";

export type { AuditAction } from "@prisma/client";

export interface AuditInput {
  actorId?: string | null;
  actorEmail?: string | null;
  action: AuditAction;
  entity: string;
  entityId?: string | null;
  before?: Prisma.InputJsonValue | null;
  after?: Prisma.InputJsonValue | null;
}

/** Call from EVERY mutation. Append-only: create only, never update or delete. */
export async function writeAudit(
  input: AuditInput,
  client?: PrismaClient | Prisma.TransactionClient,
): Promise<void> {
  await (client ?? prisma).auditLog.create({
    data: {
      actorId: input.actorId ?? null,
      actorEmail: input.actorEmail ?? null,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId ?? null,
      before: input.before ?? undefined,
      after: input.after ?? undefined,
    },
  });
}
