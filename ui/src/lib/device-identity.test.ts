import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_OWNER_PREFIX,
  canStoreDeviceIdentity,
  deviceOwnerId,
  forgetDeviceId,
  getDeviceId,
  isDeviceOwner,
  memoryOwnerFor,
} from './device-identity';

/** A localStorage stand-in with the two behaviours that matter. */
function fakeStorage(behaviour: 'ok' | 'throw' = 'ok') {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      if (behaviour === 'throw') throw new Error('storage disabled');
      return map.has(key) ? (map.get(key) as string) : null;
    },
    setItem(key: string, value: string) {
      if (behaviour === 'throw') throw new Error('storage disabled');
      map.set(key, value);
    },
    removeItem(key: string) {
      if (behaviour === 'throw') throw new Error('storage disabled');
      map.delete(key);
    },
    get size() {
      return map.size;
    },
  };
}

function withWindow(storage: ReturnType<typeof fakeStorage> | null) {
  // The suite runs in the node environment: give it just enough of a window for
  // the id to be stored, and take it away again afterwards.
  (globalThis as unknown as { window?: unknown }).window = storage
    ? { localStorage: storage }
    : undefined;
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
  vi.restoreAllMocks();
});

describe('device identity', () => {
  it('has no identity without a browser to keep one in', () => {
    withWindow(null);
    expect(canStoreDeviceIdentity()).toBe(false);
    expect(getDeviceId()).toBe('');
    expect(deviceOwnerId()).toBe('');
    expect(memoryOwnerFor(undefined)).toBe('');
  });

  it('creates one id and then reuses it', () => {
    withWindow(fakeStorage());
    const first = getDeviceId();
    expect(first.length).toBeGreaterThan(7);
    expect(getDeviceId()).toBe(first);
    expect(deviceOwnerId()).toBe(`${DEVICE_OWNER_PREFIX}${first}`);
  });

  it('keeps device memory in its own namespace, never a uid', () => {
    withWindow(fakeStorage());
    const owner = deviceOwnerId();
    expect(owner.startsWith(DEVICE_OWNER_PREFIX)).toBe(true);
    expect(isDeviceOwner(owner)).toBe(true);
    expect(isDeviceOwner('firebase-uid-123')).toBe(false);
    expect(isDeviceOwner(undefined)).toBe(false);
  });

  it('never mixes a signed-in account with the device bucket', () => {
    withWindow(fakeStorage());
    expect(memoryOwnerFor('firebase-uid-123')).toBe('firebase-uid-123');
    expect(memoryOwnerFor(null)).toBe(deviceOwnerId());
    expect(memoryOwnerFor('')).toBe(deviceOwnerId());
  });

  it('survives storage that refuses to work', () => {
    withWindow(fakeStorage('throw'));
    expect(canStoreDeviceIdentity()).toBe(false);
    expect(getDeviceId()).toBe('');
    expect(deviceOwnerId()).toBe('');
  });

  it('forgets the id on request, which orphans the memory keyed by it', () => {
    const storage = fakeStorage();
    withWindow(storage);
    const first = getDeviceId();
    forgetDeviceId();
    // A new id: the old bucket is unreachable, which is the point.
    const second = getDeviceId();
    expect(second).not.toBe(first);
  });

  it('ignores a stored value that is obviously not an id', () => {
    const storage = fakeStorage();
    withWindow(storage);
    storage.setItem('soham.device-id', 'x');
    const id = getDeviceId();
    expect(id).not.toBe('x');
    expect(id.length).toBeGreaterThan(7);
  });
});
