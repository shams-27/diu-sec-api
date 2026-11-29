import type { Prisma, PrismaClient } from "@prisma/client";
import { isDiuEmail } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { exchangeCode, type FetchImpl, type GoogleConfig, type GoogleProfile } from "../../shared/auth.js";
import { sessionUserForEmail } from "../../shared/require-user.js";
import { signSession, type SessionUser } from "../../shared/session.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** `email_verified` must be exactly true. */
export function googleProfileVerified(profile: GoogleProfile): boolean {
  return profile.email_verified === true;
}

export interface GoogleLoginResult {
  /** Signed session token for the `SESSION_COOKIE`. */
  token: string;
  user: SessionUser;
}

/**
 * Verify a Google callback, issue a session, and audit `LOGIN`.
 * Rejects (403) a missing/invalid profile, unverified email, or non-DIU email
 * before any session is issued. `exchangeCode` failures propagate.
 */
export async function googleLogin(
  code: string,
  config: GoogleConfig,
  secret: string,
  db: Db = prisma,
  fetchImpl?: FetchImpl,
): Promise<GoogleLoginResult> {
  let profile: GoogleProfile;
  try {
    profile = await exchangeCode(code, config, fetchImpl);
  } catch {
    throw new HttpError(403, "Google sign-in failed");
  }

  if (!googleProfileVerified(profile)) {
    throw new HttpError(403, "Google email is not verified");
  }
  const email = typeof profile.email === "string" ? profile.email.trim().toLowerCase() : "";
  if (!email || !isDiuEmail(email)) {
    throw new HttpError(403, "Only @diu.edu.bd accounts can sign in");
  }

  const user = await sessionUserForEmail(email, typeof profile.name === "string" ? profile.name : null, db);
  const token = signSession(user, secret);

  await writeAudit(
    {
      actorId: user.id,
      actorEmail: user.email,
      action: "LOGIN",
      entity: "User",
      entityId: user.id,
    },
    db,
  );

  return { token, user };
}
