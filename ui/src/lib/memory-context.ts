/**
 * Whether the browser still assembles the personal-context block itself.
 *
 * ── What the block is ─────────────────────────────────────────────────────────
 *
 * A short plain-text trailer appended to the outgoing message:
 *
 *   USER_MEMORY
 *   pref: Prefers concise answers
 *   fact: Studies Physics
 *
 * The model reads it as part of the prompt, and the backend strips it back out
 * before storing the message. It exists because memories live in the browser's
 * IndexedDB — they were never uploaded as structured data.
 *
 * ── Why it is being retired ───────────────────────────────────────────────────
 *
 * Personal context assembled in the browser is context an attacker can assemble
 * too: anything that can run script on the page can put another user's profile
 * into the prompt, and nothing downstream can tell the difference. The backend
 * now derives owner-scoped context from the signed-in user's token instead,
 * which is both accurate and unforgeable.
 *
 * ── Why the flag defaults to "on" ─────────────────────────────────────────────
 *
 * Because removing it early is a silent data-loss bug, not a security win. If
 * the backend is not yet injecting that context, a user's assistant forgets
 * every preference they ever expressed — with no error, no log and no way for
 * them to tell it from the model simply getting worse.
 *
 * So this is a staged cutover, and the flag makes the last step one line:
 *
 *   1. Ship this with the flag OFF (browser block still sent). No change in
 *      behaviour. Verify the backend rolls out.
 *   2. Confirm with a real signed-in account that a stated preference survives
 *      a fresh conversation *with the block disabled in devtools*.
 *   3. Set NEXT_PUBLIC_SERVER_SUPPLIES_MEMORY=true.
 *   4. Delete this file and the `memoryBlock` parameter entirely.
 *
 * Setting it true before step 2 is verified is the one mistake to avoid.
 */
export function serverSuppliesMemoryContext(): boolean {
  return process.env.NEXT_PUBLIC_SERVER_SUPPLIES_MEMORY === 'true';
}
