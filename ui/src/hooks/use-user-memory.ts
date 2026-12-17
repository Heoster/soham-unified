'use client';

/**
 * useUserMemory — load, save, and inject user memory entries.
 *
 * Memory entries are stored locally in IndexedDB (store: 'memories').
 * They are never sent to the server as structured data; instead, a compact
 * plain-text block is appended to the outgoing message so the LLM always
 * has them in context — identical in spirit to the SOHAM_CLOCK block.
 *
 * Token budget: each entry is one line (~8 tokens). The block header is
 * 2 tokens. Max 20 enabled entries → ~162 tokens worst-case.
 *
 * Injection format (backend strips this via stripInjectedContext):
 *
 *   USER_MEMORY
 *   pref: Prefers concise answers
 *   fact: Name is Soham, 17 y/o, Class 12 PCM
 *   ctx: Learning full-stack dev with Next.js
 *   skill: Python, TypeScript, basic ML
 *
 * ── Anonymous visitors ────────────────────────────────────────────────────────
 *
 * The hook takes a uid *or nothing*. With no uid it falls back to this browser's
 * device id (`lib/device-identity.ts`), so a visitor the backend cannot verify
 * still gets memory — kept in the same IndexedDB store, under a `device:` owner,
 * never uploaded and never shared with another device or another account. The
 * returned `scope` says which one is in use, and the UI says so too: a person
 * should know whether what SOHAM remembers about them is tied to their account
 * or to this phone.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  idbGetMemories,
  idbPutMemory,
  idbDeleteMemory,
  idbDeleteAllMemories,
  type DBMemoryEntry,
} from '@/lib/indexed-db';
import { memoryOwnerFor } from '@/lib/device-identity';

// ─── Category short labels (keeps injection compact) ─────────────────────────
const CATEGORY_LABEL: Record<DBMemoryEntry['category'], string> = {
  preference: 'pref',
  fact:       'fact',
  context:    'ctx',
  skill:      'skill',
};

// ─── Max entries injected (token guard) ──────────────────────────────────────
const MAX_INJECT = 20;

// ─── Public API ───────────────────────────────────────────────────────────────

export interface UseUserMemoryReturn {
  memories: DBMemoryEntry[];
  /**
   * The IndexedDB owner these entries belong to: the signed-in uid, or this
   * device's `device:…` key. Empty when neither exists (storage blocked).
   */
  ownerId: string;
  /**
   * `account` when memory follows the signed-in user, `device` when it lives on
   * this browser only. The UI must say which — "SOHAM remembers you" means
   * different things in each case.
   */
  scope: 'account' | 'device';
  loading: boolean;
  /** Add or update an entry (omit id for new entries). */
  saveMemory: (
    entry: Omit<DBMemoryEntry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ) => Promise<DBMemoryEntry>;
  /** Toggle the enabled flag on an existing entry. */
  toggleMemory: (id: string, enabled: boolean) => Promise<void>;
  /** Delete one entry. */
  deleteMemory: (id: string) => Promise<void>;
  /** Delete all entries for this user. */
  clearAllMemories: () => Promise<void>;
  /**
   * Returns the compact USER_MEMORY block to append to the outgoing message,
   * or an empty string when there are no enabled entries.
   */
  memoryContext: () => string;
}

export function useUserMemory(userId: string | undefined): UseUserMemoryReturn {
  const [memories, setMemories] = useState<DBMemoryEntry[]>([]);
  const [loading, setLoading]   = useState(true);

  /*
   * No uid is not "no memory": it is device memory. `memoryOwnerFor` returns the
   * uid when there is one and this browser's key otherwise, and '' when the
   * browser cannot keep an id at all (private mode, storage disabled).
   */
  const ownerId = useMemo(() => memoryOwnerFor(userId), [userId]);
  const scope: 'account' | 'device' = userId ? 'account' : 'device';

  // ── Load on mount / owner change ──────────────────────────────────────────
  useEffect(() => {
    if (!ownerId) {
      setMemories([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    idbGetMemories(ownerId)
      .then(setMemories)
      .catch(() => setMemories([]))
      .finally(() => setLoading(false));
  }, [ownerId]);

  // ── Save (add or update) ──────────────────────────────────────────────────
  const saveMemory = useCallback(
    async (
      entry: Omit<DBMemoryEntry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
    ): Promise<DBMemoryEntry> => {
      const now = new Date().toISOString();
      const existing = entry.id ? memories.find(m => m.id === entry.id) : undefined;
      const full: DBMemoryEntry = {
        id:        entry.id ?? crypto.randomUUID(),
        // The hook's owner wins over anything the caller passed: writing an
        // entry into a different bucket is how one person's memory would end up
        // in another's session.
        userId:    ownerId || entry.userId,
        content:   entry.content.trim().slice(0, 120), // hard cap
        category:  entry.category,
        source:    entry.source,
        enabled:   entry.enabled,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await idbPutMemory(full);
      setMemories(prev => {
        const without = prev.filter(m => m.id !== full.id);
        return [...without, full].sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
        );
      });
      return full;
    },
    [memories, ownerId],
  );

  // ── Toggle enabled ────────────────────────────────────────────────────────
  const toggleMemory = useCallback(
    async (id: string, enabled: boolean): Promise<void> => {
      const entry = memories.find(m => m.id === id);
      if (!entry) return;
      const updated: DBMemoryEntry = { ...entry, enabled, updatedAt: new Date().toISOString() };
      await idbPutMemory(updated);
      setMemories(prev => prev.map(m => (m.id === id ? updated : m)));
    },
    [memories],
  );

  // ── Delete one ────────────────────────────────────────────────────────────
  const deleteMemory = useCallback(
    async (id: string): Promise<void> => {
      await idbDeleteMemory(id);
      setMemories(prev => prev.filter(m => m.id !== id));
    },
    [],
  );

  // ── Clear all ─────────────────────────────────────────────────────────────
  const clearAllMemories = useCallback(async (): Promise<void> => {
    if (!ownerId) return;
    await idbDeleteAllMemories(ownerId);
    setMemories([]);
  }, [ownerId]);

  // ── Context builder ───────────────────────────────────────────────────────
  const memoryContext = useCallback((): string => {
    const enabled = memories.filter(m => m.enabled).slice(0, MAX_INJECT);
    if (enabled.length === 0) return '';
    const lines = enabled.map(m => `${CATEGORY_LABEL[m.category]}: ${m.content}`);
    return `USER_MEMORY\n${lines.join('\n')}`;
  }, [memories]);

  return {
    memories,
    ownerId,
    scope,
    loading,
    saveMemory,
    toggleMemory,
    deleteMemory,
    clearAllMemories,
    memoryContext,
  };
}
