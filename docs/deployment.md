# Deployment — API

The Express API serves every `/api/*` endpoint and the local files under `/uploads`. Deploy **one** instance on a persistent host; uploads and generated certificate PDFs are local files, so horizontal scaling and serverless hosts are not supported.

## Prerequisites

- Node 22.18+ (or 24+), pnpm, PostgreSQL and a Google OAuth client. The web build's prerender script natively imports TypeScript, which requires type stripping (added in Node 22.18 and 23.6).
- Register `${PUBLIC_SITE_URL}/api/auth/callback` as an authorized redirect URI. Keep the old Next.js callback until cutover (see below).
- Use a stable public origin: it is used for OAuth callbacks, session cookies and certificate QR URLs.

## Environment

Copy `.env.example` to the host environment (never commit `.env`) and set:

| Variable | Notes |
|---|---|
| `DATABASE_URL` | Production PostgreSQL connection string. |
| `AUTH_SECRET` | `openssl rand -base64 32`; keep it stable across deploys. Used for signed sessions and OAuth state. |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Google OAuth client credentials. Sign-in accepts verified `@diu.edu.bd` addresses only. |
| `PUBLIC_SITE_URL` | Public origin without trailing slash. Defaults to `http://localhost:4000`. Callback: `${PUBLIC_SITE_URL}/api/auth/callback`. |
| `SUPER_ADMIN_EMAIL` | Real `@diu.edu.bd` account provisioned as Super Admin by the seed. |
| `SEED_DEMO` | Local/demo only. `true` adds demo members, events and certificates. |
| `BOOTSTRAP_ONLY` | `true` forces non-destructive bootstrap: create missing rows only. |

## First deploy

```bash
pnpm install --frozen-lockfile
pnpm prisma:generate
pnpm prisma migrate deploy
BOOTSTRAP_ONLY=true SUPER_ADMIN_EMAIL='<your-real-admin>@diu.edu.bd' pnpm prisma:seed
pnpm build
pnpm start
```

`pnpm prepare` compiles the local `@diu-sec/contracts` package during install; run it manually first if you installed with scripts disabled. `pnpm build` runs `tsc`, and `pnpm start` runs `node dist/server.js` (port 4000 by default). Later deploys run `pnpm prisma migrate deploy`, `pnpm build` and `pnpm start`. Use `pnpm prisma migrate deploy`, never `prisma db push`: migrations install the append-only `AuditLog` triggers, including the `BEFORE TRUNCATE` trigger.

The default seed and `BOOTSTRAP_ONLY=true` create only the Super Admin and five wings with non-destructive upserts; `BOOTSTRAP_ONLY` takes precedence over `SEED_DEMO`. Only `SEED_DEMO=true` adds demo content — do not use it in production.

## Reverse proxy

`GET /api/health` returns `{"status":"ok"}` and needs no database. Point the TLS proxy at the API on port 4000 for `/api` and `/uploads`. The proxy must **overwrite** `x-forwarded-for` with the real client address; shared Postgres rate limiting reads the first value, and a client-supplied header would bypass the public-form limits.

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:4000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location /uploads/ {
    proxy_pass http://127.0.0.1:4000;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

Do not use `$proxy_add_x_forwarded_for` here: it appends to a client-supplied value. The sibling `diu-sec-web` guide shows the same proxy paths in its nginx server block.

## Storage and backups

Mount a writable persistent volume at `uploads/` (relative to the repo root) and keep it across deploys. Certificate PDFs and uploaded images are written there and served from `/uploads`. Back up PostgreSQL with `pg_dump` and snapshot the uploads volume on the same schedule; test a restore before cutover. Audit rows are append-only — never update, delete or truncate them outside the audited application paths.

## Cutover from the Next.js app

1. Register `${PUBLIC_SITE_URL}/api/auth/callback` in Google OAuth, and keep `${NEXT_PUBLIC_SITE_URL}/api/auth/callback/google` authorized until cutover finishes.
2. Freeze writes on the old Next.js deployment (no applications, registrations or issuances) and redo its final backup.
3. Run `pnpm prisma migrate deploy` and `BOOTSTRAP_ONLY=true pnpm prisma:seed` against the shared database, then start this API.
4. Copy the old uploads directory onto the new host's `uploads/` volume before switching traffic.
5. Switch nginx to the new web deployment (see `docs/deployment.md` in the sibling `diu-sec-web` repo).
6. Smoke-test: `GET /api/health`, Google sign-in, `/join` application, certificate verify and an admin page.
7. Retire the old deployment only after the smoke tests pass; cookies from Auth.js are **not** migrated, so admins sign in again.

## Local verification

```bash
pnpm test && pnpm lint && pnpm typecheck && pnpm build
curl http://localhost:4000/api/health
```
