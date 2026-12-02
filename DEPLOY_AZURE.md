# Deploy Arcade Forge to an Azure VM

This guide deploys the MVP as five persistent services on one Ubuntu VM: the Caddy HTTPS proxy, Next.js application, PostgreSQL, private project runner and project gateway, plus isolated project/coding containers created on demand. Persistent Docker volumes hold TLS state, the database, private game workspaces, published snapshots, and Codex thread state.

## 1. Create the VM

Create an Ubuntu 24.04 LTS VM. A reasonable private-beta starting point is 4 vCPUs, 8 GB RAM, and at least 64 GB of premium SSD storage. Codex generations are CPU-, memory-, and I/O-bursty, so avoid the smallest burstable VM sizes.

In the Network Security Group, allow:

- TCP 22 only from your administrator IP
- TCP 80 and 443 from the intended audience

Do not expose PostgreSQL port 5432 or application port 3000. The Compose file can bind port 3000 to loopback while Caddy reaches the app over the private Docker network.

Create a DNS `A` record such as `games.example.com` pointing to the VM's static public IP. A publicly trusted TLS certificate requires a DNS name; do not use the raw IP as `DOMAIN`.

## 2. Install Docker

SSH into the VM and install Docker Engine using Docker’s current Ubuntu instructions. Confirm that both commands work:

```bash
docker --version
docker compose version
```

Clone or copy this repository to the VM, then enter its directory.

## 3. Configure production secrets

Create `.env` from the example:

```bash
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Use one generated value for `POSTGRES_PASSWORD` and the other for `SESSION_SECRET`. Use URL-safe alphanumeric or hexadecimal text for the database password because Compose places it inside a connection URL.

Set the remaining values:

```dotenv
POSTGRES_PASSWORD=<random-hex-value>
POSTGRES_MAX_CONNECTIONS=100
DB_POOL_MAX=30
SESSION_SECRET=<different-random-hex-value>
OPENAI_API_KEY=<server-side-openai-key>
# Set this instead if your Codex configuration uses an Azure OpenAI provider:
AZURE_OPENAI_API_KEY=
CODEX_CONFIG_PATH=./docker/codex-config.toml
DOMAIN=games.example.com
APP_URL=https://games.example.com
APP_BIND_ADDRESS=127.0.0.1
APP_PORT=3000
CODEX_MODEL=
CODEX_REASONING_EFFORT=low
HARNESS_MAX_CONCURRENCY=4
```

Restrict the file:

```bash
chmod 600 .env
```

`DATABASE_URL`, `WORKSPACE_ROOT`, and `PUBLISHED_ROOT` are supplied internally by Docker Compose and do not need production overrides.

For Azure OpenAI, keep the custom Codex configuration outside the Git checkout, for example `/home/hubert/studygame-config/codex-config.toml`, and set `CODEX_CONFIG_PATH` to that absolute path in `.env`. The file must select `model_provider = "azure"` and define `[model_providers.azure]` with your Azure `base_url`, `env_key = "AZURE_OPENAI_API_KEY"`, and `wire_api = "responses"`. Setting the Azure key alone does not select the Azure provider; an empty configuration uses the standard OpenAI endpoint. Keep credentials in `.env`. After provider changes, wait for active generations to finish, then recreate both `app` and `project-runner` so both services use the same configuration.

## 4. Build and launch

Choose HTTP/IP hosting in section 5 or HTTPS/domain hosting in section 6 and generate the three private service secrets first. The commands in this section use HTTPS/domain hosting; use section 5's launch commands for HTTP/IP hosting.

```bash
docker compose --profile images build app project-runner project-gateway project-agent-image
docker compose --profile https up -d db project-runner project-gateway app proxy
docker compose ps
docker compose logs -f app
docker compose logs -f proxy
```

The app container waits for PostgreSQL, applies versioned migrations, and starts the web service. Caddy obtains and renews the HTTPS certificate automatically. Check:

```bash
curl https://games.example.com/api/health
```

Then visit `https://games.example.com` from a browser. Published games use URLs such as:

```text
https://games.example.com/play/my-game-randomslug
```

Port 80 must remain reachable so Caddy can redirect HTTP and renew certificates. If certificate issuance fails, verify DNS first, then inspect `docker compose logs proxy`.

## 5. HTTP deployment using only a public IP

No domain or certificate is required in port-routing mode. The platform remains at `http://PUBLIC_IP` on port 80. Each project receives stable, distinct preview/published ports through a trusted gateway. Project runtime containers publish no ports themselves. This mode uses the Linux Docker host network for the gateway; it does not require restarting Docker or the other applications on the VM.

Keep the existing `.env`, Codex provider configuration and volumes. Set `APP_URL=http://PUBLIC_IP`, retain `APP_PORT=80`, then run:

```bash
node scripts/configure-projects.mjs --http --host PUBLIC_IP
docker compose --profile images build app project-runner project-gateway project-agent-image
docker compose up -d project-runner project-gateway app
docker compose ps
```

The helper stores `COMPOSE_FILE=docker-compose.yml:docker-compose.http.yml`, so future normal Compose commands retain the HTTP overlay. If Node is unavailable, invoke the helper with the Node-image command shown below, using `--http --host PUBLIC_IP` instead of `--domain`.

Allow inbound TCP `PROJECT_PORT_START`–`PROJECT_PORT_END` (default **20000–20199**) in both the Azure NSG and any host firewall. The gateway management port (3334) and runner control port (3335) bind only to loopback. Do not open either management port publicly. Do not enable the `https` profile in this mode.

Check the host/VNet/VPN routing table before selecting `PROJECT_NETWORK_POOL`, for example `10.240.0.0/16` where unused. When configured, the runner allocates non-overlapping /28 project networks from this pool, avoiding Docker's small default network-allocation capacity without daemon configuration changes.

Port reservations live in `project_runner_state/ports.json`. Preserve this registry and `PROJECT_RESOURCE_PREFIX` during updates/restores. Ports survive unpublishing and are never reassigned to other projects, including after deletion, to prevent browser-origin reuse. The default range allows 200 environment addresses (normally 100 projects); expand the end of the range and its firewall rule before it fills. Never shrink a range that contains existing reservations.

The gateway encrypts/validates school cookies per project/environment, forwards only the matching cookies, blocks reserved platform cookie names, and rejects cross-origin writes. Same-IP ports do not provide native cookie isolation; HTTP also provides no transport encryption. Use server-set HttpOnly sessions and `/api/me` rather than `document.cookie` in generated applications.

## 6. Upgrade to isolated full-stack projects with HTTPS/domain routing

Keep the existing repository directory, `.env`, PostgreSQL and Docker volumes. Wait for active coding jobs to finish and take a maintenance backup before upgrading. New PostgreSQL migration `006_isolated_projects.sql` stores deployment metadata and resets incompatible project Codex thread IDs; existing chat, source files and databases are retained.

For domain-routing mode, use HTTPS. With `DOMAIN=studio.example.com` and `APP_URL=https://studio.example.com`, add DNS:

```text
*.projects.studio.example.com  A  <the same server IP>
```

Before onboarding a class, reserve enough Docker network subnets. Each project uses separate preview, published and coding networks, plus a temporary network during deployment. Set an unused private pool in `.env`, **only after checking it does not overlap your VM/VNet/VPN or existing networks**:

```dotenv
PROJECT_NETWORK_POOL=10.240.0.0/16
```

The runner allocates /28 networks from this pool and skips existing Docker subnets. No Docker daemon restart is required. Without a configured pool, Docker's default address allocation is used and can exhaust available subnets before disk or memory fills. See [Docker networking](https://docs.docker.com/engine/network/).

Configure the project base domain and generate missing internal secrets:

```bash
node scripts/configure-projects.mjs --domain projects.studio.example.com
```

If Node is not installed on the VM, run the same helper using the trusted Node image:

```bash
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/workspace" -w /workspace \
  node:24-bookworm-slim node scripts/configure-projects.mjs \
  --domain projects.studio.example.com
```

The helper preserves platform/PostgreSQL/provider credentials. It writes `PROJECT_APP_DOMAIN`, `PROJECT_APP_SCHEME` and three independent secrets: runner control, gateway access, and preview ticket signing. Never publish those values or expose the runner's port. Runtime apps and coding containers do not receive them.

Build all service images, including the image used for isolated Codex jobs, then start:

```bash
docker compose --profile images build app project-runner project-gateway project-agent-image
docker compose --profile https up -d db project-runner project-gateway app proxy
docker compose ps
docker compose logs --tail=100 app project-runner project-gateway proxy
```

Migrations run automatically when the platform app starts. The runner creates non-root, resource-limited applications with separate source/data volumes and internal networks. Only the private trusted runner mounts `/var/run/docker.sock`; do not mount it in the platform, gateway or generated applications. Keep its state volume and `PROJECT_RESOURCE_PREFIX` stable.

Caddy uses on-demand TLS with a gateway approval endpoint. Only deployed project hostnames are approved. For larger cohorts, configure a DNS-issued wildcard certificate instead of relying on a certificate for every preview/published hostname; see [Caddy on-demand TLS](https://caddyserver.com/docs/automatic-https#on-demand-tls).

Verify with a new platform account:

1. My project opens a blank app with frontend/backend source and an empty SQLite database.
2. Chat builds both UI and backend; the source tab shows changes outside index.html.
3. Preview opens on its own project hostname and requires an owner access link.
4. Publishing starts an independent app. Use **Open published** to perform first-school setup as its creator.
5. Another platform user's project has different code/runtime/data and cannot access this database.
6. Preview data stays separate from production. Updating or unpublishing/re-publishing preserves production data.
7. Games, comments, stars and platform administration still work.

After backup and startup, migrate existing publications with `docker compose exec -T app node scripts/migrate-published-projects.mjs`. This uses their committed published source, preserves unpublished drafts, and imports SQLite data up to 128 MB without deleting original files. Repeat after fixing any reported migration failure; existing runtimes/data are retained. A larger database requires an administrator-assisted import. Existing HTTPS platform sessions must sign in again after the host-prefixed session-cookie upgrade; school sessions need a new login through the gateway.

## Backups

Back up PostgreSQL (`postgres_data`), workspace/artifact files (`game_data`), game Codex state (`codex_state`), runner registry (`project_runner_state`), and **all project data/history volumes** selected by their `course.managed` labels. Project SQLite databases no longer live inside `game_data`.

For maintenance backups, stop `app`, `project-gateway` and `project-runner`, then stop all runtime containers for your `PROJECT_RESOURCE_PREFIX` before archiving volumes. Preserve SQLite database and WAL files together. Do not run volume pruning during upgrades. Restore state/volumes with the same resource prefix. See [Docker volume lifecycle](https://docs.docker.com/engine/storage/volumes/).

## Production hardening

Before opening registration to the public:

1. Keep `APP_URL` equal to the exact public HTTPS origin; secure cookies are then enabled automatically.
2. Keep public access to port 3000 closed and bind it to `127.0.0.1`.
3. Move PostgreSQL to Azure Database for PostgreSQL or establish automated encrypted backups.
4. Move published artifacts to Blob Storage/CDN if traffic grows.
5. Add email verification, password reset, administrative controls, abuse detection, quotas, and per-tenant usage accounting.
6. Move Codex execution to disposable per-job containers or microVMs. Mount only one game workspace, disable network, and inject no database or publication credentials.
7. Add browser automation tests and malware/content moderation appropriate to your audience before publication.

## Capacity and generation logs

`DB_POOL_MAX=30` limits concurrent database queries, not logged-in users. Sessions and users do not hold dedicated connections, so 30 active users are supported; ordinary browsing usually uses a connection only for milliseconds. PostgreSQL retains 70 connections of headroom with `POSTGRES_MAX_CONNECTIONS=100`. If you add application replicas, the sum of every replica's pool must remain safely below the server limit.

Codex processes are much heavier than database queries. `HARNESS_MAX_CONCURRENCY=4` allows four games to generate simultaneously on one VM and queues further requests. Tune this after observing VM memory, CPU, and Azure model rate limits. Two requests for the same game are never run simultaneously.

Project SaaS generation has its own `PROJECT_GENERATION_CONCURRENCY` limit (default 2); `HARNESS_MAX_CONCURRENCY` applies only to games. `PROJECT_BUILD_CONCURRENCY` independently limits validation and deployment (default 2), so completed source does not wait behind model calls. Both limits accept integers from 1 through 40. The current deployment is configured at 40 for generation and 40 for builds. These are admission limits, not a guarantee of sustained throughput at full load. The private runner control endpoint `GET /v1/queues` reports both active and waiting queues and requires the runner control token. Cancelled queued deployments are removed before they can modify a project.

Generation logs are structured JSON and include a `traceId`, `jobId`, and `gameId`. The same trace ID appears in user-facing generation errors. Useful commands are:

```bash
docker compose logs --since=30m app
docker compose logs -f app
```

The app emits 15-second SSE heartbeats. If a browser or proxy disconnects, the server records `generation.client_disconnected` but continues generating and saving the game. A container or VM shutdown still interrupts in-memory jobs; a durable external worker queue is the next scaling step when a single VM is no longer sufficient.

The last point is essential for hostile multi-tenancy. A logical workspace directory plus the Codex sandbox is useful defense in depth, but the worker’s container or VM boundary should be the authoritative tenant isolation boundary.

The included app image installs Bubblewrap, following the official Codex Linux sandbox requirement. The Compose app service uses `seccomp=unconfined` and `apparmor=unconfined` so Bubblewrap can create its nested namespace and mounts inside Docker; this is scoped to the app container, does not add `SYS_ADMIN`, and does not use privileged mode. Bubblewrap remains the inner workspace sandbox. Review these settings with your infrastructure security policy, and replace the combined app/worker container with disposable job workers before a public launch.

## Codex sandbox smoke test

After creating or recreating the app container, confirm that both outer Docker restrictions are disabled for this service:

```bash
docker inspect "$(docker compose ps -q app)" \
  --format '{{json .HostConfig.SecurityOpt}}'
```

The result must include both `seccomp=unconfined` and `apparmor=unconfined`. Then verify that Bubblewrap can create its nested mount namespace:

```bash
docker compose exec -T app \
  bwrap --ro-bind / / --unshare-user --uid 0 true
```

Success produces no output and exits with status zero. `Failed to make / slave: Permission denied` means the running container still has an AppArmor restriction; recreate it after confirming the Compose settings instead of merely restarting it.

On Ubuntu 24.04, `bwrap: setting up uid map: Permission denied` means the host is still restricting unprivileged user namespaces. Following the official Codex Linux sandbox guidance, install and load Ubuntu's Bubblewrap profile on the VM host:

```bash
sudo apt update
sudo apt install -y apparmor-profiles apparmor-utils
sudo install -m 0644 \
  /usr/share/apparmor/extra-profiles/bwrap-userns-restrict \
  /etc/apparmor.d/bwrap-userns-restrict
sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
```

Run the smoke test again after loading the profile. If the profile is unavailable or does not resolve the restriction, the official fallback is `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`. That fallback changes a host-wide security control, so use it only on a dedicated worker VM and review it before making it persistent.
