import { Router } from "express";
import { auditFilterSchema, nextUtcMidnight, type dto } from "@diu-sec/contracts";
import type { AuditLog, Prisma } from "@prisma/client";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";

export const auditRouter = Router();

function jsonSnapshot(value: AuditLog["before"]): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Explicit DTO: no raw Prisma row or Date leaves the route. */
export function toAuditLogDto(row: AuditLog & { actor?: { email: string } | null }): dto.AuditLogDto {
  return {
    id: row.id,
    actorId: row.actorId,
    actorEmail: row.actorEmail ?? row.actor?.email ?? null,
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    before: jsonSnapshot(row.before),
    after: jsonSnapshot(row.after),
    ip: row.ip ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

// GET /api/admin/audit — read-only, append-only log; `audit` module `read`.
auditRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "audit", "read");

    // Empty strings become undefined via auditFilterSchema preprocessing.
    const parsed = auditFilterSchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, "Invalid audit filters");
    const filters = parsed.data;

    const where: Prisma.AuditLogWhereInput = {
      action: filters.action,
      entity: filters.entity ? { contains: filters.entity, mode: "insensitive" } : undefined,
      OR: filters.email
        ? [
            { actor: { email: { equals: filters.email, mode: "insensitive" } } },
            { actorEmail: { equals: filters.email, mode: "insensitive" } },
          ]
        : undefined,
      // `to` is an exclusive next-UTC-midnight bound.
      createdAt: {
        gte: filters.from,
        lt: filters.to ? nextUtcMidnight(filters.to) : undefined,
      },
    };

    const rows = await prisma.auditLog.findMany({
      where,
      include: { actor: { select: { email: true } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.status(200).json({ rows: rows.map(toAuditLogDto) });
  }),
);
