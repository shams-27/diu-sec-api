import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** Prisma row shape; `createdAt` becomes an ISO string in the DTO. */
export type ProjectRow = Omit<dto.ProjectDto, "createdAt"> & { createdAt: Date };

export function toProject(project: ProjectRow): dto.ProjectDto {
  return {
    id: project.id,
    title: project.title,
    description: project.description,
    githubUrl: project.githubUrl,
    demoUrl: project.demoUrl,
    techStack: project.techStack,
    contributors: project.contributors,
    tags: project.tags,
    status: project.status,
    featured: project.featured,
    createdAt: project.createdAt.toISOString(),
  };
}

/** Public list: approved only, featured first then newest; one tag matches tags or techStack. */
export async function getProjectsPage(tag?: string, db: Db = prisma): Promise<{ projects: dto.ProjectDto[] }> {
  const projects = await db.project.findMany({
    where: {
      status: "APPROVED",
      ...(tag ? { OR: [{ tags: { has: tag } }, { techStack: { has: tag } }] } : {}),
    },
    orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
  });
  return { projects: projects.map(toProject) };
}

/** Admin list: every project, newest first. */
export async function getAdminProjects(db: Db = prisma): Promise<{ projects: dto.ProjectDto[] }> {
  const projects = await db.project.findMany({ orderBy: { createdAt: "desc" } });
  return { projects: projects.map(toProject) };
}
