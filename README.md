# Nexora API

Express and TypeScript backend for the Nexora digital marketplace.

## Vercel

Vercel imports the default Express handler from `src/app.ts`. Local development uses the listener in `src/server.ts`. Set `SITE_ORIGIN` and `BETTER_AUTH_URL` to the same HTTPS frontend origin without a path or trailing slash. Keep secrets in the server project's environment settings. Use the stable backend domain for the frontend's `API_ORIGIN` and Stripe's `/api/payments/webhook` endpoint.

After deploying the updated source, check `/api/health` for HTTP 200 and then `/api/health/ready` for database connectivity. Verify login through the frontend proxy and Stripe test webhook delivery separately.

### Large product ZIPs

Keep the existing Supabase product bucket private. Set its maximum file size to exactly 5 MiB (5,242,880 bytes). If MIME restrictions are enabled, allow application/zip. No new environment variables or browser credentials are needed.

For files over 4 MiB through 5 MiB the browser requests a seller-only upload URL, sends the ZIP to Supabase and submits the temporary ID with the listing. Express reads the temporary file, removes it, validates the archive and saves a separate private copy. Unfinished submissions may leave temporary files. Review abandoned objects under `staging/` after the upload window, keeping all permanent `products/` files intact. Never log signed URLs.

Release the backend first. Verify a large valid ZIP on create and replacement, a metadata-only edit, a rejected corrupt ZIP, and an authorized buyer download. Smaller files retain the existing multipart flow.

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

### Existing order collections from before Step 13.04

Run `npm run db:orders` on an existing development or test database before the general setup or verification scripts. It checks the previous or current order validator, adds missing order indexes and verifies the updated validator. It preserves existing documents and legacy payment constraints. Fresh databases use `npm run db:setup` directly.

Quote confirmation is read-only. Stripe test Checkout creates a pending order. The webhook and authenticated return checks verify payment before settlement.

### Private purchase downloads

An active Buyer can request `GET /api/orders/:id/downloads/:productId` with a valid session token for a completed, paid purchase. The server signs the purchased ZIP version for 60 seconds. Treat this URL as a temporary credential and never log it. The order records link issuance in `items[].lastAccessedAt`. Supabase transfers the bytes directly.

To run the optional private-storage integration check, set `MONGODB_DB_NAME` to `nexora_test` and `VERIFY_PRIVATE_DOWNLOAD` to `1` for the test process running `npm run products:verify`. This uses the configured private Supabase bucket, writes a small test ZIP at a new key, verifies the downloaded bytes after listing deletion and removes the temporary object. Leave the opt-in flag unset for ordinary tests.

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

## Phase 05 access checks

Run `npm test` for local guards, request validation and rate limiting. Use `npm run auth:verify` for token, cookie, login and revocation checks. Run `npm run security:verify` only in an isolated development or test database with the marketplace and auth indexes and no existing Admins. This suite creates temporary credential accounts and an approval fixture, verifies profile ownership, Seller eligibility and session invalidation, then races a demotion against a block. It cleans up its own records. Avoid concurrent operator work. If interrupted, check for abandoned test accounts before continuing.

Every protected endpoint requires an Authorization Bearer token obtained from /api/auth/token using the session cookie. Express verifies the Ed25519 signature against the configured Better Auth keys, issuer, audience, expiry and both IDs. It checks the unexpired session in MongoDB and reads the current user. When a valid browser session is also present its identity and session must agree with the token. Roles come from the database. Never paste a bearer token, cookie or secret into an issue or log.

| Endpoint | Checks |
| --- | --- |
| GET /api/me | Returns the current member summary |
| PATCH /api/me | Only name, HTTPS image, phone and bio. Send null to clear phone or bio. Identity comes from the session |
| PATCH /api/admin/users/:id/role | Admin only. Submit exactly one role field with Buyer, Seller or Admin. Seller requires an approved application and store |
| PATCH /api/admin/users/:id/status | Admin only. Submit exactly one status field with Active or Blocked |

Use verifyToken before verifyBuyer, verifySeller or verifyAdmin. Filter future resource queries by the server identity in response.locals.identity.userId. Every access change checks the operator again in a transaction, updates audit dates and actor IDs, and deletes the target's sessions. In a competing last-Admin removal, one transaction retries against the new state. A user whose sessions were revoked must log in again.

Expect 401 for stale credentials, 403 for a forbidden role, 404 for an absent target, 409 for conflicts, 422 for invalid fields and 429 for request limits. The API accepts up to 240 requests per minute per connecting address per process. Sign-in and signup share a tighter limit of 20. Member and Admin routes share a limit of 90. Keep frontend requests on the same origin. The JSON body cap is 100 KB. Logs omit request bodies, authorization values and raw provider errors.

### Provisioning the first Admin

This is a one-time trusted database operator procedure. No HTTP bootstrap or first-signup privilege exists.

1. Register the designated person normally. Verify account ownership independently. Email registration alone does not verify identity. Record the exact users._id and confirm that account.userId references that same BSON ObjectId.
2. Use an exclusive maintenance window with a single authorized operator and pause API writes. In a MongoDB transaction confirm there are no existing Admins, including blocked ones. Stop if any exist. Existing Admin recovery requires separate operator review.
3. Match only the confirmed ObjectId, Buyer role and Active status. Set role to Admin and roleChangedAt and updatedAt to the current UTC date. Increment accessRevision. Abort unless exactly one user matched. Delete all sessions for that user in the same transaction. Record the operator and approval outside the database. Never invent a roleChangedBy user for the bootstrap.
4. Commit, confirm one active Admin, restore traffic and require a fresh login. Check /api/me and /dashboard/admin. Use the authenticated Admin endpoints for later changes.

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
