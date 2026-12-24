# n8n Community, for Render (or any Docker host).
#
# This file exists for two reasons: the deploy stays version-controlled, and the
# version can be pinned. It deliberately does almost nothing else — every piece of
# configuration lives in environment variables (see env.example), because the same
# image has to run on Render, on a laptop, and on a VPS without three forks.
#
# ── Which registry, and why this one ────────────────────────────────────────
#
# n8n documents `docker.n8n.io/n8nio/n8n`. That host is a *proxy in front of Docker
# Hub* with one anonymous quota shared by everybody using it, so build machines —
# Render's, GitHub's, anyone's — hit "429 Too Many Requests" on the manifest, which
# is a rate limit in front of a perfectly good image. Naming the image the way Docker
# Hub names it (`n8nio/n8n`) pulls the same bytes with a per-IP allowance and lets
# registry mirrors recognise it:
#
#   docker.n8n.io/n8nio/n8n:latest  and  n8nio/n8n:latest  →  same digest
#
# Override N8N_IMAGE if you deliberately want a mirror.
ARG N8N_IMAGE=n8nio/n8n

# ── WHICH TAG ──────────────────────────────────────────────────────────────
#
# `latest`, and not a major-version tag, because n8n does not publish one: a build
# with `:3` fails with "docker.io/n8nio/n8n:3: not found" — the registry has `latest`,
# `stable` and exact versions, not `1`/`2`/`3`. Guessing a tag is a build failure,
# which is a worse default than an unpinned one.
#
# The consequence is real and worth knowing: `latest` moves — it became v3 on
# 1 December 2026, and v3 removed several nodes — so a redeploy months later can
# arrive on a different major than the instance was built on. Pin it once you care,
# with an exact version, which is what actually exists:
#
#   docker build --build-arg N8N_VERSION=3.7.4 .
#
# n8n 3 is Docker-only (npm installs stay on 2.x), so an exact `2.x` pin here is the
# only way to keep 2.x in a container.
ARG N8N_VERSION=latest
FROM ${N8N_IMAGE}:${N8N_VERSION}

USER root

# `N8N_USER_FOLDER` is where n8n keeps its `.n8n` directory: the SQLite database
# (unused once Postgres is configured), the encryption key file, and any local
# binary data. On Render that filesystem is ephemeral, which is why the README
# insists on Postgres — a volume is the other option and the free plan cannot
# attach one.
RUN mkdir -p /data && chown -R node:node /data

USER node

ENV N8N_PORT=10000 \
    N8N_USER_FOLDER=/data \
    N8N_DIAGNOSTICS_ENABLED=false \
    EXECUTIONS_DATA_PRUNE=true \
    EXECUTIONS_DATA_MAX_AGE=168

VOLUME ["/data"]
EXPOSE 10000

# The image's own entrypoint runs `n8n start`; nothing here overrides it.
