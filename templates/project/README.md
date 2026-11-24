# Course management SaaS

This is your own application, with independent frontend and backend source.
Start with `node backend/server.mjs`. The platform runs it in its own container.
Node.js 24 built-ins and zod@4.6.7 are available; no npm install is needed.

The runtime supplies PORT, HOST, DATA_DIR, DATABASE_PATH, PROJECT_ID and
PROJECT_ENVIRONMENT. Only DATA_DIR persists across code deployments. Call
`database()` from backend/database.mjs when you implement storage. Add versioned
SQL migrations in migrations/. The initial SQLite database has no application
tables or school accounts. No demo records or credentials are preinstalled.

Use same-origin /api routes and server-validated school sessions and roles.
The gateway sets x-project-owner=1 only for an authenticated owner access link;
use it to restrict initial administrator setup, never as a school-user session.
The generated project has no access to platform PostgreSQL or other projects.

Keep /healthz returning 200 after startup and migrations succeed. Write feature
checks under tests/*.test.mjs. Build checks and tests run in a disposable
container without school data. Preview and published school databases are
separate. Publishing updates code and preserves the published database.
