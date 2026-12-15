# SOHAM Unified

Monorepo combining the SOHAM backend and frontend in one repository.

## Structure

- `server/` — Node/TypeScript backend (agent orchestration, model routing and fallback chains, Supabase/Pinecone memory and RAG, live-data and news tools). See `server/README.md` and `server/docs/` for setup and architecture.
- `ui/` — Next.js frontend (chat interface, documents RAG chat, account and memory panels, SEO/landing pages). See `ui/README.md` and `ui/docs/` for setup and architecture.

## Getting started

1. Backend: install and run from `server/` (see `server/HOW_TO_RUN.md` and `server/docs/PRODUCTION.md`).
2. Frontend: install and run from `ui/` (see `ui/README.md`).

Environment variable templates are provided in `server/env.example` and `ui/.env.local.example`.

## Notes

- Each subproject keeps its own `package.json`, lockfile, tests, and CI workflow under its own folder (`.github/` inside `server/` and `ui/`).
- This unified repository snapshots the current state of both subprojects, which were previously developed as separate repositories.
