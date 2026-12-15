'use client';

/**
 * useSohamClock — the IST clock SOHAM shows, kept in sync with the server.
 *
 * The hook asks /api/time for the server's instant once, remembers the
 * difference from this device's clock, and ticks once a second. A tab that has
 * been in the background re-syncs when it becomes visible again, and every
 * few minutes while open, so a laptop that slept does not show a stale time.
 *
 * When /api/time cannot be reached the clock keeps working from the device's
 * clock in IST, and `source` says 'device' so the UI can admit it.
 */

import {useCallback, useEffect, useRef, useState} from 'react';
import {fetchSohamServerTime, getSohamTime, type SohamTime} from '@/lib/soham-time';

const RESYNC_INTERVAL_MS = 5 * 60_000;

export interface SohamClockState {
  time: SohamTime;
  /** Server clock minus device clock, in ms. */
  offsetMs: number;
  source: 'server' | 'device';
  isSynced: boolean;
  syncing: boolean;
  /** Nothing has synced with the server yet (or the last sync failed). */
  needsSync: boolean;
  sync: () => void;
}

export function useSohamClock(options: {enabled?: boolean} = {}): SohamClockState {
  const enabled = options.enabled !== false;
  const [offsetMs, setOffsetMs] = useState(0);
  const [source, setSource] = useState<'server' | 'device'>('device');
  const [syncing, setSyncing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const lastSyncRef = useRef(0);
  const inFlightRef = useRef(false);

  const sync = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSyncing(true);
    try {
      const result = await fetchSohamServerTime();
      setOffsetMs(result.offsetMs);
      setSource(result.source);
      lastSyncRef.current = Date.now();
      setNow(Date.now());
    } finally {
      inFlightRef.current = false;
      setSyncing(false);
    }
  }, []);

  // First sync as soon as the clock is shown.
  useEffect(() => {
    if (!enabled) return;
    void sync();
  }, [enabled, sync]);

  // Tick.
  useEffect(() => {
    if (!enabled) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [enabled]);

  // Re-sync when the tab wakes up or after a long while.
  useEffect(() => {
    if (!enabled) return;
    const maybeSync = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastSyncRef.current > RESYNC_INTERVAL_MS) void sync();
      setNow(Date.now());
    };
    document.addEventListener('visibilitychange', maybeSync);
    const interval = window.setInterval(maybeSync, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', maybeSync);
      window.clearInterval(interval);
    };
  }, [enabled, sync]);

  const time = getSohamTime(new Date(now + offsetMs));

  return {
    time,
    offsetMs,
    source,
    isSynced: source === 'server',
    syncing,
    needsSync: source !== 'server',
    sync: () => void sync(),
  };
}
