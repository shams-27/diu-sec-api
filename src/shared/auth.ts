import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { loadEnv, type AppEnv } from "../config/env.js";

/** OAuth `state` cookie name. */
export const OAUTH_STATE_COOKIE = "diu_sec_oauth_state";
/** OAuth state is short-lived: 10 minutes. */
export const OAUTH_STATE_MAX_AGE_SECONDS = 600;

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  publicSiteUrl: string;
  /** `${publicSiteUrl}/api/auth/callback` */
  redirectUri: string;
}

export interface GoogleProfile {
  sub?: string;
  email?: string;
  /** Google sends `email_verified`; verification requires it to be exactly true. */
  email_verified?: boolean;
  /** Non-authoritative passthrough; not used for verification. */
  verified?: boolean;
  name?: string;
  [key: string]: unknown;
}

/** Minimal fetch response shape. */
export interface FetchLikeResponse {
  ok: boolean;
  json: () => Promise<unknown>;
}
/** Minimal fetch shape so tests can inject a fake; real `fetch` satisfies it. */
export type FetchImpl = (input: string, init?: RequestInit) => Promise<FetchLikeResponse>;

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function isAppEnv(env: unknown): env is AppEnv {
  return typeof env === "object" && env !== null && "googleClientId" in env && "authSecret" in env;
}

/** Build Google OAuth config from `loadEnv()` output or a raw process env. */
export function getGoogleConfig(env?: NodeJS.ProcessEnv | AppEnv): GoogleConfig {
  const appEnv = isAppEnv(env) ? env : loadEnv(env ?? process.env);
  const publicSiteUrl = stripTrailingSlash(appEnv.publicSiteUrl);
  return {
    clientId: appEnv.googleClientId,
    clientSecret: appEnv.googleClientSecret,
    publicSiteUrl,
    redirectUri: `${publicSiteUrl}/api/auth/callback`,
  };
}

/** Full-page redirect URL to Google's authorize endpoint. */
export function googleAuthUrl(config: GoogleConfig, state: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    scope: "openid email profile",
    prompt: "select_account",
    access_type: "online",
    state,
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

function hmac(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Signed random OAuth state; verify with `verifyOAuthState`. */
export function signOAuthState(secret: string, now: Date = new Date()): string {
  const payload = { nonce: randomBytes(16).toString("base64url"), iat: Math.floor(now.getTime() / 1000) };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${hmac(body, secret)}`;
}

/** Verify OAuth state signature + 10-minute freshness. Never throws. */
export function verifyOAuthState(value: string, secret: string, now: Date = new Date()): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  const dot = value.lastIndexOf(".");
  if (dot <= 0 || dot === value.length - 1) return false;
  const body = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!safeEqual(sig, hmac(body, secret))) return false;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object") return false;
  const iat = (payload as { iat?: unknown }).iat;
  if (typeof iat !== "number" || !Number.isFinite(iat)) return false;
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (iat > nowSeconds) return false;
  return nowSeconds - iat <= OAUTH_STATE_MAX_AGE_SECONDS;
}

/** Exchange an authorization `code` for a Google profile; all network access goes through `fetchImpl`. */
export async function exchangeCode(
  code: string,
  config: GoogleConfig,
  fetchImpl: FetchImpl = fetch,
): Promise<GoogleProfile> {
  const tokenResponse = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: "authorization_code",
    }).toString(),
  });
  if (tokenResponse.ok === false) throw new Error("Google token exchange failed");
  const tokenBody = (await tokenResponse.json()) as { access_token?: unknown };
  const accessToken = typeof tokenBody.access_token === "string" ? tokenBody.access_token : "";

  const userinfoResponse = await fetchImpl(GOOGLE_USERINFO_URL, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (userinfoResponse.ok === false) throw new Error("Google userinfo request failed");
  return (await userinfoResponse.json()) as GoogleProfile;
}
