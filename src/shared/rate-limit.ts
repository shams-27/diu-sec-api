import type { PrismaClient } from "@prisma/client";
import type { Request } from "express";
import { prisma } from "./db.js";

export const WINDOW_MS = 600_000; // 10 minutes
export const LIMIT = 30;
const CLEANUP_MS = 24 * 60 * 60 * 1000; // delete buckets older than 24 hours
let lastCleanup = 0;

/**
 * Shared Postgres counter: every app instance sees the same bucket.
 * Deployments must have the edge overwrite `x-forwarded-for`.
 */
export async function rateLimited(bucket: string, ip: string, db: PrismaClient = prisma): Promise<boolean> {
  const key = `${bucket}:${ip}`;
  const now = new Date();
  const cutoff = new Date(now.getTime() - WINDOW_MS);

  const rows = await db.$queryRaw<{ count: number }[]>`
    WITH input AS (SELECT ${key} AS key, ${now} AS now, ${cutoff} AS cutoff)
    INSERT INTO "RateLimitBucket" ("key", "windowStart", "count", "createdAt", "updatedAt")
    SELECT key, now, 1, now, now FROM input
    ON CONFLICT ("key") DO UPDATE SET
      "windowStart" = CASE WHEN "RateLimitBucket"."windowStart" <= (SELECT cutoff FROM input) THEN (SELECT now FROM input) ELSE "RateLimitBucket"."windowStart" END,
      "count" = CASE WHEN "RateLimitBucket"."windowStart" <= (SELECT cutoff FROM input) THEN 1 ELSE "RateLimitBucket"."count" + 1 END,
      "updatedAt" = (SELECT now FROM input)
    RETURNING "count"
  `;

  // Bound table growth without a scheduler; delete buckets older than 24 hours.
  if (now.getTime() - lastCleanup > 60 * 60 * 1000) {
    lastCleanup = now.getTime();
    await db.$executeRaw`DELETE FROM "RateLimitBucket" WHERE "windowStart" < ${new Date(now.getTime() - CLEANUP_MS)}`;
  }

  return Number(rows[0]?.count ?? 0) > LIMIT;
}

function headerString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** First `x-forwarded-for` value, then `x-real-ip`, then `"unknown"`. */
export function clientIp(req: Request): string {
  const forwarded = headerString(req.headers["x-forwarded-for"])?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const realIp = headerString(req.headers["x-real-ip"])?.trim();
  if (realIp) return realIp;
  return "unknown";
}
