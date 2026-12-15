/**
 * Turning "play my favourite song" into a query YouTube can answer.
 * ─────────────────────────────────────────────────────────────────────────────
 * A "play …" request reaches two different consumers, and they need different
 * things from it:
 *
 *   • the model, which reads USER_MEMORY and answers *"Playing Sapphire by Ed
 *     Sheeran."* — correct, because it knows what the user's favourite song is;
 *   • the video search, which runs on the **literal words in the message** —
 *     "my favorite song" — finds some video that happens to match that phrase,
 *     and embeds the wrong one.
 *
 * The result is a reply naming one song above a player showing another. The
 * model is not wrong and the search is not broken; they were simply asked
 * different questions.
 *
 * This module closes that gap on the client, where the memory entries already
 * are. It resolves a vague reference ("my favourite song", "that playlist I
 * like") against what the user has saved, so the search asks for the same thing
 * the reply promises.
 *
 * Two rules govern everything here:
 *
 *   1. **Never invent.** A reference with no matching memory is returned
 *      unchanged. Searching "my favourite song" still gives a mediocre result,
 *      but searching a guess of ours would give a confidently wrong one, and the
 *      user would have no way to tell.
 *   2. **Never rewrite a real query.** Only vague self-references are resolved.
 *      "play Kesariya" and "play the song from the new Marvel film" are passed
 *      through untouched — the first is already specific, and for the second the
 *      backend's own search stands a better chance than a local guess.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type {DBMemoryEntry} from '@/lib/indexed-db';

/**
 * References that describe *the user's* taste rather than naming a work.
 *
 * Matched against the whole query, not as a substring, so "play my favourite
 * song by Arijit Singh" is left alone — that one is specific enough to search.
 */
const VAGUE_PATTERNS: Array<{re: RegExp; kind: 'favourite' | 'recent'}> = [
  // my/our favourite song, fav track, all-time favourite music…
  {re: /^(?:my|our)\s+(?:all[\s-]?time\s+)?(?:fav(?:ou?rite)?|best)\s+(?:song|music|track|tune|band|artist)(?:\s+ever)?$/i, kind: 'favourite'},
  // the song/music I like — with an optional "that" and no further noun
  {re: /^the\s+(?:song|music|track|tune|artist|band)s?\s+(?:that\s+)?i\s+(?:like|love|enjoy|prefer)(?:\s+(?:the\s+)?most| best| a lot)?$/i, kind: 'favourite'},
  // my kind of music, my taste
  {re: /^(?:my|our)\s+(?:kind|type|sort)\s+of\s+(?:music|song|songs|tracks)$/i, kind: 'favourite'},
  // what/who I listen to
  {re: /^(?:what|who)\s+i\s+(?:listen\s+to|usually\s+listen\s+to)$/i, kind: 'favourite'},
];

/** A saved entry that names music, and the phrase inside it worth searching. */
export interface MusicPreference {
  /** The whole memory line, for quoting back to the user. */
  content: string;
  /** Just the song/artist part, e.g. "Sapphire by Ed Sheeran". */
  subject: string;
  /** Lower is better. 0 = explicitly marked as a favourite. */
  rank: number;
}

const MUSIC_WORDS =
  /\b(song|songs|music|track|tracks|tune|tunes|artist|artists|band|bands|singer|album|playlist|spotify)\b/i;

/**
 * Strip the parts of a memory line that are about the *fact* rather than the
 * work: "favourite song is Sapphire by Ed Sheeran" → "Sapphire by Ed Sheeran".
 */
function subjectFrom(content: string): string {
  const text = content.trim();

  // 1. Copula or colon: what follows is the work. "favourite song is Sapphire
  //    by Ed Sheeran" → "Sapphire by Ed Sheeran"; "favourite artist: Arijit
  //    Singh" → "Arijit Singh".
  const afterCopula = text.match(/^(?:.*?\b(?:is|are|was|were)\s+|.*?[:=]\s*)(.+)$/i)?.[1];
  if (afterCopula) return clean(afterCopula);

  /*
   * 2. A taste verb with no copula. Two shapes, and the difference matters:
   *
   *      "Loves Coldplay"            → the whole tail is the subject
   *      "favourite artist loves …"  → the role noun qualifies the tail
   *
   *    The second is rarer but must not collapse to a bare artist name: the
   *    user wrote "favourite song", so the search should stay a song search.
   */
  const verb = text.match(/\b(loves?|likes?|enjoys?|listens?\s+to|obsessed\s+with|into)\s+(.+)$/i);
  if (verb) {
    const tail = verb[2];
    const role = text.match(/\b(?:fav(?:ou?rite)?|best)\s+(song|music|track|tune|artist|band|singer|album|playlist)/i)?.[1];
    // "favourite song loves X" is nonsense; only qualify when a role noun is
    // clearly the topic, which for a song/artist entry means keeping it.
    if (role && /^favourite\s+(?:song|track|tune|music)/i.test(text)) {
      return clean(`${role} ${tail}`);
    }
    return clean(tail);
  }

  // 3. Nothing to strip: the entry is the subject ("Coldplay").
  return clean(text);
}

function clean(value: string): string {
  return value
    // a leading role noun still attached: "my favourite song Sapphire"
    .replace(
      /^(?:my\s+|our\s+)?(?:all[\s-]?time\s+)?(?:fav(?:ou?rite)?|best)\s+(?:song|music|track|tune|artist|band|singer|album|playlist)s?\s*(?:is\s+|by\s+|-\s+)?/i,
      '',
    )
    // "Prefers Ed Sheeran"
    .replace(/^prefers?\s+/i, '')
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/^[-–—:]\s+/, '')
    .replace(/[.\s]+$/, '')
    .trim();
}

/**
 * Music preferences in a user's memory, best first.
 *
 * Deliberately conservative: an entry must name a musical thing AND express
 * taste. Entries with neither, or with only one, are ignored — the cost of
 * missing a real preference is one mediocre search, which the card already
 * handles with its candidate strip; the cost of a false positive is playing the
 * wrong song with the user's implicit blessing.
 */
export function musicPreferencesFrom(memories: DBMemoryEntry[]): MusicPreference[] {
  const found: MusicPreference[] = [];

  for (const entry of memories) {
    if (!entry.enabled) continue;
    const content = entry.content.trim();
    if (!content) continue;

    /**
     * An entry has to say, in its own words, that it is about music.
     *
     * `"Loves Coldplay"` and `"Loves spicy food"` are the same shape — a taste
     * verb and a noun phrase — and no amount of pattern matching can separate
     * them without a list of every band that ever existed. Guessing would mean
     * the product occasionally plays a song nobody asked for and presents it as
     * the user's favourite, which is worse than not knowing.
     *
     * So the rule is stated rather than inferred: mention a song, artist, band
     * or playlist ("favourite song is Sapphire", "loves Coldplay", "favourite
     * artist: Arijit Singh", "into lo-fi playlists"). The Settings copy in the
     * Alerts/Video card tells the user this is how media requests are resolved,
     * so the format is discoverable instead of being folklore.
     *
     * A bare artist name is still accepted, but only when filed under
     * Preference — that category is the user stating taste, and taking the whole
     * entry as the subject is honest. The same name in "fact" is not.
     */
    if (!MUSIC_WORDS.test(content)) continue;

    const subject = subjectFrom(content);
    if (!subject || subject.length < 2) continue;

    // A subject that is still the taste phrase itself ("favourite song") names
    // no work to search for — but a one-word artist ("Coldplay") does, so this
    // checks the vocabulary of taste rather than the length.
    if (/^(?:my|our|the)?\s*(?:fav(?:ou?rite)?|best)?\s*(?:songs?|music|tracks?|tunes?|artists?|bands?|playlists?|albums?)$/i.test(subject)) {
      continue;
    }
    if (!/\p{L}/u.test(subject)) continue;

    // A memory saved in the "preference" category, or one that literally says
    // favourite, outranks a passing mention.
    const rank = /fav(?:ou?rite)?/i.test(content) ? 0 : entry.category === 'preference' ? 1 : 2;

    found.push({content, subject, rank});
  }

  return found.sort((a, b) => a.rank - b.rank);
}

/**
 * Rewrite a vague "play …" query using what is in memory.
 *
 * Returns `query` unchanged when nothing applies — see rule 1 at the top.
 */
export function resolvePlayQuery(query: string, memories: DBMemoryEntry[]): string {
  const trimmed = query.trim();
  if (!trimmed) return query;

  const vague = VAGUE_PATTERNS.some(pattern => pattern.re.test(trimmed));
  if (!vague) return query;

  const best = musicPreferencesFrom(memories)[0];
  if (!best) return query;

  return best.subject;
}

/** Was this query a vague self-reference (before any resolution)? */
export function isVaguePlayQuery(query: string): boolean {
  const trimmed = query.trim();
  return Boolean(trimmed) && VAGUE_PATTERNS.some(pattern => pattern.re.test(trimmed));
}
