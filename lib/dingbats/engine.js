'use strict';
/*
 * Dingbats - pure game engine.
 *
 * No sockets, no timers, no DOM. The clock and RNG are injected, so tests are deterministic and
 * the server layer just calls tick() on an interval.
 *
 *   lobby -> play -> gameOver -> (rematch) lobby
 *
 * Seats are the players. A seat MAY have a phone bound to it (pid) but never needs one: the host
 * can add seats on the TV, any connected phone may claim the active Reader seat (pass-the-phone),
 * and the TV can reclaim the Reader controls as a fallback. The TV (and every non-reader phone)
 * never receives a card's answer until the card is resolved; only the Reader phone sees it before.
 *
 * Play mode uses the reader / guesser flow above. Challenge mode has no reader: the host hides the
 * card behind a curtain, taps Show Card to turn it over, and taps +1 beside whoever solves it. The
 * answer is sent to every phone (hidden behind a tap-to-reveal toggle) so the table can check.
 *
 * Every public method returns { ok: true, ... } or { ok: false, error, message }.
 */

const PHASES = ['lobby', 'play', 'gameOver'];
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const MAX_GUESSES = 1;
const MAX_NAME_LEN = 16;
const UNDO_DEPTH = 12;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const EASY_SOURCES = ['justfamilyfun', 'justfamilyfun500'];   // Easy  = JustFamilyFun + JustFamilyFun 500
const HARD_SOURCES = ['eslvault'];                               // Hard  = ESL Vault
const DIFFICULTIES = ['easy', 'hard', 'mixed'];
const MODES = ['play', 'challenge'];
const TARGETS = [5, 10, 15];
const DEFAULT_SETTINGS = { difficulty: 'easy', mode: 'play', target: 5 };

function fail(error, message) { return { ok: false, error: error, message: message || error }; }

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LEN);
}

/* Cards come straight from public/games/dingbats/dingbats-cards.json. A card is an image puzzle
   when it has an `image`, otherwise a text puzzle when it carries a string `text` (the dataset's
   numeric `puzzle` field is a PDF puzzle number, not puzzle text, so it is ignored). The
   difficulty comes from the `source` pack metadata. */
function normaliseCards(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.cards) ? raw.cards : []);
  const out = [];
  list.forEach((c, i) => {
    if (!c || typeof c !== 'object') return;
    const answer = typeof c.answer === 'string' ? c.answer.trim() : '';
    const image = typeof c.image === 'string' ? c.image.trim() : '';
    const text = typeof c.text === 'string' ? c.text.trim() : '';
    if (!answer || (!image && !text)) return;
    const source = typeof c.source === 'string' ? c.source : '';
    /* A card may carry an explicit `difficulty` tag ('easy' | 'hard'); when it is missing (the
       shipped dataset derives it from `source`) or is not a single level, the source pack decides. */
    const tagged = typeof c.difficulty === 'string' ? c.difficulty.trim().toLowerCase() : '';
    const level = tagged === 'easy' || tagged === 'hard' ? tagged
      : EASY_SOURCES.indexOf(source) >= 0 ? 'easy'
        : HARD_SOURCES.indexOf(source) >= 0 ? 'hard' : 'other';
    out.push({
      id: c.id != null ? c.id : i + 1, source: source, level: level,
      kind: image ? 'image' : 'text', image: image || null, text: text || null, answer: answer
    });
  });
  return out;
}

function createGame(opts) {
  opts = opts || {};
  const cards = normaliseCards(opts.cards);
  if (!cards.length) throw new Error('Dingbats: no usable cards');
  const rng = opts.rng || Math.random;
  const now = opts.now || Date.now;
  const byId = new Map(cards.map(c => [c.id, c]));
  const deckSizes = {
    easy: cards.filter(c => c.level === 'easy').length,
    hard: cards.filter(c => c.level === 'hard').length,
    mixed: cards.length
  };

  const g = {
    code: opts.code || 'TEST',
    phase: 'lobby',              // lobby | play | gameOver
    settings: Object.assign({}, DEFAULT_SETTINGS),
    seats: [],                  // { id, name, score, pid (bound phone id or null), connected }
    seq: 0,
    hostConnected: false,
    deck: [],
    deckPos: 0,
    usedIds: new Set(),         // ids already served from the current shuffled pass
    passes: 0,                  // whole-deck passes this game has started (exhaustion counter)
    card: null,                 // the full card (with answer) - never sent whole
    turn: 0,                    // cards dealt this game
    readerIdx: -1,
    guesserIdx: -1,             // -1 once every guesser is out of pips
    pips: {},                   // seatId -> guesses left on this card
    revealed: false,
    outcome: null,              // { kind: 'correct' | 'stump', seatId }
    tvReader: false,            // the TV has reclaimed the reader controls for this card
    shown: false,               // challenge: the puzzle has been turned over on the TV
    suddenDeath: false,         // challenge: 2+ players tied at the target (only they can win)
    cardScored: false,          // challenge: a +1 has landed on the current card
    endReason: null,            // 'target'
    winners: null,
    history: [],                // undo snapshots (JSON strings, newest last)
    createdAt: now(),
    lastActivity: now()
  };

  const touch = () => { g.lastActivity = now(); };
  const findSeat = id => g.seats.find(s => s.id === id) || null;
  const seatByPid = pid => g.seats.find(s => s.pid === pid) || null;
  const reader = () => (g.readerIdx >= 0 ? g.seats[g.readerIdx] : null) || null;
  const guesser = () => (g.guesserIdx >= 0 ? g.seats[g.guesserIdx] : null) || null;

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function deckFor(difficulty) {
    let list = difficulty === 'easy' ? cards.filter(c => c.level === 'easy')
      : difficulty === 'hard' ? cards.filter(c => c.level === 'hard') : cards.slice();
    if (!list.length) list = cards.slice();     // a pack with no cards falls back to everything
    return list;
  }
  /* Every game gets its own Fisher-Yates shuffled pass over the chosen difficulty. `deckPos` walks
     the pass in order and `usedIds` records what has already been served from it, so a card can
     never be dealt twice in one pass - even if the dataset ever carried a duplicate id (a duplicate
     is skipped). A new game or a difficulty change calls buildDeck(); when the whole deck has been
     used, draw() starts a fresh pass (counted in `passes`) and never opens it with the card just
     shown, so exhaustion reshuffles gracefully instead of repeating immediately or throwing. */
  function buildDeck() {
    g.deck = shuffle(deckFor(g.settings.difficulty));
    g.deckPos = 0;
    g.usedIds = new Set();
  }
  function draw() {
    while (g.deckPos < g.deck.length && g.usedIds.has(g.deck[g.deckPos].id)) g.deckPos++;
    if (g.deckPos >= g.deck.length) {
      const lastId = g.card ? g.card.id : null;
      buildDeck();
      g.passes++;
      if (g.deck.length > 1 && g.deck[0].id === lastId) {
        const t = g.deck[0]; g.deck[0] = g.deck[1]; g.deck[1] = t;
      }
    }
    const c = g.deck[g.deckPos++] || null;
    if (c) g.usedIds.add(c.id);
    return c;
  }

  /* ------------------------------------------------------------ lobby */
  function join(pid, name) {
    if (typeof pid !== 'string' || !ID_RE.test(pid)) return fail('bad-id', 'Invalid phone id');
    touch();
    const clean = cleanName(name);
    let seat = seatByPid(pid);
    if (seat) { seat.connected = true; return { ok: true, rejoined: true, role: 'seat', seat: seat }; }
    if (g.phase !== 'lobby') return { ok: true, rejoined: false, role: 'guest', seat: null };
    if (clean) {
      seat = g.seats.find(s => !s.pid && s.name.toLowerCase() === clean.toLowerCase());
      if (seat) {
        seat.pid = pid; seat.connected = true;
        return { ok: true, rejoined: false, role: 'seat', seat: seat, boundByName: true };
      }
    }
    if (g.seats.length >= MAX_PLAYERS) return fail('room-full', 'Room is full (max ' + MAX_PLAYERS + ')');
    if (!clean) return fail('bad-name', 'Enter a display name');
    if (g.seats.some(s => s.name.toLowerCase() === clean.toLowerCase())) return fail('name-taken', 'That name is taken');
    seat = { id: 's' + (++g.seq), name: clean, score: 0, pid: pid, connected: true };
    g.seats.push(seat);
    return { ok: true, rejoined: false, role: 'seat', seat: seat };
  }
  function addSeat(name) {
    if (g.phase !== 'lobby') return fail('wrong-phase', 'Players can only be added in the lobby');
    const clean = cleanName(name);
    if (!clean) return fail('bad-name', 'Enter a name');
    if (g.seats.length >= MAX_PLAYERS) return fail('room-full', 'Room is full (max ' + MAX_PLAYERS + ')');
    if (g.seats.some(s => s.name.toLowerCase() === clean.toLowerCase())) return fail('name-taken', 'That name is taken');
    const seat = { id: 's' + (++g.seq), name: clean, score: 0, pid: null, connected: false };
    g.seats.push(seat);
    touch();
    return { ok: true, seat: seat };
  }
  function remove(seatId) {
    if (g.phase !== 'lobby') return fail('wrong-phase', 'Players can only be removed in the lobby');
    const i = g.seats.findIndex(s => s.id === seatId);
    if (i < 0) return fail('no-player', 'No such player');
    g.seats.splice(i, 1);
    touch();
    return { ok: true };
  }
  /* The adapter reports which phone ids are online; a seat is connected while its bound phone is. */
  function setPresence(onlinePids) {
    let changed = false;
    g.seats.forEach(s => {
      const c = !!(s.pid && onlinePids && onlinePids.has(s.pid));
      if (c !== !!s.connected) { s.connected = c; changed = true; }
    });
    if (changed) touch();
    return changed;
  }
  function setHostConnected(v) { g.hostConnected = !!v; touch(); }

  function configure(patch) {
    if (g.phase !== 'lobby') return fail('wrong-phase', 'Settings can only change in the lobby');
    patch = patch || {};
    const next = Object.assign({}, g.settings);
    if (patch.difficulty !== undefined) {
      if (DIFFICULTIES.indexOf(patch.difficulty) < 0) return fail('bad-setting', 'Unknown difficulty');
      next.difficulty = patch.difficulty;
    }
    if (patch.mode !== undefined) {
      if (MODES.indexOf(patch.mode) < 0) return fail('bad-setting', 'Unknown mode');
      next.mode = patch.mode;
    }
    if (patch.target !== undefined) {
      const t = Number(patch.target);
      if (TARGETS.indexOf(t) < 0) return fail('bad-setting', 'Target must be ' + TARGETS.join(', ') + ' points');
      next.target = t;
    }
    g.settings = next;
    if (patch.difficulty !== undefined) buildDeck();   // a new filter reshuffles before the next deal
    touch();
    return { ok: true, settings: next };
  }

  /* ------------------------------------------------------------ game flow */
  /* Deals the next card. In play mode it is face-up straight away with the pips / guesser armed; in
     challenge mode it starts hidden behind the curtain (no reader, no turn pointer). */
  function dealCard() {
    g.card = draw();
    g.turn++;
    g.revealed = false;
    g.shown = g.settings.mode !== 'challenge';
    g.outcome = null;
    g.cardScored = false;       // a fresh card has no points on it yet
    g.tvReader = false;
    g.pips = {};
    g.guesserIdx = -1;
    if (g.settings.mode !== 'challenge' && g.readerIdx >= 0) {
      g.seats.forEach((s, i) => { if (i !== g.readerIdx) g.pips[s.id] = MAX_GUESSES; });
      g.guesserIdx = g.seats.length > 1 ? (g.readerIdx + 1) % g.seats.length : -1;   // the Reader's left
    }
  }
  function start() {
    if (g.phase !== 'lobby') return fail('wrong-phase', 'Game already started');
    if (g.seats.length < MIN_PLAYERS) return fail('not-enough-players', 'Need at least ' + MIN_PLAYERS + ' players');
    g.seats.forEach(s => { s.score = 0; });
    g.turn = 0; g.history = []; g.outcome = null; g.tvReader = false;
    g.endReason = null; g.winners = null; g.readerIdx = -1;
    g.passes = 0; g.shown = false; g.suddenDeath = false; g.cardScored = false;
    buildDeck();
    g.phase = 'play';
    if (g.settings.mode !== 'challenge') g.readerIdx = 0;    // the first lobby seat reads first
    dealCard();
    touch();
    return { ok: true };
  }
  /* Undo: every scoring / advancing action snapshots the whole card first, so the host can put
     things back (a mis-tap, a wrong point, a skipped card) - even across a Next Card. */
  function snapshot() {
    g.history.push(JSON.stringify({
      scores: g.seats.map(s => s.score), readerIdx: g.readerIdx, guesserIdx: g.guesserIdx, pips: g.pips,
      card: g.card, turn: g.turn, revealed: g.revealed, outcome: g.outcome, tvReader: g.tvReader,
      shown: g.shown, suddenDeath: g.suddenDeath, cardScored: g.cardScored,
      deck: g.deck.map(c => c.id), deckPos: g.deckPos, passes: g.passes, phase: g.phase
    }));
    if (g.history.length > UNDO_DEPTH) g.history.shift();
  }
  function undo() {
    if (g.phase === 'lobby') return fail('wrong-phase', 'Nothing to undo');
    if (!g.history.length) return fail('nothing', 'Nothing to undo');
    const s = JSON.parse(g.history.pop());
    s.scores.forEach((v, i) => { if (g.seats[i]) g.seats[i].score = v; });
    g.readerIdx = s.readerIdx; g.guesserIdx = s.guesserIdx; g.pips = s.pips;
    g.card = s.card; g.turn = s.turn; g.revealed = s.revealed; g.outcome = s.outcome; g.tvReader = s.tvReader;
    g.shown = !!s.shown; g.suddenDeath = !!s.suddenDeath; g.cardScored = !!s.cardScored;
    g.deck = s.deck.map(id => byId.get(id)).filter(Boolean); g.deckPos = s.deckPos;
    g.passes = s.passes || 0;
    g.usedIds = new Set(g.deck.slice(0, g.deckPos).map(c => c.id));
    g.phase = s.phase;
    if (g.phase !== 'gameOver') { g.endReason = null; g.winners = null; }
    touch();
    return { ok: true };
  }

  /* ------------------------------------------------------------ reader actions
     The TV (isHost) can always score / advance as a backup; a phone may act only while it is
     bound to the Reader seat and the TV has not reclaimed it. Every action is refused once the
     card is revealed. */
  function canRead(pid, isHost) {
    if (g.phase !== 'play') return fail('wrong-phase', 'No card is in play');
    if (g.settings.mode === 'challenge') return fail('wrong-mode', 'Challenge mode has no reader');
    if (isHost) return null;      // the TV can always drive the card as a backup
    // (Reclaim Reader still blocks the reader phone while the TV is reading; see reclaim/claim)

    const r = reader();
    if (!r || r.pid !== pid) return fail('not-reader', 'Only the reader phone can do that');
    if (g.tvReader) return fail('tv-reading', 'The TV is reading this card');
    return null;
  }
  /* Clockwise from the current guesser: the next seat that still has a guess, never the Reader. */
  function advanceGuesser() {
    const n = g.seats.length;
    for (let k = 1; k < n; k++) {
      const i = (g.guesserIdx + k) % n;
      if (i !== g.readerIdx && (g.pips[g.seats[i].id] || 0) > 0) { g.guesserIdx = i; return; }
    }
    g.guesserIdx = -1;      // everybody is out of guesses - the Reader can Stump
  }
  function wrong(pid, isHost) {
    const deny = canRead(pid, isHost); if (deny) return deny;
    if (g.revealed) return fail('already', 'This card is already finished');
    const gs = guesser();
    if (!gs) return fail('no-guesser', 'Everyone is out of guesses - Stump or Undo');
    snapshot();
    g.pips[gs.id] -= 1;
    if (g.pips[gs.id] <= 0) advanceGuesser();
    /* The last remaining guesser is out: with 1 guess each the whole table has missed, so the
       Reader takes the stump point automatically instead of waiting for a manual Stump. Two
       players (a single guesser) keep the manual prompt - auto-stumping there would hand the
       Reader a point on every single miss. undo() reverts this cleanly (the snapshot above). */
    if (g.guesserIdx === -1 && g.seats.length > 2) {
      const r = reader();
      if (r) {
        r.score += 1;
        g.revealed = true;
        g.tvReader = false;             // a resolved card hands the reader back to the phone
        g.outcome = { kind: 'stump', seatId: r.id };
        settle();
      }
    }
    touch();
    return { ok: true, pips: g.pips[gs.id], guesserIdx: g.guesserIdx };
  }
  function correct(pid, isHost) {
    const deny = canRead(pid, isHost); if (deny) return deny;
    if (g.revealed) return fail('already', 'This card is already finished');
    const gs = guesser();
    if (!gs) return fail('no-guesser', 'Nobody has a guess left - Stump or Undo');
    snapshot();
    gs.score += 1;
    g.revealed = true;
    g.tvReader = false;                 // a resolved card hands the reader back to the phone
    g.outcome = { kind: 'correct', seatId: gs.id };
    settle();
    touch();
    return { ok: true };
  }
  /* Stump: the Reader gives up on everyone and takes the point (the card is revealed). */
  function stump(pid, isHost) {
    const deny = canRead(pid, isHost); if (deny) return deny;
    if (g.revealed) return fail('already', 'This card is already finished');
    const r = reader();
    if (!r) return fail('no-reader', 'Nobody is reading this card');
    snapshot();
    r.score += 1;
    g.revealed = true;
    g.tvReader = false;                 // a resolved card hands the reader back to the phone
    g.outcome = { kind: 'stump', seatId: r.id };
    settle();
    touch();
    return { ok: true };
  }
  /* A resolved card (play mode) ends the game as soon as someone reaches the target. */
  function settle() {
    if (g.seats.some(s => s.score >= g.settings.target)) endGame('target');
  }
  function endGame(reason) {
    g.phase = 'gameOver';
    g.endReason = reason;
    g.tvReader = false;
    const best = Math.max.apply(null, g.seats.map(s => s.score));
    g.winners = g.seats.filter(s => s.score === best).map(s => s.id);
  }

  /* Next Card clears the answer on every screen. Play mode hands the Reader seat clockwise; in
     challenge mode it is Skip / Pass: it burns the current card, deals the next one hidden and
     leaves the turn pointer (and Sudden Death) exactly where they were. */
  function nextCard(pid, isHost) {
    if (g.phase !== 'play') return fail('wrong-phase', 'No card is in play');
    if (g.settings.mode === 'challenge') {
      if (!isHost) return fail('not-host', 'Only the host can skip a card');
      /* Skip / Pass always burns the card and deals the next one hidden - it never scores and it
         never rotates a turn pointer. A lone leader on the target would already have won the
         moment they scored, so this only ever runs below the target or during Sudden Death (where
         it simply burns the card and the tie carries on). */
      snapshot();
      dealCard();
      touch();
      return { ok: true };
    }
    const deny = canRead(pid, isHost); if (deny) return deny;
    snapshot();
    g.readerIdx = (g.readerIdx + 1) % g.seats.length;
    dealCard();
    touch();
    return { ok: true };
  }

  /* ------------------------------------------------------------ challenge mode
     No reader, no turn pointer: one shared puzzle, the host hides it behind a curtain (Show Card
     turns it over) and taps +1 beside whoever solves it.

     Winning (target = 5 / 10 / 15):
       * Reaching the target as a lone leader wins at once - no match-point hop.
       * If two or more players are tied at/above the target (a race, or an Undo bringing a tie
         back) it is Sudden Death: only the tied players can win, and the next +1 that puts one of
         them outright ahead wins. Skip / Pass only burns a card, so Sudden Death can run across
         several cards (a 3-way tie that drops back to 2 via Undo keeps going). Undo reverses both
         a point and any Sudden Death / win it caused. */
  function show() {
    if (g.phase !== 'play') return fail('wrong-phase', 'No card is in play');
    if (g.settings.mode !== 'challenge') return fail('wrong-mode', 'Not a challenge game');
    if (g.shown) return { ok: true, already: true };
    g.shown = true;
    touch();
    return { ok: true };
  }
  function score(seatId) {
    if (g.phase !== 'play') return fail('wrong-phase', 'No card is in play');
    if (g.settings.mode !== 'challenge') return fail('wrong-mode', 'Not a challenge game');
    const s = findSeat(seatId);
    if (!s) return fail('no-player', 'No such player');
    snapshot();
    s.score += 1;
    g.cardScored = true;
    settleChallenge();
    touch();
    return { ok: true, score: s.score, seatId: s.id };
  }
  /* A lone leader at or above the target wins at once - no match-point hop. If two or more players
     are level on the best score (which is at/above the target) it is Sudden Death: only the tied
     players can win, and the next +1 that puts one of them outright ahead ends the game. */
  function settleChallenge() {
    const best = Math.max.apply(null, g.seats.map(s => s.score));
    if (best < g.settings.target) return;
    const at = g.seats.filter(s => s.score === best);
    if (at.length > 1) { g.suddenDeath = true; return; }   // 2+ tied at/above the target
    endGame('target');                                     // a lone leader reaches the target -> win
  }
  /* Host fallback: the TV takes over the Reader buttons for this card (still never the answer).
     A resolved card is finished, so reclaiming lines up the next card for the TV to read. */
  function reclaim() {
    if (g.phase !== 'play') return fail('wrong-phase', 'No card is in play');
    if (g.settings.mode === 'challenge') return fail('wrong-mode', 'Challenge mode has no reader');
    if (g.revealed) dealCard();
    g.tvReader = !g.tvReader;
    touch();
    return { ok: true, tvReader: g.tvReader };
  }
  /* Pass-the-phone: any connected phone may take the Reader seat while that seat has no phone
     connected (a host-added seat, or a Reader whose phone dropped). The claiming phone leaves
     whichever seat it was bound to. */
  function claim(pid) {
    if (g.phase !== 'play') return fail('wrong-phase', 'No card is in play');
    if (g.settings.mode === 'challenge') return fail('wrong-mode', 'Challenge mode has no reader');
    if (g.revealed) return fail('already', 'This card is already finished');
    if (g.tvReader) return fail('tv-reading', 'The TV is reading this card');
    const r = reader();
    if (!r) return fail('no-reader', 'Nobody is reading this card');
    if (r.pid === pid) return { ok: true, already: true };
    if (r.pid && r.connected) return fail('reader-connected', 'The reader seat already has a connected phone');
    g.seats.forEach(s => { if (s.pid === pid) { s.pid = null; s.connected = false; } });
    r.pid = pid; r.connected = true;
    touch();
    return { ok: true, seat: r };
  }
  /* No clock any more (Timer play was removed). The adapter still ticks every room, so this is a
     safe no-op that keeps the adapter's tick contract. */
  function tick() { return false; }
  /* Back to the lobby keeping every seat (and their phones) for another game. */
  function rematch() {
    if (g.phase !== 'gameOver') return fail('wrong-phase', 'Game is not over');
    g.seats.forEach(s => { s.score = 0; });
    g.phase = 'lobby';
    g.card = null; g.turn = 0; g.readerIdx = -1; g.guesserIdx = -1; g.pips = {};
    g.revealed = false; g.outcome = null; g.tvReader = false;
    g.shown = false; g.suddenDeath = false; g.cardScored = false;
    g.endReason = null; g.winners = null; g.history = [];
    touch();
    return { ok: true };
  }
  /* Abandon the current game and return to the lobby (the host's Reset button). */
  function reset() {
    if (g.phase === 'lobby') return fail('wrong-phase', 'Already in the lobby');
    if (g.phase === 'gameOver') return rematch();
    g.seats.forEach(s => { s.score = 0; });
    g.phase = 'lobby';
    g.card = null; g.turn = 0; g.readerIdx = -1; g.guesserIdx = -1; g.pips = {};
    g.revealed = false; g.outcome = null; g.tvReader = false;
    g.shown = false; g.suddenDeath = false; g.cardScored = false; g.history = [];
    touch();
    return { ok: true };
  }

  /* ------------------------------------------------------------ views */
  function seatView(s, i) {
    const inPlay = g.phase === 'play';
    const challenge = g.settings.mode === 'challenge';   // no reader / pips in challenge mode
    return {
      id: s.id, name: s.name, score: s.score, seat: i,
      connected: !!s.connected, hasPhone: !!s.pid,
      pips: inPlay && !challenge && i !== g.readerIdx ? (g.pips[s.id] || 0) : null,
      isReader: inPlay && !challenge && i === g.readerIdx,
      isGuesser: inPlay && !challenge && i === g.guesserIdx
    };
  }
  /* A card view never carries the answer unless `withAnswer` (a resolved card, or the Reader phone). */
  function cardView(withAnswer) {
    const c = g.card;
    if (!c) return null;
    const v = { id: c.id, kind: c.kind, level: c.level, tone: (g.turn - 1) % 3 };
    if (c.kind === 'image') v.image = c.image; else v.text = c.text;
    if (withAnswer) v.answer = c.answer;
    return v;
  }
  /* Public view (the TV, and every phone that is not the Reader): no answer before the reveal. */
  function publicState() {
    const r = reader(), gs = guesser();
    return {
      code: g.code, phase: g.phase, settings: g.settings, turn: g.turn,
      serverNow: now(), hostConnected: g.hostConnected,
      minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS, maxGuesses: MAX_GUESSES, deckSizes: deckSizes,
      players: g.seats.map(seatView),
      readerId: r ? r.id : null, readerConnected: !!(r && r.connected), readerHasPhone: !!(r && r.pid),
      guesserId: gs ? gs.id : null,
      tvReader: !!g.tvReader, canUndo: g.history.length > 0 && g.phase === 'play',
      card: cardView(g.revealed), revealed: !!g.revealed, outcome: g.outcome,
      shown: !!g.shown, suddenDeath: g.phase === 'play' && !!g.suddenDeath,
      cardScored: g.phase === 'play' && !!g.cardScored,
      winners: g.phase === 'gameOver' ? g.winners : null,
      endReason: g.phase === 'gameOver' ? g.endReason : null
    };
  }
  /* Private view for one phone: the public state plus its own seat / reader data. In play mode only
     the Reader phone is given the answer before the reveal; in challenge mode every phone gets it
     (hidden behind the phone's own tap-to-reveal toggle) because the puzzle is shared. */
  function playerState(pid) {
    const s = publicState();
    const mine = seatByPid(pid);
    const r = reader();
    const isReader = !!(g.phase === 'play' && r && r.pid === pid);
    s.me = {
      pid: pid, seatId: mine ? mine.id : null, name: mine ? mine.name : null,
      score: mine ? mine.score : null, isReader: isReader,
      canClaim: g.phase === 'play' && g.settings.mode !== 'challenge' && !g.revealed && !g.tvReader && !isReader && !(r && r.pid && r.connected)
    };
    if (isReader || (g.phase === 'play' && g.settings.mode === 'challenge')) s.card = cardView(true);
    return s;
  }

  return {
    PHASES: PHASES,
    join: join, addSeat: addSeat, remove: remove, setPresence: setPresence, setHostConnected: setHostConnected,
    configure: configure, start: start,
    wrong: wrong, correct: correct, stump: stump, nextCard: nextCard, claim: claim,
    show: show, score: score,
    reclaim: reclaim, undo: undo, tick: tick, rematch: rematch, reset: reset,
    publicState: publicState, playerState: playerState,
    get code() { return g.code; },
    get phase() { return g.phase; },
    get lastActivity() { return g.lastActivity; },
    _state: g
  };
}

/* ---------------------------------------------------------------- rooms */
function createRegistry(opts) {
  opts = opts || {};
  const rng = opts.rng || Math.random;
  const now = opts.now || Date.now;
  const rooms = new Map();

  function newCode() {
    for (let tries = 0; tries < 200; tries++) {
      let c = '';
      for (let i = 0; i < 4; i++) c += CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)];
      if (!rooms.has(c)) return c;
    }
    throw new Error('No free room codes');
  }
  function createRoom() {
    if (rooms.size >= (opts.maxRooms || 200)) return null;
    const code = newCode();
    const game = createGame({ code: code, cards: opts.cards, rng: rng, now: now });
    rooms.set(code, game);
    return game;
  }
  function normalise(code) { return typeof code === 'string' ? code.trim().toUpperCase() : ''; }
  function get(code) { return rooms.get(normalise(code)) || null; }
  function joinRoom(code, pid, name) {
    const room = get(code);
    if (!room) return fail('no-such-room', 'No game with that code');
    const r = room.join(pid, name);
    if (r.ok) r.room = room;
    return r;
  }
  function remove(code) { return rooms.delete(normalise(code)); }
  /* Drop rooms nobody has touched for maxIdleMs. */
  function sweep(maxIdleMs) {
    let n = 0;
    rooms.forEach((room, code) => {
      if (now() - room.lastActivity > maxIdleMs) { rooms.delete(code); n++; }
    });
    return n;
  }
  /* Tick every room; returns the codes whose state changed. */
  function tickAll() {
    const changed = [];
    rooms.forEach((room, code) => { if (room.tick()) changed.push(code); });
    return changed;
  }
  const codes = () => Array.from(rooms.keys());

  return { createRoom: createRoom, codes: codes, get: get, joinRoom: joinRoom, remove: remove, sweep: sweep,
    tickAll: tickAll, get size() { return rooms.size; } };
}

module.exports = {
  createGame, createRegistry, normaliseCards,
  DEFAULT_SETTINGS, MIN_PLAYERS, MAX_PLAYERS, MAX_GUESSES, DIFFICULTIES, TARGETS
};

