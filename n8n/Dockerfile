# n8n Community, for Render (or any Docker host).
#
# This file exists for two reasons: the deploy stays version-controlled, and the
# version can be pinned. It deliberately does almost nothing else — every piece of
# configuration lives in environment variables (see env.example), because the same
# image has to run on Render, on a laptop, and on a VPS without three forks.
#
# PIN THE VERSION. `latest` is convenient and unrepeatable: a redeploy can move you
# across a major version whose env vars have changed, and n8n's own upgrade notes
# are the only warning you get. Check n8n's release page and build with
#   docker build --build-arg N8N_VERSION=2.x.y .
ARG N8N_VERSION=latest
FROM docker.n8n.io/n8nio/n8n:${N8N_VERSION}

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
