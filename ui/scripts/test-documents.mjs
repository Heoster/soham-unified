#!/usr/bin/env node
/**
 * Guards the Document RAG client layer.
 * ─────────────────────────────────────────────────────────────────────────────
 * The backend keys documents by a `userId` the caller supplies and returns the
 * record it stored. Everything below is code that has to survive a record it
 * did not write: a missing chunk count, a status it has never heard of, an id
 * that is absent, a name that is a number.
 *
 * The failure this prevents is quiet and expensive. A document that says
 * "Searchable" while it has zero chunks is worse than no document at all: the
 * user stops rephrasing, assumes the file was read, and blames the model. So the
 * checks below are mostly about what the UI must NOT claim.
 *
 * Run through vite-node (`npm run test:documents`), not plain `node`, for the
 * same reason as the Markdown guard: it imports the real `.ts` module, and CI
 * may run a Node that cannot strip types.
 *
 *   npm run test:documents
 */

import {readDocument, readDocuments, usableDocuments, ragCoverage, totalChunks, formatBytes, documentRejectionReason, isSupportedDocument, MAX_DOCUMENT_BYTES} from '../src/lib/chat-documents.ts';

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`PASS  ${name}${detail ? `  ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
}

function ok(name, fn) {
  let result;
  try {
    result = fn();
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}  threw ${error.message}`);
    return;
  }
  check(name, result === true, result === true ? '' : String(result));
}

// ── readDocument: hostile and partial records ────────────────────────────────

console.log('\nreading one record');
ok('a full record survives', () => {
  const doc = readDocument({
    id: 'abc-123',
    name: 'Physics notes.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 2048,
    chunkCount: 12,
    status: 'ready',
    createdAt: '2026-01-02T03:04:05.000Z',
  });
  return (
    doc !== null &&
    doc.id === 'abc-123' &&
    doc.name === 'Physics notes.pdf' &&
    doc.chunkCount === 12 &&
    doc.status === 'ready' &&
    doc.sizeBytes === 2048
  );
});

ok('a record without an id is dropped', () => readDocument({name: 'x.pdf', status: 'ready'}) === null);
ok('a null record is dropped', () => readDocument(null) === null);
ok('a string is dropped', () => readDocument('ready') === null);
ok('an array is dropped', () => readDocument([]) === null);

ok('a missing chunk count becomes 0, not undefined', () => {
  const doc = readDocument({id: 'a', status: 'ready'});
  return doc !== null && doc.chunkCount === 0 && Number.isFinite(doc.chunkCount);
});

ok('a negative or garbage chunk count becomes 0', () => {
  const doc = readDocument({id: 'a', chunkCount: -5, status: 'ready'});
  return doc !== null && doc.chunkCount === 0;
});

ok('a NaN chunk count becomes 0', () => {
  const doc = readDocument({id: 'a', chunkCount: 'many', status: 'ready'});
  return doc !== null && doc.chunkCount === 0;
});

ok('an unknown status is treated as processing, never ready', () => {
  const doc = readDocument({id: 'a', status: 'COMPLETE'});
  return doc !== null && doc.status === 'processing';
});

ok('a missing name gets a readable placeholder', () => {
  const doc = readDocument({id: 'a'});
  return doc !== null && doc.name === 'Untitled document';
});

ok('a numeric name does not reach the DOM', () => {
  const doc = readDocument({id: 'a', name: 42});
  return doc !== null && typeof doc.name === 'string' && doc.name === 'Untitled document';
});

ok('a long name is capped', () => {
  const doc = readDocument({id: 'a', name: 'x'.repeat(500)});
  return doc !== null && doc.name.length === 240;
});

ok('an error string is carried but capped', () => {
  const doc = readDocument({id: 'a', status: 'failed', error: 'e'.repeat(900)});
  return doc !== null && doc.error.length === 300;
});

ok('no error field when there is no error', () => {
  const doc = readDocument({id: 'a', status: 'ready'});
  return doc !== null && !('error' in doc);
});

ok('truncated is only true when literally true', () => {
  const a = readDocument({id: 'a', truncated: 'yes'});
  const b = readDocument({id: 'b', truncated: true});
  return a !== null && b !== null && !('truncated' in a) && b.truncated === true;
});

// ── readDocuments ────────────────────────────────────────────────────────────

console.log('\nreading the list');
ok('bad rows are skipped, good rows kept', () => {
  const docs = readDocuments([{id: 'a', status: 'ready', chunkCount: 2}, null, {name: 'no id'}, 'x', {id: 'b'}]);
  return docs.length === 2 && docs[0].id === 'a' && docs[1].id === 'b';
});

ok('a non-array is an empty list', () => {
  return readDocuments(undefined).length === 0 && readDocuments({documents: []}).length === 0 && readDocuments('nope').length === 0;
});

ok('order is preserved', () => {
  const docs = readDocuments([{id: 'first'}, {id: 'second'}, {id: 'third'}]);
  return docs.map(d => d.id).join(',') === 'first,second,third';
});

// ── usableDocuments / coverage: the honesty rules ────────────────────────────

console.log('\nwhat the UI is allowed to claim');
ok('a ready document with chunks is usable', () => usableDocuments([{id: 'a', status: 'ready', chunkCount: 3}]).length === 1);

ok('a ready document with ZERO chunks is NOT usable', () =>
  usableDocuments([{id: 'a', status: 'ready', chunkCount: 0}]).length === 0
);

ok('a processing document is NOT usable', () =>
  usableDocuments([{id: 'a', status: 'processing', chunkCount: 5}]).length === 0
);

ok('a failed document is NOT usable', () =>
  usableDocuments([{id: 'a', status: 'failed', chunkCount: 0}]).length === 0
);

ok('coverage is "none" when everything is still indexing', () =>
  ragCoverage([{id: 'a', status: 'processing', chunkCount: 0}, {id: 'b', status: 'failed'}]) === 'none'
);

ok('coverage is "ready" once one document is searchable', () =>
  ragCoverage([{id: 'a', status: 'processing'}, {id: 'b', status: 'ready', chunkCount: 4}]) === 'ready'
);

ok('totalChunks counts only searchable documents', () =>
  totalChunks([
    {id: 'a', status: 'ready', chunkCount: 4},
    {id: 'b', status: 'processing', chunkCount: 99},
    {id: 'c', status: 'failed', chunkCount: 7},
  ]) === 4
);

// ── formatting and pre-flight rejection ──────────────────────────────────────

console.log('\nformatting and pre-flight checks');
ok('bytes format at each scale', () => {
  return (
    formatBytes(0) === '0 B' &&
    formatBytes(512) === '512 B' &&
    formatBytes(2048) === '2 KB' &&
    formatBytes(1.4 * 1024 * 1024) === '1.4 MB'
  );
});

ok('an unsupported extension is refused', () => isSupportedDocument({name: 'photo.png'}) === false);
ok('an uppercase extension is accepted', () => isSupportedDocument({name: 'NOTES.PDF'}) === true);

ok('an oversized file is refused with the size in the message', () => {
  const reason = documentRejectionReason({name: 'big.pdf', size: MAX_DOCUMENT_BYTES + 1});
  return typeof reason === 'string' && /10 MB|limit/i.test(reason);
});

ok('an empty file is refused', () => documentRejectionReason({name: 'empty.txt', size: 0}) !== null);

ok('a good file is accepted', () =>
  documentRejectionReason({name: 'notes.md', size: 4096}) === null
);

// ── summary ──────────────────────────────────────────────────────────────────

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILURES'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
