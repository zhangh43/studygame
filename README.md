# Arcade Forge

Arcade Forge is a multi-tenant web service for creating browser games and school course management SaaS projects through conversation. Users own private game workspaces and persistent coding sessions, then publish validated, immutable versions at `/g/<public-slug>`.

Game generation uses the server-side [OpenAI Codex SDK](https://learn.chatgpt.com/docs/codex-sdk). The application-facing interface is provider-neutral, so another coding harness can be added later without changing the UI or game data model.

## Included in this MVP

- Email-or-username/password registration and opaque server-side sessions
- Persistent English/Chinese interface switching
- Tenant-scoped games, messages, jobs, and artifacts in PostgreSQL
- One persistent Codex thread and workspace per game
- Independent full-stack school SaaS projects with isolated coding and runtime containers
- Streaming harness activity into the chat UI
- Browser-only, single-file game policy
- File-size and unsafe-capability validation with one automatic repair attempt
- Authenticated draft previews in sandboxed iframes
- Immutable publish snapshots and public game URLs
- Publish and unpublish controls
- Public game discovery and creator profile pages
- One-star-per-user reactions and authenticated comments
- Top-games and top-creators leaderboards
- Per-game and per-creator star totals
- Thirty-connection PostgreSQL pool and bounded Codex concurrency
- Disconnect-tolerant generation streams with keepalive events and traceable JSON logs
- Optional automatic HTTPS through Caddy
- Docker Compose deployment for an Azure VM

## Architecture

```text
Browser → Next.js UI/API → PostgreSQL
                        → GameHarness interface → Codex SDK → game workspace
                                                  ↓
                                         validation + snapshot
                                                  ↓
                                  social /play/<slug> → sandboxed /g/<slug>
```

The application stores product state in PostgreSQL. Codex thread state is also persisted by the Codex runtime under its configured home directory. PostgreSQL remains the source of truth for mapping a tenant-owned game to a thread ID and workspace.

Publishing never exposes the writable workspace. It copies a validated `index.html` into an immutable revision directory and updates the database pointer.

## Run locally

Requirements:

- Node.js 24 or newer (the project runtime uses built-in SQLite)
- PostgreSQL 15 or newer, or Docker
- An OpenAI API key with Codex access

Create the environment file:

```bash
cp .env.example .env
```

Set a long random `SESSION_SECRET`, a database password, and `OPENAI_API_KEY`. If PostgreSQL is installed locally, make `DATABASE_URL` match it. Then:

```bash
npm install
npm run db:migrate
npm run dev
```

Open <http://localhost:3000>, register with an email address or user name and a password of at least six characters, create a game, and describe it in the studio chat. Published games appear in `/discover`; their social play pages live at `/play/<slug>` while `/g/<slug>` remains the isolated game document. Use the EN/中文 switch in the lower-right corner to persist the interface language.

To run PostgreSQL through Docker while keeping the app on your host, use port 5433 as shown in `.env.example`:

```bash
docker compose up -d db
npm run db:migrate
npm run dev
```

In that case, keep the host-facing `DATABASE_URL` from `.env.example`. PostgreSQL is bound only to `127.0.0.1:5433`; the Compose app service overrides the URL with the internal `db` hostname when the whole stack runs in Docker. If you use a separately installed PostgreSQL on port 5432 instead, adjust `DATABASE_URL` as needed.

To run everything in containers:

```bash
docker compose up -d --build
docker compose logs -f app
```

## Configuration

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for host development |
| `POSTGRES_PASSWORD` | Password used by Docker Compose |
| `POSTGRES_MAX_CONNECTIONS` | PostgreSQL server connection limit; Compose defaults to `100` |
| `DB_POOL_MAX` | Maximum database connections per application container; defaults to `30` |
| `APP_BIND_ADDRESS` | Host address for the direct app port; use `127.0.0.1` behind HTTPS |
| `APP_URL` | Public origin; controls secure session cookies |
| `DOMAIN` | Public DNS name used by the optional Caddy HTTPS profile |
| `SESSION_SECRET` | At least 32 random characters used to bind session tokens |
| `OPENAI_API_KEY` | Server-only credential passed to the Codex SDK |
| `AZURE_OPENAI_API_KEY` | Optional credential forwarded when the mounted Codex configuration uses an Azure OpenAI provider |
| `CODEX_CONFIG_PATH` | Optional read-only Codex configuration file mounted by Compose |
| `CODEX_MODEL` | Optional explicit Codex model; blank uses the SDK default |
| `CODEX_REASONING_EFFORT` | Optional reasoning effort; Compose defaults to `low` for responsive game generation |
| `HARNESS_MAX_CONCURRENCY` | Maximum simultaneous Codex runs per app container; defaults to `4` |
| `WORKSPACE_ROOT` | Private writable game workspaces |
| `PUBLISHED_ROOT` | Immutable published artifacts |
| `HARNESS_PROVIDER` | Currently `codex` |

Generate secrets with `openssl rand -hex 32`. Never expose `OPENAI_API_KEY` to the browser.

For local Docker development with a custom provider, set `CODEX_CONFIG_PATH` to the absolute path of your existing `config.toml` and export its required credential, such as `AZURE_OPENAI_API_KEY`, before running Compose. Only the configuration file is mounted read-only. Container thread state stays in the separate `codex_state` volume. Never mount the entire host `.codex` directory into the container: its SQLite thread store contains host-specific paths and must not be shared concurrently across operating systems.

For Azure with the standard OpenAI provider, keep the default empty `docker/codex-config.toml` and provide `OPENAI_API_KEY`.

## Harness adapter

`src/lib/harness/types.ts` is the provider contract. `CodexHarness` starts or resumes a thread with:

- The game workspace as `workingDirectory`
- `workspace-write` sandbox mode
- Network and web search disabled
- Non-interactive approvals
- A fixed browser-game policy around the untrusted tenant request

The thread ID is recorded only after Codex emits `thread.started`. Each subsequent message resumes that thread in the same workspace.

On Linux, Codex uses Bubblewrap for `workspace-write`. The image installs the distribution package as required by the official sandbox documentation. Compose disables Docker's outer seccomp and AppArmor profiles for the app container because they block Bubblewrap's nested namespace and mount setup; the app is not privileged and receives no added Linux capabilities. Bubblewrap then applies the narrower workspace sandbox to agent commands.

The Codex child process receives an allowlisted environment rather than the full application environment. Generated HTML is checked for configured database, session, and model-provider secrets, and a failed or unchanged turn restores the previous draft.

## Concurrency and diagnostics

Logged-in users do not reserve database connections. A connection is borrowed only while a query is running, so the default 30-connection application pool supports substantially more than 30 signed-in or browsing users. Expensive Codex jobs are separately limited by `HARNESS_MAX_CONCURRENCY`; excess jobs wait in memory and the UI reports that it is waiting for a coding slot. The unique database index on running jobs still prevents two generations from modifying the same game simultaneously.

Generation is not cancelled when the browser reloads or its SSE connection drops. The server continues the job, validates the result, and saves it. The stream sends a keepalive every 15 seconds for reverse proxies. Application logs are single-line JSON with events such as `generation.started`, `harness.run_finished`, `harness.command_failed`, and `generation.failed`. Errors shown in the UI include the same `traceId` recorded in the logs.

To run the included automatic HTTPS proxy after pointing a DNS name at the server:

```bash
docker compose --profile https up -d --build
```

Set `DOMAIN` to the DNS name, `APP_URL` to its exact `https://` origin, and `APP_BIND_ADDRESS=127.0.0.1`. Caddy obtains and renews the public certificate and disables response buffering for generation streams.

## Verification

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Current security boundary

The web application strictly scopes database queries and workspace paths by the authenticated tenant. Generated games are capability-checked and served with a restrictive Content Security Policy inside sandboxed iframes.

The supplied single-container deployment is appropriate for development and a controlled private beta. Although Codex uses its own filesystem sandbox, all game workspaces are mounted into the same application container. Before accepting mutually untrusted public tenants, run every harness job in a disposable container or microVM that mounts only that game’s workspace and contains no application/database secrets. Keep the existing `GameHarness` interface and move its implementation behind a queue/worker boundary.

See [DEPLOY_AZURE.md](./DEPLOY_AZURE.md) for the VM deployment procedure and production checklist.

### Admin portal

Run `npm run db:migrate` before starting the updated app. Migration `003_admin.sql` adds optional course/group strings, signup settings, group evaluations, and the initial administrator. Sign in at `/login` with username `admin` and password `admin123`; administrators are sent to `/admin`. Change the initial password in the portal. Subsequent migrations do not reset it. If an account named `admin` already exists, the migration fails safely rather than promoting that account; rename the existing account before retrying.

The portal lists registered users and lets administrators set or clear course/group numbers, reset user passwords, and enable or disable signup. Disabling signup is enforced by the registration API; existing users can still log in. Password resets revoke that user's sessions. Admin password changes require the current password and revoke other admin sessions. The public reset endpoint cannot reset an administrator.

The EN/中文 switch also covers user management and course evaluations, including form labels, lesson-star controls, summaries, and success/error feedback. To reset a user's password, enter a new password (6–200 characters) in that user's row and select **Save user**. A blank password field leaves the existing password unchanged. After a successful reset, the user must sign in again with the new password.

User management is at `/admin`; the separate **Course evaluations** navigation tab opens `/admin/evaluations`. Run `npm run db:migrate` to apply `004_lessons.sql`. Existing course evaluations are preserved as final evaluations.

Choose a course and create 10–20 numbered lessons. Each lesson has independent group completion, presentation, and notes. Courses can be expanded up to 20 lessons without deleting records. One optional **Lesson star** winner can be selected per lesson; choosing another group replaces the winner, and “No winner” clears it. The database stores a single winner per lesson, including during concurrent updates.

**Summary & final evaluation** totals evaluated lessons, completed tasks, presentations, and lesson-star wins for every group, alongside editable final completion/presentation and notes. Game-star totals remain read-only live counts across all games created by current group members, separate from lesson-star awards. Refresh to fetch current counts. Historical groups and their evaluations remain visible even after their members move to other groups or courses.

Admin validation runs with `npm test`. The HTTP/database integration test is opt-in: start the app against a freshly migrated disposable PostgreSQL database, then run `ADMIN_TEST_URL=http://127.0.0.1:3109 ADMIN_TEST_DATABASE_URL=postgres://… npm test`. It creates test users/games and changes settings/passwords in that database, so do not point it at a shared or production database.

User management displays separate editable display-name and username/email columns, plus a separate join date. Login identifiers are trimmed, lowercased, and unique. The administrator account is protected. Deleting a regular user requires confirmation and transactionally removes their games and associated database records, comments, stars, memberships, and sessions. Shared studios and course/group evaluations are preserved. Existing generated files may remain on disk, but deleted games are no longer served by the app.


## Isolated school SaaS projects

The platform still uses **PostgreSQL** for users, sessions, games, project ownership, chat, publication versions, deployments, comments, stars and administration. It never serves a shared school-business API. Each user has one project, enforced by a PostgreSQL unique index. Games and game Discovery keep their original single-file browser runtime.

Opening **My project** creates a blank application on first use and reopens the same workspace later. Chat can edit the project's own frontend, backend, SQL migrations and tests. The school-course-and-growth system prompt is supplied on every turn. The source viewer shows the actual files; backend-only changes produce a new revision.

```text
Platform UI / PostgreSQL
  → private project runner (only this service has Docker control)
    → per-project coding container + private Codex history
    → per-project preview app + preview data volume
    → per-project published app + published data volume
Public project hostnames → gateway → corresponding isolated application
```

### Application contract

The fixed first-version stack is **Node.js 24 ES modules + HTML/CSS/JavaScript + SQLite**, with preinstalled `zod@4.6.7`. Projects use Node built-ins rather than installing packages or running arbitrary Docker builds. Each project owns these source files:

```text
frontend/index.html, app.js, styles.css, ...
backend/server.mjs, database.mjs, ...
migrations/001_*.sql, ...
tests/*.test.mjs
package.json
README.md
```

The backend listens on `HOST=0.0.0.0`, `PORT=3000`, serves its own frontend, implements its own `/api/...` endpoints, and returns 200 at `/healthz` after successful initialization. Its persistent paths are `DATABASE_PATH=/data/app.sqlite` and `DATA_DIR=/data`. The initial database is empty. The frontend calls its own backend using normal same-origin `fetch`; new projects have no platform `schoolProject` SDK.

The generated application implements its own school accounts, scrypt password hashes, sessions, roles, courses, attendance, photos and other requested modules. These are application code and data, not platform PostgreSQL records. The platform owner ticket only authorizes first-administrator setup via a trusted `x-project-owner` header; it is not a school login. Role boundaries and feature workflows must also be tested in each generated application.

### Build, publish and data preservation

Source syntax and project tests run in a disposable container with no school data or network. The coding container mounts only that project's source and private Codex history; it receives the configured model-provider credentials, never platform PostgreSQL/session/container-control credentials or live school data. Preview and published apps have separate private networks and data volumes. Runtime containers are non-root, have a read-only root filesystem and source, drop all capabilities, prohibit privilege escalation, and have memory/CPU/process limits. They receive no platform or provider secrets and no Docker socket.

A deployment is validated against a copy of its database first. The runner retains the previous runtime and a rollback snapshot until PostgreSQL commits the new version. A failed build or startup restores the previous runtime/data. Publishing updates source while preserving published data; preview records and accounts are not automatically copied into the published school database. A new production school performs its own initial setup using the creator's **Open published** access link.

`/project/<slug>` remains the social page with platform comments and stars. The application runs on `p-<project UUID without hyphens>.<PROJECT_APP_DOMAIN>`. Private previews use `preview-<UUID>.<PROJECT_APP_DOMAIN>` and expiring owner tickets. Unknown or unpublished runtimes are not publicly routed. Parent HTTPS login cookies use a host-prefixed name to prevent sibling applications from setting platform session cookies; existing HTTPS users will need to sign in again once after this upgrade.

### Deployment

For **HTTP using only a public IP on Linux**, retain `APP_URL=http://PUBLIC_IP` and `APP_PORT=80`, then run `node scripts/configure-projects.mjs --http --host PUBLIC_IP`. It enables the HTTP Compose overlay automatically. Build the four images and start `project-runner`, `project-gateway` and `app` without the `https` profile. Allow inbound TCP 20000–20199 (or your configured range). Each project gets permanent preview/published ports; the gateway forwards only authenticated project-scoped cookie envelopes and rejects cross-origin writes. Preserve its port registry alongside runtime state. See the HTTP section in [DEPLOY_AZURE.md](./DEPLOY_AZURE.md) for network-pool, backup and capacity details. HTTP does not encrypt traffic; same-IP ports do not natively isolate cookies.

For **HTTPS with domain routing**, follow the instructions below.

See [DEPLOY_AZURE.md](./DEPLOY_AZURE.md). Use a project hostname below the platform hostname, for example platform `studio.example.com` and project base `projects.studio.example.com`. Add wildcard DNS for `*.projects.studio.example.com` pointing to the server. Caddy obtains individual certificates on demand only after the gateway approves an existing deployment. Larger installations should use a DNS-issued wildcard certificate to avoid per-host certificate issuance limits.

Before onboarding a class, configure an unused `PROJECT_NETWORK_POOL` as described in that guide: each project needs separate preview, published and coding networks. The runner allocates small private subnets without restarting Docker. Plan memory, storage and subnet capacity together.

```bash
node scripts/configure-projects.mjs --domain projects.studio.example.com
docker compose --profile images build app project-runner project-gateway project-agent-image
docker compose --profile https up -d db project-runner project-gateway app proxy
```

The configuration helper preserves existing PostgreSQL, platform and model-provider settings and creates missing independent control/gateway/preview secrets without printing them. Keep `PROJECT_RESOURCE_PREFIX` unchanged after deployment. The runner is a trusted private control service and must never be exposed publicly; only its container has the Docker socket. Container isolation shares the host kernel; disk quotas, host patching, capacity and provider egress restrictions remain deployment responsibilities. Idle suspension and multi-host scheduling are not implemented in this first version.

### Existing shared-runtime projects

Existing HTML, messages and original SQLite files are preserved. On first opening a legacy project, its frontend is converted into a full source package with an **editable copy** of its former SDK and school backend under `frontend/legacy-sdk.js` and `backend/legacy-*.mjs`. That code now runs inside the project's own container. Old SQLite databases up to 128 MB are imported by consistent SQLite backup into isolated volumes without replacing an existing database. The old files remain on disk. Larger databases require an administrator-assisted import before publishing.

After backing up and starting the updated platform, run `docker compose exec -T app node scripts/migrate-published-projects.mjs`. This deployment-only operation converts each committed publication into its own runtime and imports its school database, retaining unpublished drafts and original files. It is safe to retry; control-token authentication protects the internal migration endpoint. Owners can also open and republish projects individually. Old platform school API endpoints were removed. Future school logic changes are made in each project's own backend source.

### Persistence and backups

The `game_data` volume retains platform workspaces, source artifacts and legacy files. `project_runner_state` retains orchestration state. Project databases and Codex histories use separate Docker volumes labeled `course.managed`, `course.project`, `course.environment` and `course.role`; they are **not** inside `game_data`. Recreating an app container does not remove its data volume. Unpublishing stops public routing and retains data. Deleting a platform user stops both environments; retained source/data volumes are not automatically erased.

For a consistent maintenance backup, stop the platform app, gateway and runner; stop their labeled project runtimes; back up PostgreSQL and all corresponding data/history/state volumes, including SQLite WAL files. Restore the registry, prefix and volumes together. Do not prune project volumes or assume a backup of `game_data` includes school databases.

### Verification

```bash
npm run typecheck
npm test
npm run build
npm run test:isolation
```

`test:isolation` requires Docker. It builds a deterministic test agent and starts a disposable PostgreSQL database, runner, gateway and production app. It checks chat-to-source deployment, private previews, distinct origins, resource/network/filesystem/credential boundaries, one project per user, source ownership, publishing, failed migration rollback, independent SQLite data, legacy school account/course migration, unpublishing/republishing and runner restart recovery. Only uniquely labeled test resources are removed. It uses no real model credentials or production records. The real Codex image is built separately; paid model generation and public DNS/TLS/browser behavior require environment-specific verification.
