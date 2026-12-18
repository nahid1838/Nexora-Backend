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

To change the port, copy `.env.example` to `.env` and edit PORT. Restart after editing. The default is 5000. A system environment variable takes precedence. Never commit real environment files.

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
- `src/server.ts` validates the port and starts listening. Its `.js` import matches the JavaScript files TypeScript emits in `dist`.
- `tests/health.test.mjs` loads the app with tsx and uses the built-in Node test runner to check the HTTP response.
- Development uses tsx watch. Production runs compiled JavaScript with Node. The project uses ESLint, typescript-eslint, TypeScript and the Express and Node type packages for development.
