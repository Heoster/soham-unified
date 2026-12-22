# n8n, self-hosted

n8n Community edition in a Docker container, for visual automations: a scheduled
digest, a webhook that fans out to three APIs, a "when this happens, post that"
workflow you would otherwise write as a script.

It is **not** a replacement for `workflows/`. That service (`deepResearch` and
friends) exists because a research run needs durable steps, per-step retries and
verifiable citations; n8n is a scheduler and an integration surface. The useful
split is: n8n decides *when* something runs and *where the result goes*, the
workflow service does research, and the backend owns search, page reading and
models. n8n calls the backend like any other HTTP client.

---

## Hosting it at `/workflow`

This is implemented, not advised: **the backend serves n8n at `/workflow`**
(`server/proxy/n8n.ts`). `https://<backend-host>/workflow` is the n8n editor.

Why it has to be the backend: Render routes by **hostname**, not by path. A web
service is reachable at `<name>.onrender.com` and there is no setting that puts it
under a path of another service — and the usual suspects cannot fill the gap, because
the n8n editor holds a **WebSocket** open (which Vercel rewrites do not carry) and
every URL n8n generates has to include the prefix (which path-stripping proxies
remove). The backend is already a public, always-listening process, so it forwards
the request instead.

Three values make up the contract. All three, or the editor loads and then 404s on
every request it makes:

| Where | Variable | Value |
| --- | --- | --- |
| backend | `N8N_UPSTREAM_URL` | `https://soham-n8n.onrender.com` |
| n8n | `N8N_PATH` | `/workflow/` |
| n8n | `N8N_WEBHOOK_URL` | `https://soham-backend-dwpp.onrender.com/workflow/` |

Plus, on the n8n side, `N8N_HOST` = the **backend's** host (n8n builds absolute URLs
from it) and `N8N_PROXY_HOPS=2` (Render's edge, then the backend).

What the proxy does, and why each part is load-bearing:

- **Passes the prefix through unchanged.** `/workflow/rest/login` reaches n8n as
  `/workflow/rest/login`. n8n matches that prefix itself; a proxy that strips it
  produces an editor that renders and then fails every call it makes.
- **Streams both ways.** No buffering, so uploads, executions output and long polling
  behave. It is mounted before the JSON body parser, which would otherwise consume a
  stream n8n is waiting for.
- **Forwards the upgrade.** `/workflow/push` is where the editor's live updates
  arrive; without it you get a canvas that never refreshes.
- **Forwards the client address**, so n8n's login rate limiter can tell clients apart
  instead of seeing the proxy for everyone.
- **Mounts before the backend's own middleware** — compression (double-gzip), CSP
  (blocks the editor's scripts), and the API key (n8n has its own login, and the path
  is not the API).
- **Redirects `/workflow` to `/workflow/`**, because n8n's base path is the form with
  the slash.

**The cost, plainly:** the backend is now n8n's front door. If the backend is asleep,
n8n is unreachable; if it redeploys, the editor drops for the length of the restart.
Two services, one of them always in the way. If that trade is wrong for you, a
subdomain (`soham-n8n.onrender.com`, or `n8n.yourdomain.com` as a CNAME) needs no
proxy at all — it is still a supported layout, it just is not the one this repository
is configured for.

Unset `N8N_UPSTREAM_URL` and nothing changes: `/workflow` answers `503
N8N_PROXY_NOT_CONFIGURED` naming the variable, the boot log says the proxy is off,
and the rest of the API is untouched.

To rehearse the production layout locally, run the compose stack with the prefix set
and point the backend at it:

```bash
cd n8n
N8N_PATH=/workflow/ N8N_WEBHOOK_URL=http://localhost:8080/workflow/ docker compose up -d
# then, in server/.env
#   N8N_UPSTREAM_URL=http://localhost:5678
cd ../server && npm run dev     # http://localhost:8080/workflow
```

## Deploying it

### The build error, and why it happens

```
error: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory
```

Render built from the **repository root** and looked for `Dockerfile` there. Our
Dockerfile is in `n8n/`, so the build context and the Dockerfile path both have to
say so, in full, relative to the repo root:

| Render field | Value |
| --- | --- |
| Runtime | Docker |
| Dockerfile Path | `./n8n/Dockerfile` |
| Docker Build Context Directory | leave empty (repository root) |
| Root Directory | leave empty |

`dockerfilePath: ./Dockerfile` — the default — is the version that builds from `/`
and fails. The context stays the repository root deliberately: `./n8n/Dockerfile`
with a root context is correct whether Render resolves that path against the repo
root or against the context, and this Dockerfile copies nothing, so the wider
context costs only upload time (the root `.dockerignore` trims that). If you prefer a
narrow context — Dockerfile Path `./Dockerfile`, context `n8n` — that works too;
`render.yaml` picks the first because it cannot be misread.

### From the Blueprint, or by hand

**This repository has no root `render.yaml`** — there are two, `server/render.yaml`
for the API and `n8n/render.yaml` for this. A Blueprint is created against a path you
name, so pointing Render at this file is a separate step from pointing it at the
backend's: **New → Blueprint →** repository, then the path `n8n/render.yaml`.

If you would rather create the service in the dashboard, the four things that matter
are in the table above, plus:

- **Health Check Path `/workflow/`.** n8n is configured with `N8N_PATH=/workflow/`,
  so its editor is under that prefix. `/healthz` moves under the base path too — and
  has moved back and forth across n8n versions — so the editor root is the stable
  thing to probe.
- **`N8N_PORT` must equal the service's `PORT`.** Render routes to `PORT`; n8n listens
  on `N8N_PORT`. Two variables, one number, both 10000 by default.
- **Every variable in `env.example`**, in particular the Postgres block and
  `N8N_ENCRYPTION_KEY`: without the first, the deploy works and then loses all its
  data on the next restart.

### Checking the image before Render does

```bash
docker build -f n8n/Dockerfile -t soham-n8n .    # same context and Dockerfile as Render
docker run --rm -p 5678:10000 soham-n8n          # http://localhost:5678
```

A failed build here is the same failure, four minutes earlier. A successful deploy
log ends with n8n reporting its editor URL and, on the first boot, running its
database migrations.

## The free-plan arithmetic that decides this whole thing

Render gives a workspace **750 free instance hours per month**, and a month is about
744 hours. A free web service spends those hours whenever it is running, and a
service that receives traffic never spins down.

- The backend awake continuously: ~744 hours. That is the entire allowance.
- n8n awake continuously: another ~744 hours.
- Together: ~1,488 hours against 750. **Render suspends your free web services
  partway through the month.**

So both cannot be always-on free services in one workspace. The options, in the
order I would take them:

1. **Run n8n somewhere else.** A laptop, a spare VPS, a home server. It only needs to
   reach the backend over HTTPS, and it stops competing for instance hours. This is
   what `docker-compose.yml` is for.
2. **Pay $25/month for n8n** (`1c-2g`). The $7 plan is also 512 MB, so it fixes
   nothing about memory.
3. **Accept that whichever is talking is the one awake**, and never run a minutely
   cron. A cron every minute against either service means that service *never spins
   down*, which locks in the full 744 hours for it alone.

That last point is the trap: adding a scheduler to keep something warm is exactly
what spends the free allowance.

## Memory

The free plan is **0.1 CPU and 512 MB**. n8n idles around 300–400 MB; loading the
editor, running a workflow with a few hundred items, or starting the task-runner
child process will cross 512 MB and the container gets OOM-killed and restarted.
`N8N_RUNNERS_ENABLED=false` and `NODE_OPTIONS=--max-old-space-size=384` (both in
`env.example`) buy margin, not headroom. Treat the free plan as a demo: if you are
going to depend on this, `1c-2g` is the realistic floor.

## Persistence — the part that silently eats your work

Render's filesystem is ephemeral: wiped on redeploy, on restart, and on every
spin-down. n8n's default SQLite database lives in that filesystem, so **all
workflows, credentials and execution history disappear** whenever the service
restarts — and on the free plan it restarts whenever it has been idle for 15 minutes.
A free plan cannot attach a persistent disk.

So the database lives outside Render:

- **Supabase Postgres** (already part of this project). Use the **session pooler on
  port 5432**, not the transaction pooler on 6543 — the transaction pooler breaks
  n8n's migrations and LISTEN/NOTIFY.
- Set `DB_POSTGRESDB_SCHEMA=n8n` so n8n's tables stay out of your application schema.
- `DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED=false`, because the container does not carry
  Supabase's certificate chain.
- **`N8N_ENCRYPTION_KEY` must be fixed and kept.** Generate it once
  (`openssl rand -hex 32`), store it, and never let it change: it encrypts every
  stored credential, and a new key means every existing credential becomes
  undecryptable with no warning beyond nodes failing to authenticate.

Render's own free Postgres is not an option here: it expires 30 days after creation.

## Security

- **Create the owner account immediately after the first deploy.** n8n's first visit
  sets up the owner; until then, anyone who finds the URL can claim the instance and
  everything it can reach.
- `N8N_SECURE_COOKIE=true` (behind Render's TLS) and `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`
  so a workflow node cannot read the container's environment — which holds the
  database password and the encryption key.
- **Webhook nodes are public by default.** Give every one you create a Header Auth or
  Basic Auth credential, and put the secret in the header, not the URL.
- `N8N_PROXY_HOPS=1` matters: n8n's login rate limiter keys on the client address, and
  behind Render's proxy with the default of `0` every visitor looks like `127.0.0.1`,
  so the limiter counts the whole internet as one client.

---

## Pointing cron-job.org at it

cron-job.org is free and does one thing: an HTTP request on a schedule, from once a
minute up to once a year, with custom method, headers and body. It replaces a Render
cron job, which has no free tier.

**Call the backend directly** unless you specifically want n8n in the middle. The
backend has a route built for this, with a guard against exactly the mistake a
scheduler invites:

| Field | Value |
| --- | --- |
| Method | `POST` |
| URL | `https://soham-backend-dwpp.onrender.com/api/jobs/research-digest` |
| Headers | `Authorization: Bearer <SOHAM_API_KEY>`, `x-cron-secret: <CRON_SECRET>`, `Content-Type: application/json` |
| Body | `{"topic": "What changed in AI regulation this week?", "depth": "standard"}` |
| Schedule | hourly or daily. **Not every minute.** |

The response is `202` with a `runId` and a `statusUrl` in well under a second — the
cron never waits for the research itself. Read the run back with
`GET <statusUrl>` and the same two headers.

What the answers mean: `202` started, `429 CRON_TOO_FREQUENT` the per-topic interval
guard refused it (the `Retry-After` header says how long), `401 INVALID_CRON_SECRET`,
`503 CRON_NOT_CONFIGURED` this deployment has no `CRON_SECRET` set, `501
RESEARCH_NOT_CONFIGURED` no workflow service is wired up. Each names its own cause.

Three things that will otherwise confuse you:

- **The first call after a spin-down can time out while still working.** A sleeping
  free service takes about a minute to wake. cron-job.org will report a failure; the
  run may have started anyway. Check the status URL before assuming it did not.
- **A minutely job keeps the backend awake permanently** — 744 instance hours,
  the whole free allowance. Schedule what you actually need.
- **cron-job.org's execution frequency caps at 60 per hour**, and it has its own
  request timeout (check its console for the current value). The design above keeps
  every request under a second, which is the only way to stay inside it.

### If you want n8n in the middle instead

Give n8n a Webhook node with Header Auth, then an HTTP Request node:

1. Header Auth credential with `x-cron-secret: <CRON_SECRET>`.
2. The HTTP Request node calls `POST /api/jobs/research-digest` with
   `Authorization: Bearer <SOHAM_API_KEY>` and the same `x-cron-secret`, body
   `{ "topic": "...", "depth": "standard" }`.
3. cron-job.org calls the n8n webhook URL (`https://<n8n-host>/webhook/<path>`) with
   the same header value.

That buys you retries, branching (send to Slack only when `citations > 3`) and history
— at the cost of a second always-on service. Put the API key in an n8n credential,
never in the URL.

## Local

```bash
cd n8n
docker compose up -d
# http://localhost:5678 — create the owner account, build a workflow
```

The local stack runs Postgres alongside n8n, exactly as production does, so a
workflow exported from your laptop imports into Render without surprises.

## Files

- `Dockerfile` — the official image, pinned by `N8N_VERSION`, with `/data` prepared.
- `docker-compose.yml` — n8n + Postgres for local use.
- `env.example` — every variable, annotated, with the values that matter explained.
- `render.yaml` — the Render Blueprint block (`runtime: docker`, `plan: free`).
