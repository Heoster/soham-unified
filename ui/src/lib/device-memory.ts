/**
 * device-memory — what SOHAM remembers about a visitor it cannot verify.
 *
 * Written for the unauthenticated case, and only for it:
 *
 *   • storage is IndexedDB, on this device, keyed by the device id
 *     (`lib/device-identity.ts`) — the same store signed-in users already use,
 *     under a `device:` owner;
 *   • nothing is uploaded. The only thing that leaves the browser is the
 *     conversation text the user already sent, to the extractor, which returns
 *     candidates and stores nothing (`server/routes/memory/device-extract.ts`);
 *   • it never writes into an account bucket. The guard is explicit because
 *     that is the one mistake that would leak one person's memory into
 *     another's session.
 *
 * The memory travels back into the prompt the same way signed-in memory does:
 * a compact `USER_MEMORY` trailer on the outgoing message (see
 * `hooks/use-user-memory.ts`), which the backend strips before storing the
 * message and before any tool decision.
 */

import { idbGetMemories, idbPutMemory, type DBMemoryEntry } from './indexed-db';
import { deviceOwnerId, isDeviceOwner } from './device-identity';
import type { LocalMemoryCategory } from './memory-extract-client';

/** Entries one device keeps. Small on purpose: this is context, not a diary. */
export const MAX_DEVICE_MEMORIES = 40;

export interface DeviceMemoryCandidate {
  content: string;
  category: LocalMemoryCategory;
}

/**
 * Append extracted memories to the device bucket.
 *
 * Duplicates (same text, any case) are skipped rather than re-added: the same
 * "prefers short answers" would otherwise accumulate once per turn until it
 * filled the injection budget.
 *
 * Returns how many were actually written. A refusal (no device id, or an owner
 * that is not a device) returns 0 — the caller must be able to tell that
 * nothing was kept without crashing the turn.
 */
export async function storeDeviceMemories(
  candidates: ReadonlyArray<DeviceMemoryCandidate>,
  opts: { ownerId?: string; now?: Date } = {},
): Promise<number> {
  const ownerId = opts.ownerId ?? deviceOwnerId();
  if (!ownerId || !isDeviceOwner(ownerId)) return 0;
  if (!candidates.length) return 0;

  const existing = await idbGetMemories(ownerId).catch(() => [] as DBMemoryEntry[]);
  const known = new Set(existing.map(memory => memory.content.trim().toLowerCase()));
  const now = (opts.now ?? new Date()).toISOString();

  let stored = 0;
  for (const candidate of candidates) {
    const content = candidate.content.trim().slice(0, 120);
    if (!content) continue;
    const key = content.toLowerCase();
    if (known.has(key)) continue;
    known.add(key);

    await idbPutMemory({
      id: crypto.randomUUID(),
      userId: ownerId,
      content,
      category: candidate.category,
      source: 'ai',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    stored += 1;
  }

  /*
   * Trim the oldest entries when the bucket is over its cap. Newest-first is
   * what a person would expect to keep: the most recent conversation is the
   * most relevant context.
   */
  const room = existing.length + stored - MAX_DEVICE_MEMORIES;
  if (room > 0) {
    const updated = await idbGetMemories(ownerId).catch(() => [] as DBMemoryEntry[]);
    const oldest = [...updated]
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .slice(0, room);
    const { idbDeleteMemory } = await import('./indexed-db');
    for (const memory of oldest) await idbDeleteMemory(memory.id).catch(() => undefined);
  }

  return stored;
}

/**
 * Read the device bucket.
 *
 * Returns [] for an account owner, so this helper can never be used to read a
 * signed-in user's memory out of the shared store by accident.
 */
export async function readDeviceMemories(ownerId?: string): Promise<DBMemoryEntry[]> {
  const owner = ownerId ?? deviceOwnerId();
  if (!owner || !isDeviceOwner(owner)) return [];
  return idbGetMemories(owner).catch(() => [] as DBMemoryEntry[]);
}

/** True when this browser can keep device memory at all. */
export function deviceMemoryAvailable(): boolean {
  const owner = deviceOwnerId();
  return Boolean(owner) && isDeviceOwner(owner);
}
