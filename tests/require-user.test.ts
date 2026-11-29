import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../src/shared/errors.js";
import { signSession, SESSION_COOKIE, type SessionUser } from "../src/shared/session.js";
import { ForbiddenError, requireModule, requireUser, sessionUserForEmail } from "../src/shared/require-user.js";

const savedEnv = { ...process.env };

const sessionUser: SessionUser = {
  sub: "president@diu.edu.bd",
  email: "president@diu.edu.bd",
  name: "President",
  id: "u1",
  role: "SUPER_ADMIN",
  wingId: null,
};

function mockDb(row: unknown) {
  return { user: { findUnique: vi.fn().mockResolvedValue(row) } } as never;
}

function requestWithCookie(cookie?: string) {
  return { headers: cookie ? { cookie } : {} } as never;
}

describe("requireUser", () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = "secret";
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("throws HttpError(401) when there is no session cookie", async () => {
    await expect(requireUser(requestWithCookie(), mockDb(null))).rejects.toMatchObject({ status: 401 });
    await expect(requireUser(requestWithCookie(), mockDb(null))).rejects.toBeInstanceOf(HttpError);
  });

  it("throws HttpError(401) for an invalid or expired session", async () => {
    const expired = signSession(sessionUser, "secret", new Date("2020-01-01T00:00:00Z"));
    await expect(
      requireUser(requestWithCookie(`${SESSION_COOKIE}=${expired}`), mockDb(null)),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      requireUser(requestWithCookie(`${SESSION_COOKIE}=garbage`), mockDb(null)),
    ).rejects.toMatchObject({ status: 401 });
    const wrongSecret = signSession(sessionUser, "other", new Date());
    await expect(
      requireUser(requestWithCookie(`${SESSION_COOKIE}=${wrongSecret}`), mockDb(null)),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("re-reads the User row and refreshes role and wingId", async () => {
    const token = signSession({ ...sessionUser, role: null, wingId: null }, "secret", new Date());
    const db = mockDb({ id: "u1", email: "president@diu.edu.bd", name: "President", role: "WING_LEAD", wingId: "w1" });
    const actor = await requireUser(requestWithCookie(`${SESSION_COOKIE}=${encodeURIComponent(token)}`), db);
    expect(actor.role).toBe("WING_LEAD");
    expect(actor.wingId).toBe("w1");
    expect(actor.id).toBe("u1");
  });

  it("falls back to role null and wingId null when no User row exists", async () => {
    const token = signSession(sessionUser, "secret", new Date());
    const actor = await requireUser(requestWithCookie(`${SESSION_COOKIE}=${encodeURIComponent(token)}`), mockDb(null));
    expect(actor.role).toBeNull();
    expect(actor.wingId).toBeNull();
  });
});

describe("sessionUserForEmail", () => {
  it("lowercases email, reads the DB row and falls back to nulls", async () => {
    const db = mockDb({ id: "u1", email: "president@diu.edu.bd", name: "DB Name", role: "WING_LEAD", wingId: "w1" });
    const user = await sessionUserForEmail("President@DIU.edu.bd", "Google Name", db);
    expect(user.email).toBe("president@diu.edu.bd");
    expect(user.role).toBe("WING_LEAD");
    expect(user.wingId).toBe("w1");
    expect(user.id).toBe("u1");
    expect((db as { user: { findUnique: ReturnType<typeof vi.fn> } }).user.findUnique).toHaveBeenCalledWith({
      where: { email: "president@diu.edu.bd" },
    });

    const none = await sessionUserForEmail("nobody@diu.edu.bd", "Nobody", mockDb(null));
    expect(none.role).toBeNull();
    expect(none.wingId).toBeNull();
    expect(none.id).toBeNull();
  });
});

describe("requireModule", () => {
  it("throws ForbiddenError(403) when can() denies", () => {
    expect(() => requireModule({ role: "WING_LEAD", wingId: "w1" }, "members", "write", "w2")).toThrow(ForbiddenError);
    try {
      requireModule({ role: null }, "dashboard", "read");
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as ForbiddenError).status).toBe(403);
    }
  });

  it("passes when can() allows", () => {
    expect(() => requireModule({ role: "SUPER_ADMIN" }, "audit", "read")).not.toThrow();
    expect(() => requireModule({ role: "WING_LEAD", wingId: "w1" }, "members", "read", "w1")).not.toThrow();
  });
});
