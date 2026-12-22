'use strict';
/*
 * Lost for Words - word logic (no sockets, no timers, no DOM).
 *
 *   tokenise(text)      -> lowercase word tokens (connectors included)
 *   buildPool(entries)  -> shared vocabulary pool from everyone's answers
 *   allocate(...)       -> a mixed word bank per player
 *
 * Kept separate from the game state machine so allocation can be tuned later.
 */

/* Reusable connecting words: unlimited uses, in everyone's bank. */
const CONNECTORS = [
  'the', 'a', 'an', 'of', 'is', 'and', 'to', 'in', 'it', 'my', 'i', 'you',
  'for', 'with', 'on', 'are', 'was', 'not', 'but', 'or', 'that', 'this', 'be',
  'have', 'your', 'we', 'at', 'by', 'as', 'so', 'if', 'no', 'he', 'she',
  'they', 'there'
];
const CONNECTOR_SET = new Set(CONNECTORS);

/* Punctuation players may tap onto an answer. */
const PUNCTUATION = ['.', ',', '!', '?', "'", '-', ':', ';', '...', '"'];
const PUNCT_SET = new Set(PUNCTUATION);

const MAX_TOKEN_LEN = 20;
const MAX_COPIES_PER_WORD = 2;

/* Rough part-of-speech guess (no tagger, no AI): small lists + suffix rules. */
const COMMON_VERBS = new Set(('eat drink run walk jump sleep dance sing shout cry laugh buy sell find lose win ' +
  'make break take give steal hide seek throw catch kick punch kiss hug love hate want need get go come see ' +
  'look watch hear smell taste touch feel think know forget remember say tell ask answer wear carry drive ' +
  'ride fly swim climb fall sit stand lie cook bake burn clean wash paint draw write read play fight dig ' +
  'plant grow cut chop pour spill drop pick push pull open close lock hold shake wobble sneeze lick bite ' +
  'smuggle juggle whisper panic nibble summon yodel sulk haggle gallop explode regret plot').split(' '));
const COMMON_ADJS = new Set(('big small tiny huge tall short fat thin old young new hot cold warm wet dry ' +
  'happy sad angry scary funny weird strange odd lovely nasty dirty clean loud quiet fast slow soft hard ' +
  'sweet sour salty bitter spicy cheap rich poor pretty ugly smelly sticky slimy damp soggy greasy sweaty ' +
  'naked drunk sober brave shy proud smug rude polite lazy busy clever stupid red blue green yellow pink ' +
  'black white purple orange golden silver feral moist pompous slippery haunted awkward majestic unhinged ' +
  'suspicious glittery legendary naughty').split(' '));

function classify(word) {
  const w = String(word).toLowerCase();
  if (COMMON_VERBS.has(w)) return 'verb';
  if (COMMON_ADJS.has(w)) return 'adj';
  if (/['-]/.test(w) || w.length >= 9 || /[qxz]/.test(w)) return 'odd';
  if (/ly$/.test(w) && w.length > 4) return 'adj';
  if (/(ous|ful|ive|ish|less|able|ible|ic|al)$/.test(w) && w.length > 4) return 'adj';
  if (/ing$/.test(w) && w.length >= 6) return 'verb';
  if (/(ed|ize|ise|ify)$/.test(w) && w.length >= 5) return 'verb';
  return 'noun';
}

/* Used to top up a small pool so every player can build something. */

/* Lowercase word tokens. Keeps inner apostrophes/hyphens, drops the rest. */
function tokenise(text) {
  if (typeof text !== 'string') return [];
  const matches = text.toLowerCase().normalize('NFC')
    .replace(/[‘’]/g, "'")
    .match(/[a-zÀ-ɏ0-9]+(?:['-][a-zÀ-ɏ0-9]+)*/g) || [];
  return matches.filter(t => t.length >= 1 && t.length <= MAX_TOKEN_LEN && /[a-zÀ-ɏ]/.test(t));
}

/* Build the shared pool from [{ by, text }]. Connectors are excluded (everyone has them
 * already) and each word is capped at MAX_COPIES_PER_WORD so one joker can't flood it. */
function buildPool(entries) {
  const copies = new Map();
  const pool = [];
  for (const e of entries) {
    for (const t of tokenise(e.text)) {
      if (CONNECTOR_SET.has(t)) continue;
      const n = copies.get(t) || 0;
      if (n >= MAX_COPIES_PER_WORD) continue;
      copies.set(t, n + 1);
      pool.push({ word: t, by: e.by, kind: classify(t) });
    }
  }
  return pool;
}

function shuffle(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/* Cycle used to deal a mixture: nouns, verbs, adjectives and unusual words. */
const DEAL_CYCLE = ['noun', 'verb', 'adj', 'noun', 'odd', 'adj', 'verb', 'noun'];

/*
 * allocate({ pool, playerIds, perPlayer, rng })
 *   -> { banks: { [playerId]: [{ id, word, kind, uses }] } }
 *
 * Every word comes from what the players themselves wrote - nothing is ever added. Deals
 * round-robin (slot by slot, shuffled seat order) so nobody gets first pick, and prefers words
 * written by somebody else. Each pooled word goes to exactly one player. Banks are all the
 * same size: perPlayer, or fewer when the pool is small (pool size / players, rounded down).
 */
function allocate(opts) {
  const rng = opts.rng || Math.random;
  const players = opts.playerIds.length || 1;
  const size = Math.min(opts.perPlayer || 16, Math.floor(opts.pool.length / players));
  const byKind = { noun: [], verb: [], adj: [], odd: [] };
  for (const p of shuffle(opts.pool, rng)) byKind[p.kind].push(p);

  const banks = {};
  for (const id of opts.playerIds) banks[id] = [];
  let serial = 0;

  /* Never hands the same word to one player twice; prefers words somebody else wrote. */
  const takeFrom = (kind, playerId) => {
    const list = byKind[kind];
    const have = new Set(banks[playerId].map(b => b.word));
    let i = list.findIndex(p => p.by !== playerId && !have.has(p.word));
    if (i < 0) i = list.findIndex(p => !have.has(p.word));
    if (i < 0) return null;
    return list.splice(i, 1)[0];
  };

  for (let slot = 0; slot < size; slot++) {
    for (const pid of shuffle(opts.playerIds, rng)) {
      let picked = null;
      const start = slot % DEAL_CYCLE.length;
      for (let k = 0; k < DEAL_CYCLE.length && !picked; k++) {
        picked = takeFrom(DEAL_CYCLE[(start + k) % DEAL_CYCLE.length], pid);
      }
      if (!picked) continue;
      serial++;
      banks[pid].push({ id: 'w' + serial, word: picked.word, kind: picked.kind, uses: 1 });
    }
  }
  return { banks: banks };
}

/* Render answer items into display text: words spaced, punctuation attached, first letter capped. */
function renderText(parts) {
  let out = '';
  parts.forEach(p => {
    if (p.k === 'p') out += p.t;
    else out += (out ? ' ' : '') + p.t;
  });
  return out.charAt(0).toUpperCase() + out.slice(1);
}

module.exports = {
  CONNECTORS, CONNECTOR_SET, PUNCTUATION, PUNCT_SET,
  MAX_COPIES_PER_WORD, tokenise, classify, buildPool, allocate, renderText, shuffle
};
