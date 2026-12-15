# Documents (RAG)

Answers grounded in the user's own files. This covers what is in the frontend
repository, what the backend already had, and the one thing that was missing.

## The short version

The backend has had full document RAG for some time: upload → extract → chunk →
embed → store in Upstash Vector, then on every chat turn it runs
`searchDocuments(userId, message, 4)` and injects the best passages as a
"Your documents" context block. Nothing in that pipeline was missing.

What was missing was that **no one could put a document in**. The retrieval half
was live and unreachable. This change adds the UI for it.

## What a user sees

Sidebar → **Documents** (under *Workspace*, above *Visual Math Solver*):

- **Choose a file**, or drop one onto the zone. PDF, DOCX, TXT, MD, CSV, JSON,
  XML, HTML, RTF, logs, YAML — up to 10 MB, matching the backend's limit.
- Each row shows its state rather than a promise:
  - **Indexing** — uploading/embedding; retrieval cannot use it yet
  - **Searchable** — with a passage count; this is what RAG actually searches
  - **Failed** — with the backend's own reason ("scanned image PDFs are not
    supported yet", "is Upstash Vector configured?", …)
- Deleting removes the registry entry *and* its vectors, so a deleted file stops
  being retrieved.

The composer shows a small **"N docs"** note once at least one document is
searchable, so the grounding is visible without a banner.

## The rule the UI follows

A document counts as searchable only when `status === 'ready'` **and**
`chunkCount > 0`.

A file with zero vectors contributes nothing to retrieval, so showing it with a
tick would be a lie — the user would stop rephrasing and blame the model. This is
the single most important invariant here, and `scripts/test-documents.mjs` pins
it down with 31 assertions.

## When document search fails

The backend reports layer failures in `done.degradedLayers`. `documents` is the
Document RAG layer, and it gets its own wording under the answer:

> Your documents could not be searched this time — this answer does not use them.

rather than the generic "this answer may come from model knowledge", which is
true but unhelpful when the user asked about a file they uploaded.

## Architecture

```
browser
  └── /api/documents            GET  list      ┐
  └── /api/documents            POST upload    ├─ Next.js proxy routes
  └── /api/documents/[id]       DELETE         ┘  (SOHAM_API_KEY stays server-side)
        │
        └── backend /api/documents{,/upload,/:id}
              └── document-rag.ts → Upstash Vector (namespace "docs")
```

Retrieval is **not** wired through this UI. It happens on the server during the
chat turn, keyed on the `userId` the chat request already carries, so a document
is used the moment it is searchable — the message itself does not change.

## Pre-flight checks (client and server)

Rejected before an upload leaves the browser, so a wrong file fails instantly
instead of after a 10 MB round trip:

| Check | Where | Result |
|---|---|---|
| `size > 10 MB` | proxy + hook | 413 / inline error naming the size |
| empty file | proxy | 400 |
| extension not supported | hook | inline error |
| `userId` missing/unsafe | proxy | 400 |

`userId` is charset-restricted and length-capped in the proxy because it becomes
part of an Upstash vector id (`doc:{userId}:{docId}:{n}`) and a Supabase filter
value.

## Ownership: a known gap, stated plainly

The backend keys documents by a **caller-supplied `userId`** and has no token
verifier of its own. The proxy does not change that: it forwards the id the
browser gives it, exactly as the chat stream already does for memory and RAG
retrieval. It is the same gap that affects `/api/upload-image` and
`/api/transcribe`.

Closing it needs a server-side Firebase ID-token verifier and a service account
credential, which is a deployment decision rather than a UI change. Until then,
anyone who can reach the backend with the API key can name another user's id.

## Verifying by hand

```bash
# backend (needs SOHAM_API_KEY, and Upstash for successful ingests)
cd SOHAM-backend && SOHAM_API_KEY=test-key PORT=8080 npm run dev

# frontend
SOHAM_API_KEY=test-key SERVER_URL=http://localhost:8080 npm run dev

curl "localhost:3000/api/documents?userId=demo-user"
curl -X POST localhost:3000/api/documents \
  -F "userId=demo-user" -F "file=@notes.txt"
curl -X DELETE "localhost:3000/api/documents/<id>?userId=demo-user"
```

Without Upstash configured, upload correctly returns 422 with the backend's own
message and the document appears in the list as **Failed** — which is the state
the UI is built to show honestly.

## Tests

`npm run test:documents` — 31 assertions over the parsing and honesty rules:
a missing chunk count becomes 0 (not `undefined`), an unknown status is treated
as `processing` (never `ready`), a record with no id is dropped, a long name is
capped, and a `ready` document with zero chunks is **not** searchable.

Runs in `npm run verify` and in CI.
