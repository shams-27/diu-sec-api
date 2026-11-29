export interface AppEnv {
  databaseUrl: string;
  authSecret: string;
  googleClientId: string;
  googleClientSecret: string;
  publicSiteUrl: string;
  superAdminEmail: string;
  seedDemo: boolean;
  bootstrapOnly: boolean;
}

/** Pure normalizer shared by env loading, PDFs and runtime route helpers. */
export function normalizeSiteUrl(value: string | undefined): string {
  return (value?.trim() || "http://localhost:4000").replace(/\/+$/, "");
}

/** Reads process.env on every call so request-time tests can change the URL. */
export function siteUrl(env: NodeJS.ProcessEnv = process.env): string {
  return normalizeSiteUrl(env.PUBLIC_SITE_URL);
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

export function loadEnv(env: NodeJS.ProcessEnv = process.env): AppEnv {
  return {
    databaseUrl: required(env, "DATABASE_URL"),
    authSecret: required(env, "AUTH_SECRET"),
    googleClientId: required(env, "AUTH_GOOGLE_ID"),
    googleClientSecret: required(env, "AUTH_GOOGLE_SECRET"),
    publicSiteUrl: siteUrl(env),
    superAdminEmail: (env.SUPER_ADMIN_EMAIL?.trim() || "president@diu.edu.bd").toLowerCase(),
    seedDemo: env.SEED_DEMO === "true",
    bootstrapOnly: env.BOOTSTRAP_ONLY === "true",
  };
}
