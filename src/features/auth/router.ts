import { Router } from "express";
import { loadEnv, siteUrl } from "../../config/env.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { getGoogleConfig, googleAuthUrl, OAUTH_STATE_COOKIE, OAUTH_STATE_MAX_AGE_SECONDS, signOAuthState, verifyOAuthState } from "../../shared/auth.js";
import { sessionUserForEmail } from "../../shared/require-user.js";
import {
  clearCookie,
  readCookie,
  serializeCookie,
  sessionCookieOptions,
  SESSION_COOKIE,
  verifySession,
} from "../../shared/session.js";
import { prisma } from "../../shared/db.js";
import { googleLogin } from "./service.js";

export const authRouter = Router();

function secret(): string {
  return process.env.AUTH_SECRET?.trim() ?? "";
}

// Full-page redirect to Google; `prompt=select_account`, `@diu.edu.bd` enforced at callback.
authRouter.get(
  "/google",
  asyncRoute(async (_req, res) => {
    const env = loadEnv();
    const config = getGoogleConfig(env);
    const state = signOAuthState(env.authSecret);
    res.append(
      "Set-Cookie",
      serializeCookie(OAUTH_STATE_COOKIE, state, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.publicSiteUrl.startsWith("https://"),
        path: "/",
        maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
      }),
    );
    res.redirect(302, googleAuthUrl(config, state));
  }),
);

authRouter.get(
  "/callback",
  asyncRoute(async (req, res) => {
    const env = loadEnv();
    const queryState = typeof req.query.state === "string" ? req.query.state : "";
    const cookieState = readCookie(req, OAUTH_STATE_COOKIE);

    // Always clear the state cookie; reject missing/invalid state before anything else.
    res.append("Set-Cookie", clearCookie(OAUTH_STATE_COOKIE, env.publicSiteUrl));

    if (!queryState || !cookieState || queryState !== cookieState || !verifyOAuthState(cookieState, env.authSecret)) {
      throw new HttpError(403, "Invalid OAuth state");
    }

    const code = typeof req.query.code === "string" ? req.query.code : "";
    if (!code) throw new HttpError(403, "Missing authorization code");

    // Failed exchange / unverified email / non-DIU email rejected before a session is issued.
    const login = await googleLogin(code, getGoogleConfig(env), env.authSecret);

    res.append("Set-Cookie", serializeCookie(SESSION_COOKIE, login.token, sessionCookieOptions(env.publicSiteUrl)));
    const origin = env.publicSiteUrl.replace(/\/+$/, "");
    res.redirect(302, login.user.role ? `${origin}/admin` : origin || "/");
  }),
);

// Re-read the User row; returns DB values, role/wingId null when no row exists.
authRouter.get(
  "/me",
  asyncRoute(async (req, res) => {
    const token = readCookie(req, SESSION_COOKIE);
    const session = token ? verifySession(token, secret()) : null;
    if (!session) throw new HttpError(401, "Unauthorized");
    const user = await sessionUserForEmail(session.user.email, session.user.name, prisma);
    res.status(200).json({ user });
  }),
);

authRouter.post("/logout", (_req, res) => {
  const url = siteUrl();
  res.append("Set-Cookie", clearCookie(SESSION_COOKIE, url));
  res.append("Set-Cookie", clearCookie(OAUTH_STATE_COOKIE, url));
  res.status(200).json({ ok: true });
});
