import type { Prisma, PrismaClient } from "@prisma/client";
import { resourceFilterSchema, type dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type ResourceRow = Omit<dto.ResourceDto, "createdAt"> & { createdAt: Date };

export function toResource(resource: ResourceRow): dto.ResourceDto {
  return {
    id: resource.id,
    type: resource.type,
    title: resource.title,
    url: resource.url,
    tags: resource.tags,
    createdAt: resource.createdAt.toISOString(),
  };
}

/** Public list: newest first, optionally filtered by a valid resource type. */
export async function getResourcesPage(type?: string, db: Db = prisma): Promise<dto.ResourcePageDto> {
  const parsed = resourceFilterSchema.safeParse({ type });
  const resources = await db.resource.findMany({
    ...(parsed.success && parsed.data.type ? { where: { type: parsed.data.type } } : {}),
    orderBy: [{ createdAt: "desc" }],
  });
  return { resources: resources.map(toResource) };
}

/** Admin list: every resource, newest first. */
export async function getAdminResources(db: Db = prisma): Promise<dto.ResourcePageDto> {
  const resources = await db.resource.findMany({ orderBy: [{ createdAt: "desc" }] });
  return { resources: resources.map(toResource) };
}
