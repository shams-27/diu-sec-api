import { describe, expect, it } from "vitest";
import { assertCan, can, ForbiddenError, type AdminActor, type Role } from "../src/shared/rbac.js";

describe("RBAC matrix", () => {
  it.each([
    ["SUPER_ADMIN", "members", "write", true, undefined],
    ["GENERAL_SECRETARY", "audit", "write", false, undefined],
    ["WING_LEAD", "members", "read", false, undefined], // no matching wing
    ["WING_LEAD", "members", "read", true, "w1"], // with matching resourceWingId
    ["PUBLICATION_EDITOR", "dashboard", "read", true, undefined],
    [null, "dashboard", "read", false, undefined],
  ])("resolves %s on %s/%s", (role, module, action, expected, resourceWingId) => {
    const actor: AdminActor = {
      id: "a1",
      role: role as Role | null,
      wingId: role === "WING_LEAD" ? "w1" : null,
    };
    expect(can(actor, module as never, action as never, resourceWingId as string | undefined)).toBe(expected);
  });

  it("denies a wing lead with no wingId even for own_read", () => {
    expect(can({ role: "WING_LEAD", wingId: null }, "members", "read", "w1")).toBe(false);
    expect(can({ role: "WING_LEAD", wingId: null }, "dashboard", "read", null)).toBe(false);
    expect(can({ role: "WING_LEAD", wingId: null }, "wings", "write", null)).toBe(false);
  });

  it("mirrors the reference matrix exactly", () => {
    const roles: Role[] = ["SUPER_ADMIN", "GENERAL_SECRETARY", "WING_LEAD", "PUBLICATION_EDITOR"];
    const expected: Record<string, string[]> = {
      dashboard: ["read", "read", "own_read", "read"],
      members: ["write", "write", "own_read", "none"],
      committee: ["write", "write", "none", "none"],
      wings: ["write", "write", "own_write", "none"],
      events: ["write", "write", "own_write", "none"],
      certificates: ["write", "write", "own_write", "none"],
      magazine: ["write", "write", "none", "write"],
      projects: ["write", "write", "write", "write"],
      hallOfFame: ["write", "write", "none", "write"],
      notices: ["write", "write", "none", "write"],
      resources: ["write", "write", "write", "none"],
      sponsors: ["write", "write", "none", "none"],
      gallery: ["write", "write", "none", "write"],
      access: ["write", "none", "none", "none"],
      audit: ["read", "read", "none", "none"],
    };

    // Derive observed access levels through can(): read vs write vs own_* vs none.
    for (const [module, levels] of Object.entries(expected)) {
      roles.forEach((role, i) => {
        const actor = { role, wingId: "w1" };
        const level = levels[i];
        const read = can(actor, module as never, "read", "w1");
        const write = can(actor, module as never, "write", "w1");
        const ownReadOther = can(actor, module as never, "read", "other");
        const ownWriteOther = can(actor, module as never, "write", "other");
        switch (level) {
          case "none":
            expect(read, `${role} ${module}`).toBe(false);
            expect(write, `${role} ${module}`).toBe(false);
            break;
          case "read":
            expect(read, `${role} ${module}`).toBe(true);
            expect(write, `${role} ${module}`).toBe(false);
            break;
          case "write":
            expect(read, `${role} ${module}`).toBe(true);
            expect(write, `${role} ${module}`).toBe(true);
            break;
          case "own_read":
            expect(read, `${role} ${module}`).toBe(true);
            expect(write, `${role} ${module}`).toBe(false);
            expect(ownReadOther, `${role} ${module}`).toBe(false);
            expect(can({ role, wingId: null }, module as never, "read", "w1")).toBe(false);
            break;
          case "own_write":
            expect(read, `${role} ${module}`).toBe(true);
            expect(write, `${role} ${module}`).toBe(true);
            expect(ownWriteOther, `${role} ${module}`).toBe(false);
            expect(ownReadOther, `${role} ${module}`).toBe(false);
            expect(can({ role, wingId: null }, module as never, "write", "w1")).toBe(false);
            break;
        }
      });
    }
  });

  it("assertCan throws ForbiddenError(403)", () => {
    expect(() => assertCan({ role: null }, "dashboard", "read")).toThrow(ForbiddenError);
    try {
      assertCan({ role: "WING_LEAD", wingId: "w1" }, "members", "read", "other");
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenError);
      expect((error as ForbiddenError).status).toBe(403);
    }
    expect(() => assertCan({ role: "SUPER_ADMIN" }, "audit", "read")).not.toThrow();
  });
});
