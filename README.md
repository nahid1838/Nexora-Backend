# Nexora API

Express and TypeScript backend for the Nexora digital marketplace. Phase 01 provides a health endpoint independent of the website and database. No public deployment yet.

## Start locally

Use Node.js 24 and npm 11. The local baseline is Node 24.18.1 with npm 11.16.0. Run these commands from this repository in PowerShell.

```powershell
npm.cmd ci
npm.cmd run dev
```

Use `npm` on macOS or Linux. Run `ci` on a fresh checkout or after lockfile changes. Stop the dev server with Ctrl+C before reinstalling on Windows because native files may be locked.

Open [localhost:5000/api/health](http://localhost:5000/api/health). A working process responds with HTTP 200 and `{"status":"ok"}`. This checks the web server only.

Copy `.env.example` to `.env` to override local settings. PORT defaults to 5000. SITE_ORIGIN defaults to http://localhost:3000 locally and is required when NODE_ENV is production. Use the exact website origin without a path or trailing slash. Restart after editing. A system environment variable takes precedence. Never commit real environment files.

Browser requests go through the Next.js /api rewrite. Requests with an Origin header must match SITE_ORIGIN. Server requests can omit it. This check does not establish identity. Future provider callbacks and authentication routes will need their own body and origin rules before generic middleware.

## Local database

Use the ignored .env in this folder. Set MONGODB_DB_NAME to nexora_dev or nexora_test and NODE_ENV to development or test. Put the private Atlas Node.js Drivers URI in MONGODB_URI. Use a dedicated database user, percent-encode credentials, keep TLS enabled and allow only the required network addresses. Never post this file or use a production database for the checks.

1. Run `npm run db:setup` on the isolated database. This installs the six validators and missing indexes and inserts missing categories by slug. Inspect schema or index conflicts before retrying. The script never drops existing definitions.
2. Run `npm run db:verify`. It expects the six marketplace collections and permits the four approved auth collections. It repeats the seed, writes temporary fixtures, checks transactions and reports query plans. Cleanup targets generated IDs only. An interrupted process can leave fixtures behind.
3. Start the API. GET /api/health/ready pings MongoDB. GET /api/categories lists active categories with approved product counts. GET /api/health stays independent. Neither startup nor ordinary requests perform setup.

The native driver reuses one pool per warm process. Better Auth uses getDatabase() and maps user to users. Run `npm test` for offline checks only.

## Authentication

1. Set BETTER_AUTH_URL equal to SITE_ORIGIN (http://localhost:3000 locally). Generate a unique random BETTER_AUTH_SECRET with at least 32 bytes of entropy for each environment. Keep the same value across restarts and instances. Keep it private and plan key rotation before changing it. Production requires HTTPS.
2. After db:setup, run `npm run auth:setup` to ensure the unique providerId + accountId index. The adapter handles its single-field indexes on initialization. Run `npm run auth:verify` against an isolated development database. This uses a temporary email identity, signs tokens, checks revocation, exercises blocking and removes its test data. The encrypted signing key remains.
3. Start Express and the client. Register through /register, refresh the homepage and sign out. Sign in at /login. Auth POST requests require JSON and the exact site Origin. The client uses the same-origin /api rewrite.
4. In browser network tools check GET /api/auth/get-session, GET /api/auth/token and GET /api/me after login. A valid session restores the member. The bearer is short-lived and checked against the live session. Logout invalidates previously issued bearers. Do not copy cookies, tokens or signing material into reports.

Google is optional. Configure a Google OAuth web client for http://localhost:3000 with redirect URI http://localhost:3000/api/auth/callback/google. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET together in the server environment and restart. Use the deployed HTTPS origin and matching callback for production. Automatic account linking is disabled. Validate the provider flow separately before relying on it.

## Local checks

Run the following commands in order.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server with automatic updates |
| `npm run lint` | Check code with ESLint |
| `npm run typecheck` | Check strict TypeScript without emitting JavaScript |
| `npm run build` | Produce the production build |
| `npm test` | Run a local HTTP smoke test on a free port |
| `npm start` | Serve the production build after building |

## How it fits together

- `src/app.ts` defines the Express app and its routes. Importing it does not start the production listener.
- `src/config/env.ts` validates configuration at startup. `src/server.ts` starts listening. Its `.js` imports match the JavaScript files TypeScript emits in `dist`.
- `src/middleware` assigns a request ID, checks origins and handles errors. The error response includes code, safe message, optional fields and requestId under error. Unexpected failures log only the ID, status and code. Avoid passing untrusted messages into ApiError.
- `src/modules/health` demonstrates a router and controller. Health preserves its original response. Future business modules should validate inputs, let controllers translate HTTP, place rules in services and scope database reads and writes in repositories. Create those files when the behavior exists.
- Ordinary reads will return {data}. Lists use readPagination and paginated from `src/shared/pagination.ts` to return {data, meta}. The default page is 1 and page size is 12, with a maximum of 50.
- `tests/health.test.mjs` loads the app with tsx and uses the built-in Node test runner to check the HTTP response.
- Development uses tsx watch. Production runs compiled JavaScript with Node. The project uses ESLint, typescript-eslint, TypeScript and the Express and Node type packages for development.

Use strict types, narrow unknown input and avoid explicit any. Name functions in camelCase, classes in PascalCase and module files by responsibility, such as health.routes.ts. Keep HTTP tests under tests/*.test.mjs. Check valid requests, invalid data and safe errors. Tests must close their own listeners.
