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

## Hosting it at `/workflow` — as its own service

`/workflow` is a path **on n8n's own host**: `https://soham-n8n.onrender.com/workflow`.
It is a separate Render service, not part of the API server, and nothing proxies
between them. n8n serves itself under that prefix because it is configured to
(`N8N_PATH=/workflow/`), and the backend reaches it over HTTPS when it needs to.

```
browser  ─────────────────────────────►  soham-n8n.onrender.com/workflow   (n8n, its own service)
backend  ── HTTPS, on request ────────►  soham-n8n.onrender.com/workflow/webhook/<path>
```

Why not put it at `/workflow` of the backend instead: it would make the API server
n8n's front door — a sleeping backend would mean an unreachable editor, a backend
redeploy would drop the editor, and the WebSocket the editor holds would have to be
forwarded through a process that exists for other reasons. Separate service, separate
host, separate failure domain.

The four values that describe that address, which must agree with each other because
n8n builds every URL it hands out from them:

| Variable | Value |
| --- | --- |
| `N8N_HOST` | `soham-n8n.onrender.com` |
| `N8N_PATH` | `/workflow/` |
| `N8N_WEBHOOK_URL` | `https://soham-n8n.onrender.com/workflow/` |
| `N8N_EDITOR_BASE_URL` | `https://soham-n8n.onrender.com/workflow/` |

`N8N_PATH` is the one that is slightly fragile upstream — the docs warn that subpath
hosting has rough edges, and there is an in-flight replacement (`N8N_BASE_PATH`). If
you can live with `soham-n8n.onrender.com` at its root instead, leaving `N8N_PATH`
unset is the less interesting configuration and the one n8n tests most.

### The backend calls it, on request

`server/n8n/client.ts` is that direction of traffic and nothing else:

```
POST /api/automations/:slug/run     → POST {N8N_BASE_URL}/webhook/{slug}
GET  /api/automations               → is n8n configured, and where (never a secret)
```

On the backend: `N8N_BASE_URL=https://soham-n8n.onrender.com/workflow` — **prefix
included**, so one request reaches n8n with no rewriting in the middle — plus
`N8N_API_KEY` for the REST API and optionally `N8N_WEBHOOK_SECRET`, sent as
`x-webhook-secret` to webhook nodes configured with Header Auth.

Three failure modes, deliberately distinct: `503 N8N_NOT_CONFIGURED` (this deployment
has no n8n), `502 N8N_UNREACHABLE` (set but not answering — on a free plan usually a
cold start, so the message says so), and `502 N8N_NOT_FOUND` / `N8N_UNAUTHORIZED` (n8n
answered and refused). The slug is matched against one URL segment before it is used,
because it is concatenated into a URL that carries the server's credentials.

To trigger an automation from the UI, the browser calls the backend; the backend
calls n8n. n8n's API key and webhook secret never leave the server.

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

### If the build stops at the base image: `429 Too Many Requests`

```
unexpected status from HEAD request to https://docker.n8n.io/v2/n8nio/n8n/manifests/...: 429
```

n8n's docs point at `docker.n8n.io`, which is a proxy in front of Docker Hub sharing
**one anonymous quota across every user of the proxy** — so shared build machines
(Render's, GitHub's, yours) get rate-limited while the image itself is fine. The
Dockerfile therefore names the image the way Docker Hub names it, `n8nio/n8n`, which
is the same image and the same digest, on a per-IP allowance:

```dockerfile
ARG N8N_IMAGE=n8nio/n8n
ARG N8N_VERSION=3
FROM ${N8N_IMAGE}:${N8N_VERSION}
```

Two things to do if it still 429s:

1. **Retry the deploy.** The limit is a window, not a ban.
2. **Bring a Docker Hub account** (free) and add it under Render → Account Settings →
   Registry Credentials → Docker Hub, then reference it on the service. Authenticated
   pulls get a much larger allowance than anonymous ones.

The tag is `latest` because **n8n publishes no major-version tag**: `n8nio/n8n:3`
answers `not found`, and the registry carries `latest`, `stable` and exact versions.
Guessing a tag is a build failure, which is a worse default than an unpinned one.

The cost of `latest` is real: it moved to v3 on 1 December 2026, v3 removed several
nodes (Function, Item Lists, Cron, Read PDF), and a redeploy months later can arrive
on a different major than the instance was built on. Pin an exact version once you
care — `--build-arg N8N_VERSION=3.7.4` — and note the upgrade is one-way: going back
to 2.x means restoring a backup.

### It builds, boots, and then dies — the two runtime failures

Both of these happened on the first successful build. They have different causes and
neither is a broken image.

**1. `Continuing to scan for open port 8000 (from PORT environment variable)…`**

Render finds the service by scanning the port in `PORT`; n8n listens on `N8N_PORT`.
Two variables, one number. Render's default `PORT` is **8000**, n8n's default is
**5678**, and the blueprint says 10000 — so unless both are set, the container is
healthy and Render still cannot see it. Both blueprints now set:

```yaml
- key: PORT
  value: 10000
- key: N8N_PORT
  value: 10000
```

**2. `FATAL ERROR: Ineffective mark-compacts near heap limit` → `Exited with status 134`**

That is the 512 MB ceiling, and n8n 3.x does not fit under it: the heap died at
~250 MB during startup, before the editor was ever served, and v3 starts a task
runner by default on top of that. `N8N_RUNNERS_ENABLED=false` is deprecated in v3 and
no longer prevents it.

So there are two honest paths:

| Path | What it takes |
| --- | --- |
| **Try it now, free** | `render.temp.yaml` builds `Dockerfile.temp`, which pins n8n **2.50.x** — the npm-era line, no runner supervisor, smaller baseline. Best effort on 512 MB. |
| **Run n8n 3** | A paid instance with ~1–2 GB (`1c-2g`), building `Dockerfile`. v3 is what everything current is on. |
| **Don't pay and don't compromise** | Run it locally (`docker compose up`). The editor is identical; only the public URL is missing. |

`NODE_OPTIONS=--max-old-space-size=320` in the temp blueprint keeps the JS heap inside
the container so that, when it does run out, the log says so instead of the process
disappearing.

### The fix didn't reach the service

A redeploy can run the **old service definition** — same Dockerfile, same environment
— while the repository says something else. Two ways that happens, and both look like
"the fix didn't work":

- the service was created in the dashboard by hand, so `render.yaml` was never its
  source of truth and editing the file does nothing to it;
- the service is blueprint-managed but the blueprint hasn't been synced, so deploys
  rebuild the previous settings from the previous commit.

The log tells you which definition is actually running, without guessing:

| In the deploy log | Means |
| --- | --- |
| `Continuing to scan for open port 8000` | `PORT` is not 10000 in the running service — the env from the YAML never arrived |
| migration names you don't recognise, ~150 of them, then a heap OOM | it built `Dockerfile` (n8n 3.x), not `Dockerfile.temp` (2.x) |
| `ARG`/`FROM` line numbers don't match the file | same — an old Dockerfile |

Check **Settings → Dockerfile Path** on the service. If it still says
`./n8n/Dockerfile`, the YAML never reached it: either sync the blueprint, or set it by
hand (`./n8n/Dockerfile.temp` for the temp instance) along with `PORT=10000` and
`N8N_PORT=10000`.

### Checking the image before Render does

```bash
docker build -f n8n/Dockerfile -t soham-n8n .    # same context and Dockerfile as Render
docker run --rm -p 5678:10000 soham-n8n          # http://localhost:5678
```

A failed build here is the same failure, four minutes earlier. A successful deploy
log ends with n8n reporting its editor URL and, on the first boot, running its
database migrations.

## The temporary instance: no Postgres

`render.temp.yaml` is the same service with the database left out — SQLite, in the
container, which on Render means **ephemeral**. It is the fastest way to see n8n
running at `<host>/workflow` and let the backend call it, and it is disposable by
design.

```
Render → New → Blueprint → this repository → Blueprint Path: n8n/render.temp.yaml
```

| | `render.temp.yaml` | `render.yaml` |
| --- | --- | --- |
| Database | SQLite in the container | Postgres (Supabase) |
| Survives a restart | **no** | yes |
| Survives a spin-down (15 min idle) | **no** | yes |
| Setup | deploy it | deploy it, plus a Postgres and a schema |
| Good for | an afternoon of trying it | anything you would mind losing |

What "no" means in practice: a free service spins down after 15 minutes idle, so
**workflows, credentials and history disappear every time it sleeps** — and the
sleep is invisible until you come back to an empty instance. The backend wiring is
identical either way (`N8N_BASE_URL=https://<host>/workflow`), so moving from this to
the real service later is a change of blueprint, not of code.

To remove it: delete the service in Render and unset `N8N_BASE_URL` on the backend.
Nothing else refers to it.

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
workflow exported from your laptop imports into Render without surprises. To rehearse
the production prefix too:

```bash
N8N_PATH=/workflow/ N8N_WEBHOOK_URL=http://localhost:5678/workflow/ docker compose up -d
# editor at http://localhost:5678/workflow
# and, in server/.env: N8N_BASE_URL=http://localhost:5678/workflow
```

## Files

- `Dockerfile` — the official image, pinned by `N8N_VERSION`, with `/data` prepared.
- `docker-compose.yml` — n8n + Postgres for local use.
- `env.example` — every variable, annotated, with the values that matter explained.
- `render.yaml` — the Render Blueprint block (`runtime: docker`, `plan: free`), with
  Postgres.
- `render.temp.yaml` — the same service without a database. Throwaway; see above.
- `Dockerfile.temp` — n8n 2.x, pinned, for the 512 MB case. Used by `render.temp.yaml`.
