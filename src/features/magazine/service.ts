import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { articleModerationSchema, magazineIssueSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { toArticle, toIssue } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

function issueSnapshot(row: Parameters<typeof toIssue>[0]): Prisma.InputJsonValue {
  const value = toIssue(row);
  return {
    id: value.id,
    number: value.number,
    title: value.title,
    pdfUrl: value.pdfUrl,
    coverUrl: value.coverUrl,
    featured: value.featured,
    publishedAt: value.publishedAt,
  };
}

function articleSnapshot(row: Parameters<typeof toArticle>[0]): Prisma.InputJsonValue {
  const value = toArticle(row);
  return {
    id: value.id,
    issueId: value.issueId,
    title: value.title,
    body: value.body,
    authorName: value.authorName,
    status: value.status,
    createdAt: value.createdAt,
  };
}

/** Upload URLs are resolved by the router; omitted URLs preserve the stored values on update. */
export async function upsertMagazineIssue(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.MagazineIssueDto; created: boolean }> {
  const parsed = magazineIssueSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid magazine issue");
  const value = parsed.data;
  const id = value.id ?? randomUUID();

  const create = {
    id,
    number: value.number,
    title: value.title,
    pdfUrl: value.pdfUrl ?? "",
    coverUrl: value.coverUrl ?? null,
    featured: value.featured,
    publishedAt: value.publishedAt ?? null,
  };
  const update: Prisma.MagazineIssueUncheckedUpdateInput = {
    number: value.number,
    title: value.title,
    featured: value.featured,
  };
  if (value.pdfUrl !== undefined) update.pdfUrl = value.pdfUrl;
  if (value.coverUrl !== undefined) update.coverUrl = value.coverUrl ?? null;
  if (value.publishedAt !== undefined) update.publishedAt = value.publishedAt;

  try {
    return await db.$transaction(async (tx) => {
      const before = await tx.magazineIssue.findUnique({ where: { id } });
      if (!before && !value.pdfUrl) throw new HttpError(400, "An issue PDF is required");
      const created = !before;

      const saved = await tx.magazineIssue.upsert({ where: { id }, create, update });
      await writeAudit(
        {
          actorId,
          action: created ? "CREATE" : "UPDATE",
          entity: "MagazineIssue",
          entityId: saved.id,
          before: before ? issueSnapshot(before) : null,
          after: issueSnapshot(saved),
        },
        tx,
      );
      return { saved: toIssue(saved), created };
    }, SERIALIZABLE);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new HttpError(409, `Magazine issue number ${value.number} already exists`, { cause: error });
    }
    throw error;
  }
}

/** Approval requires an issue; optional title/body edits land in the same transaction as the audit row. */
export async function moderateArticle(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<dto.MagazineArticleDto> {
  const parsed = articleModerationSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid article moderation");
  const { id, decision, issueId, title, body } = parsed.data;
  const status = decision === "APPROVE" ? "APPROVED" : "REJECTED";
  const data: Prisma.ArticleUpdateInput = { status };
  if (decision === "APPROVE" && issueId) data.issue = { connect: { id: issueId } };
  if (title !== undefined) data.title = title;
  if (body !== undefined) data.body = body;

  return db.$transaction(async (tx) => {
    const before = await tx.article.findUnique({ where: { id } });
    if (!before) throw new HttpError(404, "Article not found");
    const saved = await tx.article.update({ where: { id }, data }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new HttpError(400, "Issue not found", { cause: error });
      }
      throw error;
    });
    await writeAudit(
      {
        actorId,
        action: decision,
        entity: "Article",
        entityId: id,
        before: articleSnapshot(before),
        after: { status, issueId: saved.issueId, ...(title !== undefined ? { title } : {}), ...(body !== undefined ? { body } : {}) },
      },
      tx,
    );
    return toArticle(saved);
  }, SERIALIZABLE);
}
