import type { Prisma, PrismaClient } from "@prisma/client";
import { noticeFilterSchema, type dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type NoticeRow = Omit<dto.NoticeDto, "createdAt" | "publishAt" | "expireAt"> & {
  publishAt: Date;
  expireAt: Date | null;
  createdAt: Date;
};

export function toNotice(notice: NoticeRow): dto.NoticeDto {
  return {
    id: notice.id,
    title: notice.title,
    body: notice.body,
    category: notice.category,
    pinned: notice.pinned,
    publishAt: notice.publishAt.toISOString(),
    expireAt: notice.expireAt?.toISOString() ?? null,
    createdAt: notice.createdAt.toISOString(),
  };
}

/** Public list: live notices only, optional category, pinned first then newest publish time. */
export async function getNoticesPage(
  category?: string,
  db: Db = prisma,
): Promise<dto.NoticeAdminDto> {
  const parsed = noticeFilterSchema.safeParse({ category });
  if (!parsed.success) throw new HttpError(400, "Invalid notice filter");
  const now = new Date();
  const notices = await db.notice.findMany({
    where: {
      publishAt: { lte: now },
      OR: [{ expireAt: null }, { expireAt: { gt: now } }],
      ...(parsed.data.category ? { category: parsed.data.category } : {}),
    },
    orderBy: [{ pinned: "desc" }, { publishAt: "desc" }],
  });
  return { notices: notices.map(toNotice), nowIso: now.toISOString() };
}

/** Admin list: every notice, same stable ordering as the public page. */
export async function getAdminNotices(db: Db = prisma): Promise<dto.NoticeAdminDto> {
  const now = new Date();
  const notices = await db.notice.findMany({ orderBy: [{ pinned: "desc" }, { publishAt: "desc" }] });
  return { notices: notices.map(toNotice), nowIso: now.toISOString() };
}
