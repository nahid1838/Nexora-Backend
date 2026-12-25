# Nexora Server — Backend API

Backend API for **Nexora — Digital Product Marketplace**, built with **Express 5**, **TypeScript**, and **MongoDB** (native driver).

Nexora is a multi-vendor marketplace where independent creators publish and sell digital products and customers discover, purchase, and securely download them. This service owns authentication verification, role-based authorization, catalog search, cart and checkout, Stripe payment settlement, private file delivery, reviews, dashboards, analytics, and AI-powered product recommendations.

- **Frontend repository:** <https://github.com/nahid1838/Nexora-Frontend>
- **Parent workspace README:** project overview, assignment details, and combined setup instructions live in the root `README.md` of the assignment workspace.

## Backend Architecture

The server follows a modular pattern. Each business capability lives in its own module:

```text
Request
  └─▶ Express app (src/app.ts)
        ├─▶ Global middleware: request ID, origin check, rate limits, JSON body limit
        ├─▶ Route module (for example modules/products/products.routes.ts)
        │     ├─▶ Authentication middleware: verifyToken, then verifyBuyer / verifySeller / verifyAdmin
        │     ├─▶ Input validation (Zod schemas / input readers)
        │     ├─▶ Service / domain logic (ownership checks, pricing, moderation rules)
        │     ├─▶ Repository / database access through getDatabase()
        │     └─▶ Integration adapters (Stripe, Supabase Storage, ImgBB, Gemini)
        └─▶ Central error handler → structured JSON error with requestId
```

- `src/app.ts` builds and exports the Express app without starting a listener. It is also the default export imported by Vercel.
- `src/server.ts` starts the local HTTP listener.
- `src/modules/*` holds route, service, repository, validation, and domain files grouped by feature.
- `src/middleware/*` contains request ID, origin validation, rate limiting, JWT verification, role checks, and error handling.
- `src/integrations/*` contains server-only adapters for Gemini, ImgBB, and Supabase Storage.
- `src/database/*` contains the shared connection pool, collection typing, validators, indexes, transactions, and setup/verification commands.

Response conventions:

- Ordinary success responses return `{ "data": ... }`.
- Paginated lists return `{ "data": [...], "meta": { ... } }` with a default page size of 12 and a maximum of 50.
- Errors return a structured body with `code`, a safe `message`, optional `fields`, and `requestId`.

## npm Dependencies

The lists below match `package.json` exactly.

### Runtime dependencies

| Package | Version | Purpose |
| --- | --- | --- |
| `express` | `^5.3.0` | HTTP framework and routing |
| `mongodb` | `^7.10.1` | Native MongoDB driver for Atlas |
| `better-auth` | `1.7.30` | Email/password and Google authentication, sessions, JWT plugin |
| `@better-auth/mongo-adapter` | `1.7.30` | Better Auth adapter for MongoDB |
| `jose` | `6.3.1` | JWT and JWKS verification |
| `stripe` | `23.4.0` | Stripe Checkout sessions and webhook verification |
| `@supabase/supabase-js` | `2.120.1` | Private Supabase Storage uploads and signed URLs |
| `zod` | `4.6.7` | Request and provider-response validation |
| `express-rate-limit` | `8.7.6` | Per-address/per-process request limiting |
| `multer` | `2.5.0` | Multipart upload handling |
| `sharp` | `0.35.6` | Image validation and processing before upload |
| `yauzl` | `3.4.0` | ZIP archive inspection for product files |
| `typescript` | `^5.9.3` | TypeScript compiler (devDependency) |
| `tsx` | `^4.23.16` | TypeScript execution for dev and scripts (devDependency) |
| `eslint` | `^10.17.0` | Linting (devDependency) |
| `typescript-eslint` | `^8.76.0` | TypeScript ESLint parser and rules (devDependency) |
| `@types/node` | `^26.6.12` | Node.js type definitions (devDependency) |
| `@types/express` | `^5.0.6` | Express type definitions (devDependency) |
| `@types/multer` | `2.3.0` | Multer type definitions (devDependency) |
| `@types/yauzl` | `3.4.0` | yauzl type definitions (devDependency) |

## API & Authentication Overview

### Authentication and Authorization

1. **Registration and login** are handled by Better Auth at `/api/auth/*` through the MongoDB adapter. Email/password is enabled, and Google is added only when both Google credentials are configured. New accounts are always created as `Buyer` with status `Active`; role and status are server-owned fields.
2. **Sessions and tokens.** Better Auth stores sessions in MongoDB and sets an HttpOnly session cookie. Its JWT plugin signs short-lived **Ed25519** tokens (5-minute expiry, issuer = the configured site URL, audience `nexora-api`, `sid` claim = session ID). The frontend obtains a token from `GET /api/auth/token` and sends it as `Authorization: Bearer <token>` on protected API requests.
3. **`verifyToken` middleware** verifies the token signature against Better Auth's configured keys using `jose`, checks issuer, audience, expiry, and token identifiers, confirms the session is still live and unexpired in MongoDB, and loads the current user. When a valid browser session is also present, its identity and session must agree with the token. Roles come from the database, never from the request. The verified identity is stored in `response.locals.identity`.
4. **Role middleware** runs after `verifyToken`: `verifyBuyer`, `verifySeller`, and `verifyAdmin` enforce exactly one of the three allowed roles for the route. Blocked accounts lose access immediately because their sessions are revocated.
5. **Ownership checks.** Services scope queries to `response.locals.identity.userId`. Admin access changes re-check the acting operator inside a transaction, update audit fields, and delete the target user's sessions. A competing last-Admin removal retries against the new state and cannot leave the platform without an active Admin.
6. **API errors:** `401` for missing/stale credentials, `403` for forbidden roles or blocked accounts, `404` for absent resources, `409` for conflicts, `422` for invalid input, `429` for rate limits.

### Endpoint Summary

All endpoints are prefixed with `/api`. Protected routes require the Bearer token described above.

#### System, public catalog, and AI

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Web process health check |
| `GET` | `/health/ready` | Public | Database connectivity check |
| `GET` | `/home` | Public | Homepage data: featured products, trending products, featured creators, and public reviews |
| `GET` | `/categories` | Public | Active categories with approved product counts |
| `GET` | `/products` | Public | Approved catalog with server-side search, filters (category, price range, rating, file type), sorting, and pagination |
| `GET` | `/products/compare?ids=...` | Public | Public details for one to three distinct products |
| `GET` | `/products/:id` | Public | Approved product details |
| `GET` | `/products/:id/reviews` | Public | Public reviews for an approved product |
| `GET` | `/creators/:id` | Public | Public creator storefront with paginated approved listings |
| `POST` | `/recommendations` | Public, rate-limited | AI-assisted product recommendations grounded in the available catalog |

#### Authentication and account

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/auth/sign-up/email` | Public | Email/password registration (Buyer by default) |
| `POST` | `/auth/sign-in/email` | Public | Email/password login |
| `POST` | `/auth/sign-in/social` | Public | Google sign-in when configured |
| `GET` | `/auth/callback/google` | Public | Google OAuth callback |
| `GET` | `/auth/get-session` | Session cookie | Current safe session summary |
| `GET` | `/auth/token` | Session cookie | Short-lived JWT for API authorization |
| `GET` | `/auth/jwks` | Public | Better Auth public key set |
| `POST` | `/auth/sign-out` | Session cookie | End the session |
| `GET` | `/me` | Authenticated | Current member summary |
| `PATCH` | `/me` | Authenticated | Update only permitted fields: name, HTTPS image URL, phone, bio |
| `POST` | `/images` | Authenticated | Validate and process one image, then upload it to ImgBB (when configured) |

#### Buyer routes

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/cart` | Buyer | Read the buyer's cart |
| `PUT` / `DELETE` | `/cart/:id` | Buyer | Add or remove an approved product in the cart |
| `GET` | `/wishlist` | Buyer | List saved products |
| `PUT` / `DELETE` | `/wishlist/:id` | Buyer | Add or remove a product from the wishlist |
| `POST` | `/checkout/quote` | Buyer | Calculate and validate subtotal, discount, and final amount |
| `POST` | `/payments/init` | Buyer | Create the order and Stripe Checkout session |
| `POST` | `/payments/reconcile` | Buyer | Reconcile a returned checkout against Stripe |
| `GET` | `/orders` | Buyer | List the buyer's own orders |
| `GET` | `/orders/:id` | Buyer | Own order details and transaction information |
| `POST` | `/orders/:id/resume` | Buyer | Resume an open Stripe Checkout session |
| `GET` | `/orders/:id/downloads/:productId` | Buyer | Issue a short-lived signed download URL for a paid purchase |
| `GET` | `/reviews/me` | Buyer | The buyer's own reviews |
| `POST` | `/products/:id/reviews` | Buyer | Create a review for a verified purchase |
| `PATCH` / `DELETE` | `/reviews/:id` | Buyer | Update or delete the buyer's own review |
| `GET` | `/dashboard/buyer` | Buyer | Buyer overview statistics and recent activity |
| `POST` | `/applications` | Buyer | Submit a seller application |
| `GET` | `/applications/me` | Authenticated | Current user's seller application status |

#### Seller routes

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/dashboard/seller` | Seller | Overview statistics, monthly sales/earnings, best sellers |
| `GET` | `/dashboard/seller/sales` | Seller | Paginated seller sales lines (gross, commission, net) |
| `GET` | `/dashboard/seller/earnings` | Seller | Earnings summary (10% platform commission, 90% seller share) |
| `GET` | `/dashboard/seller/earnings/transactions` | Seller | Paginated verified earnings history |
| `GET` | `/dashboard/seller/reviews` | Seller | Reviews for the seller's products, filterable by product and rating |
| `GET` | `/dashboard/seller/reviews/products` | Seller | Seller's products available for the review filter |
| `GET` | `/seller/products` | Seller | List the seller's own products |
| `GET` | `/seller/products/:id` | Seller | Own product details |
| `POST` | `/seller/products/uploads` | Seller | Request a staged Supabase upload URL for large product ZIPs |
| `POST` | `/seller/products` | Seller | Create a product listing (starts Pending) |
| `PATCH` | `/seller/products/:id` | Seller | Update own product; material changes return it to Pending |
| `DELETE` | `/seller/products/:id` | Seller | Archive own product |
| `GET` / `PATCH` | `/me/seller` | Seller | Read or update seller profile and store information |

#### Admin routes

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/dashboard/admin` | Admin | Platform overview, monthly sales/revenue, registrations, category distribution |
| `GET` | `/admin/users` | Admin | Paginated user directory |
| `GET` | `/admin/users/:id` | Admin | User details |
| `PATCH` | `/admin/users/:id/role` | Admin | Change role within Buyer, Seller, Admin (Seller requires approved application) |
| `PATCH` | `/admin/users/:id/status` | Admin | Block or unblock a user |
| `GET` | `/admin/applications` | Admin | Seller applications queue |
| `GET` | `/admin/applications/:id` | Admin | Seller application details |
| `PATCH` | `/admin/applications/:id` | Admin | Approve (promotes to Seller) or reject an application |
| `GET` | `/admin/products` | Admin | All products regardless of status |
| `GET` | `/admin/products/:id` | Admin | Product moderation details |
| `PATCH` | `/admin/products/:id/status` | Admin | Approve, reject (with reason), or archive a product |
| `DELETE` | `/admin/products/:id` | Admin | Delete a product |
| `GET` | `/admin/orders` | Admin | All orders with search and status filters |
| `GET` | `/admin/orders/:id` | Admin | Order details and activity |
| `GET` | `/admin/payments` | Admin | All payments with search and status filters |
| `GET` | `/admin/payments/:id` | Admin | Sanitized payment validation details |
| `GET` | `/admin/reviews` | Admin | All reviews |
| `DELETE` | `/admin/reviews/:id` | Admin | Remove a review with a required moderation reason |

#### Stripe webhook

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/payments/webhook` | Stripe signature | Verify and process Stripe events using the raw request body |

The webhook is registered before the browser origin check because Stripe signs the exact request bytes. It is authenticated by verifying the Stripe signature and secret, not by a browser origin.

### Rate Limiting and Request Protections

- General API limit: up to 240 requests per minute per connecting address per process.
- Sign-in and sign-up share a limit of 20; member/admin routes share a limit of 90; checkout and order routes are limited to 90; payment routes to 30; recommendations to 10; upload endpoints have dedicated limits.
- JSON bodies are capped at 100 KB; the Stripe webhook raw body is capped at 256 KB.
- Requests carrying an `Origin` header must match `SITE_ORIGIN`.

## Database & Storage Integrations

### MongoDB Atlas

- One shared native-driver connection pool is reused per warm process. Transactions use snapshot reads, majority writes, and a deadline.
- **Marketplace collections:** `users` (shared with Better Auth, including embedded cart, wishlist, and seller store fields), `categories`, `products`, `sellerApplications`, `orders`, and `reviews`.
- Better Auth adds its own adapter-managed collections alongside the marketplace collections.
- Validators and indexes are applied with `npm run db:setup`, which also seeds missing categories by slug. It never drops existing definitions.
- Dashboard statistics, platform home data, and seller/admin reports are computed with **MongoDB aggregation pipelines**; dashboards never download raw collections to compute totals on the client.
- Indexes cover frequent catalog, order, review, application, and dashboard queries. `npm run db:verify` checks collections, validators, transactions, and query plans using temporary fixtures on an isolated database.

### Supabase Storage (private product files)

- Product files are stored in a **private Supabase Storage bucket**; MongoDB stores only the storage key.
- `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `SUPABASE_PRIVATE_BUCKET` are server-only. Storage is initialized lazily so other routes still work when these variables are blank.
- Files up to 4 MiB upload through the normal authenticated multipart flow. Larger ZIPs (above 4 MiB up to 5 MiB) use a seller-only signed staging URL (`staging/` prefix); Express reads the temporary object, removes it, validates the archive, and writes a separate permanent copy.
- The private bucket must have a file size limit of exactly **5 MiB (5,242,880 bytes)**; allow `application/zip` if MIME restrictions are enabled.
- Purchase downloads sign a URL for **60 seconds** only after verifying the requester owns a completed, paid order containing that product. Signed URLs are treated as temporary credentials and never logged.
- Unfinished large uploads may leave temporary objects under `staging/`; review those objects after the upload window and remove them, keeping permanent `products/` objects intact.

### ImgBB (public images)

- Profile photos, product thumbnails, and preview images can be uploaded through `POST /api/images`.
- Images are validated and processed with Sharp (format and size restrictions) before being sent to ImgBB using `IMGBB_API_KEY`.
- Uploads are disabled with a service-unavailable response when the key is blank.

### Stripe (test mode)

- Checkout is created on the server with server-side product prices; order totals are recalculated and validated before payment.
- A pending order and Stripe Checkout session are created together. The browser is redirected to Stripe's hosted Checkout.
- `POST /api/payments/webhook` verifies the Stripe signature against `STRIPE_WEBHOOK_SECRET`, and both webhook and authenticated return paths reconcile the order against Stripe's authoritative session state before marking it paid.
- Settlement is idempotent and records the verified payment for buyer downloads, seller sales, and earnings. Admin users cannot mark unverified orders as paid.
- Seller earnings use a **10% platform commission** and **90% seller share** on verified paid sales.

### Gemini AI (recommendations)

- `POST /api/recommendations` validates and bounds the shopper's query, extracts optional category and price constraints, and loads real approved catalog candidates.
- Gemini ranks those candidates through the server-side `GEMINI_API_KEY` (default model `gemini-3.5-flash-lite`, override with `GEMINI_MODEL`). The request uses a response schema, a 12-second timeout, and returns at most five picks with short reasons.
- Returned IDs are validated against the supplied candidates; results are re-read from the database so only current, publicly available products are sent to the browser.
- If AI is not configured, times out, or fails, the API returns `mode: "fallback"` with ordinary catalog matches and a clear user-facing notice; no query is stored or logged.

## Environment Variables

Copy `.env.example` to `.env` and fill in real values locally. Only names and safe descriptions are listed here; never commit real environment files or secrets.

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | Yes | `development`, `test`, or `production`. |
| `PORT` | No | Express listener port, integer 1–65535; defaults to `5000`. |
| `SITE_ORIGIN` | Yes in production | Exact browser origin of the frontend, with no trailing slash or path. Defaults to `http://localhost:3000` when `NODE_ENV` is not `production`. |
| `MONGODB_DB_NAME` | Yes | Dedicated application database name (for example `nexora_dev` or `nexora_test`). |
| `MONGODB_URI` | Yes | Private MongoDB Atlas Drivers connection string. Server-only secret. |
| `BETTER_AUTH_URL` | Yes | Public site origin used by Better Auth; must match `SITE_ORIGIN` and use HTTPS in production. |
| `BETTER_AUTH_SECRET` | Yes | Random private value with at least 32 characters; keep it stable across restarts. |
| `GOOGLE_CLIENT_ID` | Optional | Google OAuth Web client ID. Must be set together with the client secret to enable Google sign-in. |
| `GOOGLE_CLIENT_SECRET` | Optional | Google OAuth Web client secret. |
| `IMGBB_API_KEY` | Optional | Enables public image uploads through ImgBB; leave blank to disable live calls. |
| `SUPABASE_URL` | Optional | Supabase project URL for private storage. |
| `SUPABASE_SECRET_KEY` | Optional | Server-side Supabase secret key; never exposed to the browser. |
| `SUPABASE_PRIVATE_BUCKET` | Optional | Name of the private product bucket. |
| `STRIPE_SECRET_KEY` | Optional | Stripe secret key (test mode) for Checkout and reconciliation. |
| `STRIPE_WEBHOOK_SECRET` | Optional | Signing secret for `POST /api/payments/webhook`. |
| `GEMINI_API_KEY` | Optional | Gemini API key; blank disables live AI ranking and uses catalog fallback. |
| `GEMINI_MODEL` | Optional | Gemini model name; defaults to `gemini-3.5-flash-lite`. |

A process-only flag, `VERIFY_PRIVATE_DOWNLOAD=1`, is used by `npm run products:verify` to opt into the private-storage integration check. Leave it unset for ordinary tests.

## Installation & Local Development

### Prerequisites

- **Node.js 24** and **npm 11** (baseline verified with Node.js 24.18.1 and npm 11.16.0).
- A **MongoDB Atlas** cluster and a dedicated local database (never use the production database for setup tests or verification scripts).
- Optional Google OAuth, ImgBB, Supabase, Stripe test-mode, and Gemini credentials for exercising those integrations.

### Setup

```bash
git clone https://github.com/nahid1838/Nexora-Backend.git nexora-server
cd nexora-server
npm ci
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
npm run db:setup
npm run auth:setup
npm run dev
```

- Edit `.env` with your own local values before running the database commands.
- `npm run db:setup` installs validators and indexes and seeds missing categories on a fresh database.
- `npm run auth:setup` ensures the unique Better Auth `providerId + accountId` index.
- Databases created before the Stripe checkout migration should run `npm run db:orders` before setup; fresh databases do not need it.
- The API starts at <http://localhost:5000>. Check <http://localhost:5000/api/health> for HTTP 200 and `{"status":"ok"}`; `GET /api/health/ready` also checks MongoDB.
- On Windows PowerShell, use `npm.cmd` if script execution policy blocks `npm.ps1`. Stop running dev servers before reinstalling.
- Production build and start:

```bash
npm run build
npm start
```

## Available Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start the API with automatic reload (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled production server (`dist/server.js`) |
| `npm run lint` | Lint source and tests with ESLint |
| `npm run typecheck` | Run TypeScript without emitting files |
| `npm test` | Run offline unit/HTTP tests (no database required) |
| `npm run db:setup` | Install marketplace validators/indexes and seed missing categories |
| `npm run db:orders` | Migrate legacy order validators/indexes from before the Stripe checkout flow |
| `npm run db:verify` | Database integration check on an isolated dev/test database (fixtures and query plans) |
| `npm run auth:setup` | Ensure Better Auth's unique account index |
| `npm run auth:verify` | Verify tokens, cookies, revocation, blocking, and cleanup on an isolated database |
| `npm run security:verify` | Access-control race and ownership checks; requires an isolated database with no existing Admins |
| `npm run applications:verify` | Seller application and approval flow checks on an isolated database |
| `npm run products:verify` | Product, upload, download, and settlement checks on an isolated database (optionally with `VERIFY_PRIVATE_DOWNLOAD=1` for private-storage round trip) |
| `npm run seller-sales:verify` | Seller sales aggregation and pagination checks on an isolated test database |
| `npm run seller-reviews:verify` | Seller review aggregation and filtering checks on an isolated test database |
| `npm run payments:recover` | Re-check pending Stripe orders awaiting settlement against Stripe |

Run all database-backed verification scripts only with `NODE_ENV` set to `development` or `test`, against an isolated database such as `nexora_test` (or `nexora_dev` where the existing documentation allows), never against production. These scripts create and clean up temporary fixtures; if interrupted, check for abandoned test records before continuing.

## Provisioning the First Admin

No HTTP bootstrap or "first signup becomes Admin" path exists. An Admin account is created through a one-time, trusted database operator procedure:

1. Register the designated person normally and verify account ownership independently. Record the exact `users._id` and confirm the related `account.userId` references the same BSON `ObjectId`.
2. In an exclusive maintenance window with a single authorized operator, pause API writes. In a MongoDB transaction, confirm no Admins exist — including blocked Admins — and stop if any exist.
3. Match only the confirmed `ObjectId`, `role: "Buyer"`, and `status: "Active"`. Set `role` to `Admin`, set `roleChangedAt` and `updatedAt` to the current UTC date, and increment `accessRevision`. Abort unless exactly one document matched. Delete all sessions for that user in the same transaction. Record the operator and approval outside the database; never invent a `roleChangedBy` user.
4. Commit, confirm exactly one active Admin exists, restore traffic, and require a fresh login. Verify `GET /api/me` and `/dashboard/admin`.

## Security Notes

- **Secrets stay server-side:** `MONGODB_URI`, `BETTER_AUTH_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_SECRET_KEY`, `IMGBB_API_KEY`, `GEMINI_API_KEY`, and Google client secret are read only on the server. Production requires HTTPS for site/auth origins.
- **Token verification:** every protected route verifies the Better Auth JWT signature, issuer, audience, expiry, token IDs, live session, and current user status before role middleware runs. Identity and roles always come from verified server state.
- **Immediate revocation:** blocking a user or changing access invalidates their sessions in the same transaction, so previously issued tokens stop working. The last active Admin is protected against removal.
- **Origin and rate controls:** browser-origin requests must match `SITE_ORIGIN`; per-address limits protect auth, member, payment, upload, and AI endpoints; body sizes are capped.
- **Private downloads:** files remain in a private bucket; signed URLs are short-lived (60 seconds) and are issued only to the buyer who owns a completed, paid order. Storage keys and secrets are never returned or logged.
- **Payment integrity:** Stripe sessions are created server-side with recalculated prices; only verified Stripe webhook/return state settles an order. The webhook is verified by signature on the raw body.
- **Safe errors and logs:** errors return safe codes/messages and request IDs; logs omit request bodies, authorization values, signed URLs, and raw provider errors.

## Local Checks

Run these from the repository root:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

`npm test` uses Node's built-in test runner with the offline test files under `tests/*.test.mjs`; it does not require Atlas. Database-backed checks are the opt-in `*:verify` and Atlas scripts listed above and must target an isolated development/test database.

## Deployment Notes (Vercel)

- The backend is deployed and working at <https://nexora-server-zeta.vercel.app>, serving the live frontend at <https://nexora-client-mocha.vercel.app>. Health and database readiness are available at `/api/health` and `/api/health/ready`.
- Vercel imports the default Express handler from `src/app.ts`; local development uses the listener in `src/server.ts`.
- Set `SITE_ORIGIN` and `BETTER_AUTH_URL` to the same HTTPS frontend origin, with no path or trailing slash (for the current deployment: `https://nexora-client-mocha.vercel.app`).
- Keep secrets in the server project's environment settings. Set the frontend project's `API_ORIGIN` to the stable HTTPS backend domain and configure Stripe's webhook endpoint as `<backend-domain>/api/payments/webhook`.
- After deploying, check `/api/health` for HTTP 200 and `/api/health/ready` for database connectivity, then verify login through the frontend proxy and Stripe test webhook delivery separately.
- Confirm the production Supabase product bucket is private with an exact file size limit of 5 MiB (5,242,880 bytes), and allow `application/zip` if MIME restrictions are enabled.
