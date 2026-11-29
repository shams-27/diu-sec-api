import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDiuEmail } from "@diu-sec/contracts";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

import {
  exchangeCode,
  getGoogleConfig,
  googleAuthUrl,
  OAUTH_STATE_COOKIE,
  signOAuthState,
  verifyOAuthState,
  type GoogleConfig,
} from "../src/shared/auth.js";
import {
  readCookie,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  sessionCookieOptions,
  signSession,
  verifySession,
  type SessionUser,
} from "../src/shared/session.js";
import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";

const config: GoogleConfig = {
  clientId: "google-id",
  clientSecret: "google-secret",
  publicSiteUrl: "http://localhost:4000",
  redirectUri: "http://localhost:4000/api/auth/callback",
};

const user: SessionUser = {
  sub: "president@diu.edu.bd",
  email: "president@diu.edu.bd",
  name: "President",
  id: "u1",
  role: "SUPER_ADMIN",
  wingId: null,
};

const realFetch = globalThis.fetch;

function fakeFetch(payload: unknown, ok = true) {
  return vi.fn(async (input: unknown, init?: unknown) => {
    void init;
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) {
      return { ok: true, json: async () => ({ access_token: "token" }) };
    }
    if (url.includes("openidconnect.googleapis.com")) {
      return { ok, json: async () => payload };
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

describe("Google OAuth", () => {
  it("builds the Google authorize URL with the required params", () => {
    const url = new URL(googleAuthUrl(config, "state-123"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("access_type")).toBe("online");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("client_id")).toBe("google-id");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:4000/api/auth/callback");
  });

  it("reads Google config from loadEnv-compatible env", () => {
    const cfg = getGoogleConfig({
      DATABASE_URL: "postgres://x",
      AUTH_SECRET: "s",
      AUTH_GOOGLE_ID: "id",
      AUTH_GOOGLE_SECRET: "sec",
      PUBLIC_SITE_URL: "https://sec.diu.edu.bd",
    });
    expect(cfg.clientId).toBe("id");
    expect(cfg.clientSecret).toBe("sec");
    expect(cfg.publicSiteUrl).toBe("https://sec.diu.edu.bd");
    expect(cfg.redirectUri).toBe("https://sec.diu.edu.bd/api/auth/callback");
  });

  it("exchanges a code through the injected fetch", async () => {
    const profile = await exchangeCode("code", config, fakeFetch({ email: "person@gmail.com", email_verified: true }));
    expect(isDiuEmail(profile.email)).toBe(false);
    expect(profile.email_verified).toBe(true);
  });

  it("rejects a failed token exchange", async () => {
    const failing = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    await expect(exchangeCode("code", config, failing)).rejects.toThrow();
  });

  it("round-trips signed OAuth state and expires it after 10 minutes", () => {
    const now = new Date("2026-11-28T00:00:00Z");
    const value = signOAuthState("secret", now);
    expect(verifyOAuthState(value, "secret", new Date("2026-11-28T00:05:00Z"))).toBe(true);
    expect(verifyOAuthState(value, "secret", new Date("2026-11-28T00:11:00Z"))).toBe(false);
    expect(verifyOAuthState(value, "wrong", now)).toBe(false);
    expect(verifyOAuthState("garbage", "secret", now)).toBe(false);
  });
});

describe("session", () => {
  it("round-trips a signed session and expires it", () => {
    const token = signSession(user, "secret", new Date("2026-11-28T00:00:00Z"));
    expect(verifySession(token, "secret", new Date("2026-11-28T01:00:00Z"))?.user.email).toBe(user.email);
    expect(verifySession(token, "secret", new Date("2026-12-10T00:00:00Z"))).toBeNull();
    expect(verifySession(token, "wrong-secret")).toBeNull();
    expect(verifySession("garbage", "secret")).toBeNull();
  });

  it("emits every session payload claim with exp = now + 604800s", () => {
    const token = signSession(user, "secret", new Date("2026-11-28T00:00:00Z"));
    const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
    expect(payload).toMatchObject({
      sub: "president@diu.edu.bd",
      email: "president@diu.edu.bd",
      name: "President",
      id: "u1",
      role: "SUPER_ADMIN",
      wingId: null,
      iat: 1795824000,
      exp: 1795824000 + SESSION_MAX_AGE_SECONDS,
    });
    expect(SESSION_MAX_AGE_SECONDS).toBe(604800);
    expect(SESSION_COOKIE).toBe("diu_sec_session");
  });

  it("rejects a tampered payload", () => {
    const token = signSession(user, "secret", new Date("2026-11-28T00:00:00Z"));
    const [body, sig] = token.split(".");
    const forged = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    forged.role = "SUPER_ADMIN";
    forged.exp = 9999999999;
    const forgedToken = `${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${sig}`;
    expect(verifySession(forgedToken, "secret")).toBeNull();
  });

  it("reads cookies from a request header", () => {
    const req = { headers: { cookie: `a=1; ${SESSION_COOKIE}=token%20value; b=2` } };
    expect(readCookie(req as never, SESSION_COOKIE)).toBe("token value");
    expect(readCookie(req as never, "missing")).toBeNull();
    expect(readCookie({ headers: {} } as never, SESSION_COOKIE)).toBeNull();
  });

  it("sessionCookieOptions is httpOnly, lax, path /, maxAge 604800, secure only for https", () => {
    expect(sessionCookieOptions("http://localhost:4000")).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
      maxAge: SESSION_MAX_AGE_SECONDS,
    });
    expect(sessionCookieOptions("https://sec.diu.edu.bd").secure).toBe(true);
  });
});

function stubGoogle(payload: unknown, ok = true) {
  const google = fakeFetch(payload, ok);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown, init?: unknown) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com") || url.includes("openidconnect.googleapis.com") || url.includes("accounts.google.com")) {
        return google(input, init as never);
      }
      return realFetch(input as never, init as never);
    }),
  );
}

describe("auth router", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://x";
    process.env.AUTH_SECRET = "secret";
    process.env.AUTH_GOOGLE_ID = "google-id";
    process.env.AUTH_GOOGLE_SECRET = "google-secret";
    process.env.PUBLIC_SITE_URL = "http://localhost:4000";
    vi.mocked(prisma.user.findUnique).mockReset();
    vi.mocked(prisma.auditLog.create).mockReset();
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.unstubAllGlobals();
  });

  async function callbackWith() {
    const state = signOAuthState("secret", new Date());
    const { server, base } = await listen(createApp());
    try {
      const response = await realFetch(`${base}/api/auth/callback?state=${encodeURIComponent(state)}&code=code`, {
        redirect: "manual",
        headers: { cookie: `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}` },
      });
      return response;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it("GET /api/auth/google redirects to Google and sets a short-lived state cookie", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/auth/google`, { redirect: "manual" });
      expect(response.status).toBe(302);
      const location = response.headers.get("location") ?? "";
      expect(location.startsWith("https://accounts.google.com/o/oauth2/v2/auth")).toBe(true);
      const stateCookie = response.headers.get("set-cookie") ?? "";
      expect(stateCookie).toContain(`${OAUTH_STATE_COOKIE}=`);
      expect(stateCookie.toLowerCase()).toContain("httponly");
      const stateValue = new URL(location).searchParams.get("state") ?? "";
      expect(stateCookie).toContain(encodeURIComponent(stateValue));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects a callback with missing or invalid state", async () => {
    stubGoogle({ email: "president@diu.edu.bd", email_verified: true });
    const { server, base } = await listen(createApp());
    try {
      const noState = await realFetch(`${base}/api/auth/callback?code=code`);
      expect(noState.status).toBe(403);
      expect(noState.headers.get("set-cookie") ?? "").not.toContain(`${SESSION_COOKIE}=`);

      const state = signOAuthState("secret", new Date());
      const mismatch = await realFetch(`${base}/api/auth/callback?code=code&state=other`, {
        headers: { cookie: `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}` },
      });
      expect(mismatch.status).toBe(403);
      expect(mismatch.headers.get("set-cookie") ?? "").not.toContain(`${SESSION_COOKIE}=`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects a non-DIU Google profile before a session is issued", async () => {
    stubGoogle({ email: "person@gmail.com", email_verified: true, verified: true });
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const response = await callbackWith();
    expect(response.status).toBe(403);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).not.toContain(`${SESSION_COOKIE}=`);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("rejects an unverified Google profile", async () => {
    stubGoogle({ email: "president@diu.edu.bd", email_verified: false, verified: false });
    const response = await callbackWith();
    expect(response.status).toBe(403);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).not.toContain(`${SESSION_COOKIE}=`);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("rejects email_verified:false even when verified:true is also present", async () => {
    stubGoogle({ email: "president@diu.edu.bd", email_verified: false, verified: true });
    const response = await callbackWith();
    expect(response.status).toBe(403);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).not.toContain(`${SESSION_COOKIE}=`);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("audits LOGIN on callback and sets the session cookie", async () => {
    stubGoogle({ email: "President@diu.edu.bd", email_verified: true, name: "President" });
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "president@diu.edu.bd",
      name: "President",
      role: "SUPER_ADMIN",
      wingId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const response = await callbackWith();
    expect(response.status).toBe(302);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { email: "president@diu.edu.bd" } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "LOGIN", actorEmail: "president@diu.edu.bd" }),
      }),
    );
  });

  async function callbackFor(role: "SUPER_ADMIN" | null) {
    stubGoogle({ email: "president@diu.edu.bd", email_verified: true, name: "President" });
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "president@diu.edu.bd",
      name: "President",
      role,
      wingId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return callbackWith();
  }

  it("sends a signed-in admin to the admin dashboard after the OAuth callback", async () => {
    const response = await callbackFor("SUPER_ADMIN");
    expect(response.headers.get("location")).toBe("http://localhost:4000/admin");
  });

  it("keeps a roleless signed-in user on the public home page", async () => {
    const response = await callbackFor(null);
    expect(response.headers.get("location")).toBe("http://localhost:4000");
  });

  it("GET /api/auth/me refreshes role and wingId from the User row", async () => {
    const token = signSession({ ...user, role: null, wingId: null }, "secret", new Date());
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "president@diu.edu.bd",
      name: "President",
      role: "WING_LEAD",
      wingId: "w1",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/auth/me`, {
        headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.user.role).toBe("WING_LEAD");
      expect(body.user.wingId).toBe("w1");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("GET /api/auth/me returns role null and wingId null when no User row exists", async () => {
    const token = signSession({ ...user, role: null, wingId: null, id: null }, "secret", new Date());
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/auth/me`, {
        headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.user.role).toBeNull();
      expect(body.user.wingId).toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("GET /api/auth/me rejects a missing or invalid session with 401", async () => {
    const { server, base } = await listen(createApp());
    try {
      const missing = await fetch(`${base}/api/auth/me`);
      expect(missing.status).toBe(401);
      const invalid = await fetch(`${base}/api/auth/me`, { headers: { cookie: `${SESSION_COOKIE}=nope` } });
      expect(invalid.status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("POST /api/auth/logout clears both cookies", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/auth/logout`, { method: "POST" });
      expect(response.status).toBe(200);
      const setCookie = response.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${SESSION_COOKIE}=`);
      expect(setCookie).toContain(`${OAUTH_STATE_COOKIE}=`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
