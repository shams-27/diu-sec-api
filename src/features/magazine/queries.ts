import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

type IssueRow = {
  id: string;
  number: number;
  title: string;
  pdfUrl: string;
  coverUrl: string | null;
  featured: boolean;
  publishedAt: Date | null;
};

type ArticleRow = {
  id: string;
  title: string;
  body: string;
  authorName: string;
  issueId: string | null;
  status: "SUBMITTED" | "APPROVED" | "REJECTED";
  createdAt: Date;
};

export function toIssue(issue: IssueRow): dto.MagazineIssueDto {
  return {
    id: issue.id,
    number: issue.number,
    title: issue.title,
    pdfUrl: issue.pdfUrl,
    coverUrl: issue.coverUrl,
    featured: issue.featured,
    publishedAt: issue.publishedAt?.toISOString() ?? null,
  };
}

export function toArticle(article: ArticleRow): dto.MagazineArticleDto {
  return {
    id: article.id,
    issueId: article.issueId,
    title: article.title,
    body: article.body,
    authorName: article.authorName,
    status: article.status,
    createdAt: article.createdAt.toISOString(),
  };
}

/** Public list: published only, featured first then newest issue number. */
export async function getMagazinePage(db: Db = prisma): Promise<{ issues: dto.MagazineIssueDto[] }> {
  const issues = await db.magazineIssue.findMany({
    where: { publishedAt: { not: null } },
    orderBy: [{ featured: "desc" }, { number: "desc" }],
  });
  return { issues: issues.map(toIssue) };
}

/** Public detail: published issues only, with approved articles newest first. Null for drafts or missing issues. */
export async function getMagazineIssueDetail(
  issueId: string,
  db: Db = prisma,
): Promise<dto.MagazineIssueDetailDto | null> {
  const issue = await db.magazineIssue.findFirst({
    where: { id: issueId, publishedAt: { not: null } },
    include: { articles: { where: { status: "APPROVED" }, orderBy: { createdAt: "desc" } } },
  });
  if (!issue) return null;
  return { ...toIssue(issue), articles: issue.articles.map(toArticle) };
}

/** Admin payload: every issue with article counts, plus the moderation queue. */
export async function getMagazineAdminData(db: Db = prisma): Promise<dto.MagazineAdminDto> {
  const [issues, articles] = await Promise.all([
    db.magazineIssue.findMany({
      where: {},
      orderBy: { number: "desc" },
      include: { _count: { select: { articles: true } } },
    }),
    db.article.findMany({ where: { status: "SUBMITTED" }, orderBy: { createdAt: "desc" } }),
  ]);
  return {
    issues: issues.map((issue) => ({ ...toIssue(issue), articleCount: issue._count.articles })),
    articles: articles.map(toArticle),
  };
}
