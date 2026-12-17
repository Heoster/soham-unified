/**
 * device-identity — who "you" are when the backend cannot verify you.
 *
 * SOHAM's server-side memory is owner-scoped, and an owner is proven by a
 * signed ID token. With no signed-in user there is no owner, so the backend
 * reads no memory and writes none — correctly, because a server-issued
 * anonymous id would be a row in a shared database that could be handed to the
 * wrong visitor, and it would turn "we could not verify you" into "we are
 * quietly profiling an unverified person".
 *
 * That left the assistant greeting a returning visitor as a stranger every
 * time. This module supplies the other half of the answer: a **device** id that
 * never leaves the browser.
 *
 * Rules, and why they are rules:
 *
 *   • the id is generated locally (`crypto.randomUUID`) and stored in
 *     `localStorage` — it is never sent to the server *as an identity*, only
 *     used as an IndexedDB key. Posting it would make it an identifier we hold,
 *     which is exactly what the anonymous path is avoiding;
 *   • it is prefixed `device:` everywhere it is used as an owner, so a device
 *     key can never collide with a Firebase uid;
 *   • if storage is unavailable (private mode, disabled, SSR) there is no id,
 *     and memory simply does not persist — no crashing, no silent server write;
 *   • clearing site data deletes the key and therefore the memory with it.
 *
 * The consequence is intended: memory does not follow a user from phone to
 * laptop, and it does not survive clearing the browser. That is the trade for
 * not having an account.
 */

const STORAGE_KEY = 'soham.device-id';

/** Owner-id namespace for device memory. Kept in sync with the server-side readers. */
export const DEVICE_OWNER_PREFIX = 'device:';

/**
 * Whether this browser can keep a device id at all. Server rendering and
 * storage-blocked browsers cannot.
 */
export function canStoreDeviceIdentity(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const probe = `${STORAGE_KEY}.probe`;
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/** A v4-shaped UUID without depending on `crypto.randomUUID` being present. */
function randomId(): string {
  const globalCrypto = typeof crypto !== 'undefined' ? crypto : undefined;
  if (globalCrypto?.randomUUID) return globalCrypto.randomUUID();
  if (globalCrypto?.getRandomValues) {
    const bytes = globalCrypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * This browser's device id, created on first use.
 *
 * Returns '' when there is nowhere to keep it — callers then treat memory as
 * unavailable rather than inventing a per-session id that would look like a new
 * person on every reload.
 */
export function getDeviceId(): string {
  if (!canStoreDeviceIdentity()) return '';
  try {
    const existing = window.localStorage.getItem(STORAGE_KEY);
    if (existing && existing.length >= 8 && existing.length <= 64) return existing;
    const created = randomId();
    window.localStorage.setItem(STORAGE_KEY, created);
    return created;
  } catch {
    return '';
  }
}

/** The IndexedDB owner key for this device, or '' when it has none. */
export function deviceOwnerId(): string {
  const id = getDeviceId();
  return id ? `${DEVICE_OWNER_PREFIX}${id}` : '';
}

/** True when an owner id belongs to a device rather than a signed-in account. */
export function isDeviceOwner(ownerId: string | undefined | null): boolean {
  return typeof ownerId === 'string' && ownerId.startsWith(DEVICE_OWNER_PREFIX);
}

/**
 * The key memory is stored under: the signed-in uid when there is one, the
 * device otherwise. Never both — a signed-in user's memory and an anonymous
 * visitor's memory must not merge by accident.
 */
export function memoryOwnerFor(userId: string | undefined | null): string {
  if (userId) return userId;
  return deviceOwnerId();
}

/**
 * For tests and for "forget this device": drops the id, which orphans every
 * entry keyed by it. The memory panel's "clear all" is the user-facing version;
 * this exists so the identity itself can be reset in one place.
 */
export function forgetDeviceId(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to do: an unreadable id was already unusable.
  }
}
