import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { projectReviewSchema, projectSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { toProject, type ProjectRow } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

/** DTO interfaces lack an index signature, so audit snapshots use plain object literals. */
function projectSnapshot(row: ProjectRow): Prisma.InputJsonValue {
  const value = toProject(row);
  return {
    id: value.id,
    title: value.title,
    description: value.description,
    githubUrl: value.githubUrl,
    demoUrl: value.demoUrl,
    techStack: value.techStack,
    contributors: value.contributors,
    tags: value.tags,
    status: value.status,
    featured: value.featured,
    createdAt: value.createdAt,
  };
}

/** GitHub links are validated by the shared URL schema; no network verification here. */
export async function upsertProject(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.ProjectDto; created: boolean }> {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid project");
  const value = parsed.data;
  const id = value.id ?? randomUUID();
  const fields = {
    title: value.title,
    description: value.description,
    githubUrl: value.githubUrl,
    demoUrl: value.demoUrl ?? null,
    techStack: value.techStack,
    contributors: value.contributors,
    tags: value.tags,
    status: value.status,
    featured: value.status === "REJECTED" ? false : value.featured,
  };

  return db.$transaction(async (tx) => {
    const before = await tx.project.findUnique({ where: { id } });
    const created = !before;
    const saved = await tx.project.upsert({ where: { id }, create: { id, ...fields }, update: fields });
    await writeAudit(
      {
        actorId,
        action: created ? "CREATE" : "UPDATE",
        entity: "Project",
        entityId: saved.id,
        before: before ? projectSnapshot(before) : null,
        after: projectSnapshot(saved),
      },
      tx,
    );
    return { saved: toProject(saved), created };
  }, SERIALIZABLE);
}

/** A rejected review always clears `featured`, even when the form sends it checked. */
export async function reviewProject(input: unknown, actorId: string, db: PrismaClient = prisma): Promise<dto.ProjectDto> {
  const parsed = projectReviewSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid project review");
  const { id, decision, featured } = parsed.data;
  const data = {
    status: decision === "APPROVE" ? ("APPROVED" as const) : ("REJECTED" as const),
    featured: decision === "APPROVE" ? featured : false,
  };

  return db.$transaction(async (tx) => {
    const before = await tx.project.findUnique({ where: { id } });
    if (!before) throw new HttpError(404, "Project not found");
    const saved = await tx.project.update({ where: { id }, data });
    await writeAudit(
      {
        actorId,
        action: decision,
        entity: "Project",
        entityId: id,
        before: projectSnapshot(before),
        after: projectSnapshot(saved),
      },
      tx,
    );
    return toProject(saved);
  }, SERIALIZABLE);
}
