#!/usr/bin/env node
/**
 * Checks for src/lib/chat-video-query.ts — "play my favourite song".
 * ─────────────────────────────────────────────────────────────────────────────
 * The resolver is pure logic with no React and no DOM, so it is checked here
 * rather than behind the vitest files in src/lib (vitest is not a dependency of
 * this package, so those never run).
 *
 * The source is TypeScript, so this script compiles it with the project's own
 * tsc into a temp folder and imports the result. That keeps the assertions
 * pointed at the real implementation instead of a copy that can drift.
 *
 *   node scripts/test-play-query.mjs
 *
 * Exits non-zero on the first failing expectation, so it is usable as a gate.
 */
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const out = mkdtempSync(join(tmpdir(), 'soham-play-query-'));
let mod;
try {
  // tsc exits non-zero for the one type-only import it cannot resolve outside
  // the app's tsconfig (`@/lib/indexed-db`), but it still emits the JavaScript.
  // The emitted module is all this script runs, so that exit code is expected.
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      [
        'tsc',
        'src/lib/chat-video-query.ts',
        '--target', 'es2022',
        '--module', 'esnext',
        '--moduleResolution', 'bundler',
        '--skipLibCheck',
        '--outDir', out,
      ],
      // tsc writes diagnostics to stdout, not stderr.
      {stdio: ['ignore', 'pipe', 'pipe']},
    );
  } catch (error) {
    const output = `${error?.stdout ?? ''}${error?.stderr ?? ''}`;
    const onlyKnown =
      output.includes("Cannot find module '@/lib/indexed-db'") &&
      !/error TS\d+/.test(output.replace(/error TS2307:[^\n]*/g, ''));
    if (!onlyKnown) {
      console.error(output);
      throw new Error('chat-video-query.ts did not compile.');
    }
  }
  mod = await import(join(out, 'chat-video-query.js'));
} finally {
  // Imported above, so the file is already in memory; the folder can go.
  rmSync(out, {recursive: true, force: true});
}

const {resolvePlayQuery, isVaguePlayQuery, musicPreferencesFrom} = mod;

const mem = (content, category = 'preference', enabled = true) => ({
  id: content, userId: 'u', content, category, source: 'user',
  createdAt: '', updatedAt: '', enabled,
});

let fail = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) fail++;
  console.log(ok ? 'PASS' : 'FAIL', name);
  if (!ok) console.log('   want:', JSON.stringify(want), '\n   got: ', JSON.stringify(got));
};

// ── The exact case that failed ───────────────────────────────────────────────
const favSong = [mem('favourite song is Sapphire by Ed Sheeran')];
check('reported bug: "my favorite song"', resolvePlayQuery('my favorite song', favSong), 'Sapphire by Ed Sheeran');
check('british spelling', resolvePlayQuery('my favourite song', favSong), 'Sapphire by Ed Sheeran');
check('"the song I like"', resolvePlayQuery('the song I like', favSong), 'Sapphire by Ed Sheeran');
check('"my fav track"', resolvePlayQuery('my fav track', favSong), 'Sapphire by Ed Sheeran');

// ── Rule 1: never invent ─────────────────────────────────────────────────────
check('no memories at all', resolvePlayQuery('my favorite song', []), 'my favorite song');
check('memories with no music', resolvePlayQuery('my favorite song', [mem('Prefers Python'), mem('Class 12 PCM', 'fact')]), 'my favorite song');
check('music memory, no taste', resolvePlayQuery('my favorite song', [mem('Listened to Sapphire yesterday', 'context')]), 'my favorite song');
check('taste, no music memory', resolvePlayQuery('my favorite song', [mem('Loves spicy food')]), 'my favorite song');

// ── Rule 2: never rewrite a specific query ───────────────────────────────────
for (const q of [
  'Kesariya',
  'Sapphire by Ed Sheeran',
  'my favourite song by Arijit Singh',   // vague + specific: searchable as-is
  'the song from the new Marvel film',
  'lofi beats to study to',
]) {
  check(`left alone: ${q}`, resolvePlayQuery(q, favSong), q);
}

// ── Artist-only and other memory shapes ──────────────────────────────────────
check('artist preference', resolvePlayQuery('my favorite artist', [mem('Favourite artist is Arijit Singh')]), 'Arijit Singh');
check('colon form', resolvePlayQuery('my favorite song', [mem('favorite song: Kesariya')]), 'Kesariya');
// "Loves Coldplay" names no music noun, so it is NOT used — deliberate: the
// same shape covers "Loves spicy food", and guessing played absurd results.
check('taste verb without music noun is not used', resolvePlayQuery('the song I like', [mem('Loves Coldplay')]), 'the song I like');
// Contractions strip determiners, which is fine for a search query.
check('explicit music noun is used', resolvePlayQuery('the song I like', [mem('loves the band Coldplay')]), 'band Coldplay');
// A bare artist is accepted only via the explicit music-noun rule, so a
// preference entry of just "Coldplay" is not enough. This is the conservative
// choice described in the module docs.
check('preference category alone is not enough', resolvePlayQuery('my favorite artist', [mem('Coldplay', 'preference')]), 'my favorite artist');
// A "fact" that states a favourite song IS a statement of taste — the category
// is a filing choice, not a claim about what the sentence means.
check('fact stating a favourite still counts', resolvePlayQuery('my favorite song', [mem('favourite song is Sapphire', 'fact')]), 'Sapphire');
check('bare artist in fact is not enough', resolvePlayQuery('my favorite artist', [mem('Ed Sheeran', 'fact')]), 'my favorite artist');

// ── Disabled entries must not count ─────────────────────────────────────────
check('disabled memory ignored', resolvePlayQuery('my favorite song', [mem('favourite song is Sapphire', 'preference', false)]), 'my favorite song');

// ── Ranking: explicit favourite beats passing preference ────────────────────
check(
  'favourite outranks preference',
  resolvePlayQuery('my favorite song', [
    mem('Likes Arijit Singh'),
    mem('Favourite song is Sapphire by Ed Sheeran'),
  ]),
  'Sapphire by Ed Sheeran',
);

// ── isVaguePlayQuery ────────────────────────────────────────────────────────
check('isVague yes', isVaguePlayQuery('my favorite song'), true);
check('isVague no', isVaguePlayQuery('Kesariya'), false);
check('isVague empty', isVaguePlayQuery('   '), false);

console.log('\npreferences found:', JSON.stringify(musicPreferencesFrom(favSong), null, 1));
console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`);
process.exit(fail === 0 ? 0 : 1);
