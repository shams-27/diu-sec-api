import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { requireModule } from "../../shared/require-user.js";
import type { Actor } from "../../shared/rbac.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** Wing lead only ever counts their own wing; an empty id matches nothing. */
export function dashboardScopes(actor: Actor) {
  const own = actor.role === "WING_LEAD";
  const wingId = own ? (actor.wingId ?? "") : "";
  return {
    member: own ? { wingPrefId: wingId } : {},
    event: own ? { event: { wingId } } : {},
    wing: own ? { id: wingId } : {},
  };
}

/** A-01 dashboard counts + wing distribution. Server-enforced `dashboard` read; wing leads are force-scoped. */
export async function dashboardData(actor: Actor, db: Db = prisma): Promise<dto.DashboardDto> {
  requireModule(actor, "dashboard", "read", actor.wingId ?? null);

  const scope = dashboardScopes(actor);
  const [activeMembers, pendingApplications, eventRegistrations, issuedCertificates, grouped, wings] = await Promise.all([
    db.member.count({ where: { status: "APPROVED", ...scope.member } }),
    db.member.count({ where: { status: "PENDING", ...scope.member } }),
    db.registration.count({ where: { status: "CONFIRMED", ...scope.event } }),
    db.certificate.count({ where: scope.event }),
    db.member.groupBy({
      by: ["wingPrefId"],
      where: { status: "APPROVED", wingPrefId: { not: null }, ...scope.member },
      _count: { _all: true },
    }),
    db.wing.findMany({ where: scope.wing, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  return {
    cards: [
      { label: "Active members", value: activeMembers },
      { label: "Pending applications", value: pendingApplications },
      { label: "Event registrations", value: eventRegistrations },
      { label: "Issued certificates", value: issuedCertificates },
    ],
    chart: wings.map((wing) => ({
      name: wing.name,
      members: grouped.find((row) => row.wingPrefId === wing.id)?._count._all ?? 0,
    })),
  };
}
