import type { Prisma, PrismaClient } from "@prisma/client";
import type { Request } from "express";
import { HttpError } from "./errors.js";
import { prisma } from "./db.js";
import { assertCan, ForbiddenError, type Action, type Actor, type AdminActor, type AdminModule } from "./rbac.js";
import { readCookie, SESSION_COOKIE, verifySession, type SessionUser } from "./session.js";

export { ForbiddenError };

type Db = PrismaClient | Prisma.TransactionClient;

function authSecret(): string {
  return process.env.AUTH_SECRET?.trim() ?? "";
}

/**
 * Build a `SessionUser` for an email, refreshing `id`/`role`/`wingId` from the `User` row.
 * Falls back to `role: null`, `wingId: null`, `id: null` when no row exists.
 */
export async function sessionUserForEmail(
  email: string,
  name: string | null,
  db: Db = prisma,
): Promise<SessionUser> {
  const normalized = email.trim().toLowerCase();
  const row = await db.user.findUnique({ where: { email: normalized } });
  return {
    sub: normalized,
    email: normalized,
    name: row?.name ?? name ?? null,
    id: row?.id ?? null,
    role: row?.role ?? null,
    wingId: row?.wingId ?? null,
  };
}

/**
 * Authenticate a request: parse the session cookie, verify the signature,
 * re-read the `User` row so role/wingId are fresh, and attach `req.actor`.
 * Throws `HttpError(401)` when there is no valid session.
 */
export async function requireUser(req: Request, db: Db = prisma): Promise<AdminActor> {
  const token = readCookie(req, SESSION_COOKIE);
  const session = token ? verifySession(token, authSecret()) : null;
  if (!session) throw new HttpError(401, "Unauthorized");

  const user = await sessionUserForEmail(session.user.email, session.user.name, db);
  const actor: AdminActor = { id: user.id ?? "", role: user.role, wingId: user.wingId };
  req.actor = actor;
  return actor;
}

/** `assertCan()` guard for a module action; throws `ForbiddenError(403)`. */
export function requireModule(actor: Actor, module: AdminModule, action: Action, resourceWingId?: string | null): Actor {
  assertCan(actor, module, action, resourceWingId);
  return actor;
}
