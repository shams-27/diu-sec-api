import { createHmac, timingSafeEqual } from "node:crypto";
import type { Role } from "@diu-sec/contracts";

/** Session cookie name shared with the web app. */
export const SESSION_COOKIE = "diu_sec_session";
/** 7 days, in seconds. */
export const SESSION_MAX_AGE_SECONDS = 604800;

export interface SessionUser {
  /** Stable subject; lowercase email. */
  sub: string;
  email: string;
  name: string | null;
  /** Prisma `User.id`; null when no User row exists. */
  id: string | null;
  role: Role | null;
  wingId: string | null;
}

export interface Session {
  user: SessionUser;
  /** Seconds since epoch. */
  iat: number;
  /** Seconds since epoch; `iat + SESSION_MAX_AGE_SECONDS`. */
  exp: number;
}

/** Input accepted by `signSession`; `sub` defaults to the lowercase email. */
export type SessionUserInput = Omit<SessionUser, "sub" | "id" | "role" | "wingId" | "name"> &
  Partial<Pick<SessionUser, "sub" | "id" | "role" | "wingId" | "name">>;

interface CookieRequest {
  headers: { cookie?: string | string[] | undefined };
}

function hmac(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** Sign `user` into a `body.signature` base64url-HMAC-SHA256 token. */
export function signSession(user: SessionUserInput, secret: string, now: Date = new Date()): string {
  const email = user.email.trim().toLowerCase();
  const iat = Math.floor(now.getTime() / 1000);
  const payload = {
    sub: user.sub ?? email,
    email,
    name: user.name ?? null,
    id: user.id ?? null,
    role: user.role ?? null,
    wingId: user.wingId ?? null,
    iat,
    exp: iat + SESSION_MAX_AGE_SECONDS,
  };
  const body = base64urlJson(payload);
  return `${body}.${hmac(body, secret)}`;
}

/** Verify signature + expiry; null on any failure. Never throws. */
export function verifySession(token: string, secret: string, now: Date = new Date()): Session | null {
  if (typeof token !== "string" || token.length === 0) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!safeEqual(sig, hmac(body, secret))) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.exp !== "number" || !Number.isFinite(p.exp)) return null;
  if (p.exp <= Math.floor(now.getTime() / 1000)) return null;
  if (typeof p.email !== "string" || p.email.length === 0) return null;
  if (typeof p.sub !== "string" || p.sub.length === 0) return null;

  const role =
    p.role === "SUPER_ADMIN" || p.role === "GENERAL_SECRETARY" || p.role === "WING_LEAD" || p.role === "PUBLICATION_EDITOR"
      ? p.role
      : null;

  return {
    user: {
      sub: p.sub,
      email: p.email,
      name: typeof p.name === "string" ? p.name : null,
      id: typeof p.id === "string" ? p.id : null,
      role,
      wingId: typeof p.wingId === "string" ? p.wingId : null,
    },
    iat: typeof p.iat === "number" ? p.iat : 0,
    exp: p.exp,
  };
}

/** Read a single cookie value from `req.headers.cookie`; null when absent. */
export function readCookie(req: CookieRequest, name: string): string | null {
  const header = req.headers.cookie;
  const raw = Array.isArray(header) ? header.join("; ") : (header ?? "");
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
}

/** Serialize a `Set-Cookie` header value. */
export function serializeCookie(name: string, value: string, options: Partial<SessionCookieOptions>): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? "/"}`];
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.sameSite) parts.push(`SameSite=${options.sameSite === "lax" ? "Lax" : options.sameSite}`);
  if (options.secure) parts.push("Secure");
  if (typeof options.maxAge === "number") parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  return parts.join("; ");
}

/** Serialize an expired `Set-Cookie` that clears `name`. */
export function clearCookie(name: string, siteUrl: string): string {
  const opts = sessionCookieOptions(siteUrl);
  return serializeCookie(name, "", { ...opts, maxAge: 0 });
}

/** Cookie attributes for the session cookie; `secure` only on https sites. */
export function sessionCookieOptions(siteUrl: string): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: siteUrl.startsWith("https://"),
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}
