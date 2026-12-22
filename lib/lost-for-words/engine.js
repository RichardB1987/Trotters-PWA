'use strict';
/*
 * Lost for Words - pure game engine.
 *
 * No sockets, no timers, no DOM. The clock and RNG are injected, so tests are deterministic
 * and the server layer just calls tick() on an interval.
 *
 *   lobby -> collecting -> composing -> voting -> reveal -> (collecting ... | gameOver) -> lobby
 *
 * Word allocation happens at the collecting -> composing transition. Every public method returns
 * { ok: true, ... } or { ok: false, error: '<code>', message }.
 */

const words = require('./words');

const PHASES = ['lobby', 'collecting', 'composing', 'voting', 'reveal', 'gameOver'];
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 8;
const MAX_NAME_LEN = 16;
const MIN_RESPONSE_WORDS = 8;
const MAX_RESPONSE_CHARS = 300;
const MAX_ANSWER_ITEMS = 30;
const POINTS_PER_VOTE = 100;
const WINNER_BONUS = 100;
const WORDS_PER_PLAYER = 16;
const REVEAL_SECS = 15;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

const DEFAULT_SETTINGS = { rounds: 3, collectSecs: 90, composeSecs: 90, voteSecs: 30, wordSource: 'players' };
const WORD_SOURCES = ['players', 'preset'];
const PRESET_KINDS = ['noun', 'verb', 'adj', 'odd'];
const SETTING_LIMITS = {
  rounds: [1, 10], collectSecs: [30, 300], composeSecs: [30, 300], voteSecs: [15, 120]
};

function fail(error, message) { return { ok: false, error: error, message: message || error }; }

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
}

function validateContent(content) {
  return !!(content && Array.isArray(content.prompts) && content.prompts.length >= 2 &&
    Array.isArray(content.challenges) && content.challenges.length >= 1);
}

/* The built-in word list for preset mode: { noun: [...], verb: [...], adj: [...], odd: [...] }. */
function presetPoolFrom(content) {
  const src = content && content.presetWords;
  const pool = [];
  if (!src || typeof src !== 'object') return pool;
  const seen = new Set();
  PRESET_KINDS.forEach(kind => {
    (Array.isArray(src[kind]) ? src[kind] : []).forEach(w => {
      if (typeof w !== 'string') return;
      const word = w.trim().toLowerCase();
      if (!word || seen.has(word)) return;
      seen.add(word);
      pool.push({ word: word, by: null, kind: kind });
    });
  });
  return pool;
}

function createGame(opts) {
  opts = opts || {};
  if (!validateContent(opts.content)) throw new Error('Lost for Words: content needs 2+ prompts and 1+ challenge');
  const content = opts.content;
  const rng = opts.rng || Math.random;
  const now = opts.now || Date.now;
  const wordsPerPlayer = opts.wordsPerPlayer || WORDS_PER_PLAYER;
  const presetPool = presetPoolFrom(content);

  const g = {
    code: opts.code || 'TEST',
    phase: 'lobby',
    settings: Object.assign({}, DEFAULT_SETTINGS),
    players: [],
    hostConnected: false,
    round: 0,
    deadline: null,
    createdAt: now(),
    lastActivity: now(),
    usedPrompts: new Set(),
    usedChallenges: new Set(),
    history: [],
    // per-round
    prompts: [],
    challenge: null,
    responses: {},
    banks: {},
    submissions: {},
    ballot: [],
    votes: {},
    results: null
  };

  const touch = () => { g.lastActivity = now(); };
  const find = id => g.players.find(p => p.id === id);
  const connected = () => g.players.filter(p => p.connected);

  /* ------------------------------------------------------------ setup */
  function join(playerId, name) {
    if (typeof playerId !== 'string' || !ID_RE.test(playerId)) return fail('bad-id', 'Invalid player id');
    touch();
    const existing = find(playerId);
    if (existing) {
      existing.connected = true;
      return { ok: true, rejoined: true, player: existing };
    }
    if (g.phase !== 'lobby') return fail('game-in-progress', 'This game has already started');
    if (g.players.length >= MAX_PLAYERS) return fail('room-full', 'Room is full (max ' + MAX_PLAYERS + ')');
    const clean = cleanName(name);
    if (!clean) return fail('bad-name', 'Enter a display name');
    if (clean.length > MAX_NAME_LEN) return fail('bad-name', 'Name is too long (max ' + MAX_NAME_LEN + ')');
    if (g.players.some(p => p.name.toLowerCase() === clean.toLowerCase())) return fail('name-taken', 'That name is taken');
    const p = { id: playerId, name: clean, score: 0, connected: true };
    g.players.push(p);
    return { ok: true, rejoined: false, player: p };
  }

  function remove(playerId) {
    if (g.phase !== 'lobby') return fail('wrong-phase', 'Players can only be removed in the lobby');
    const i = g.players.findIndex(p => p.id === playerId);
    if (i < 0) return fail('no-player', 'No such player');
    g.players.splice(i, 1);
    touch();
    return { ok: true };
  }

  function setConnected(playerId, isConnected) {
    const p = find(playerId);
    if (!p) return fail('no-player', 'No such player');
    p.connected = !!isConnected;
    touch();
    maybeAdvance();
    return { ok: true };
  }

  function setHostConnected(v) { g.hostConnected = !!v; touch(); }

  function configure(patch) {
    if (g.phase !== 'lobby') return fail('wrong-phase', 'Settings can only change in the lobby');
    const next = Object.assign({}, g.settings);
    for (const key of Object.keys(SETTING_LIMITS)) {
      if (!patch || patch[key] === undefined) continue;
      const v = Number(patch && patch[key]);
      const lim = SETTING_LIMITS[key];
      if (!Number.isInteger(v) || v < lim[0] || v > lim[1]) {
        return fail('bad-setting', key + ' must be a whole number from ' + lim[0] + ' to ' + lim[1]);
      }
      next[key] = v;
    }
    if (patch && patch.wordSource !== undefined) {
      if (WORD_SOURCES.indexOf(patch.wordSource) < 0) return fail('bad-setting', 'wordSource must be players or preset');
      if (patch.wordSource === 'preset' && presetPool.length < MAX_PLAYERS * wordsPerPlayer) {
        return fail('no-preset', 'Not enough preset words are installed');
      }
      next.wordSource = patch.wordSource;
    }
    g.settings = next;
    touch();
    return { ok: true, settings: next };
  }

  function start() {
    if (g.phase !== 'lobby') return fail('wrong-phase', 'Game already started');
    if (connected().length < MIN_PLAYERS) return fail('not-enough-players', 'Need at least ' + MIN_PLAYERS + ' players connected');
    g.players.forEach(p => { p.score = 0; });
    g.round = 0;
    g.history = [];
    g.usedPrompts.clear();
    g.usedChallenges.clear();
    beginRound();
    return { ok: true };
  }

  /* ------------------------------------------------------------ phases */
  function pickUnused(list, used, count) {
    let avail = list.map((_, i) => i).filter(i => !used.has(i));
    if (avail.length < count) { used.clear(); avail = list.map((_, i) => i); }
    const picks = words.shuffle(avail, rng).slice(0, count);
    picks.forEach(i => used.add(i));
    return picks.map(i => list[i]);
  }

  function beginRound() {
    g.round += 1;
    g.prompts = pickUnused(content.prompts, g.usedPrompts, 2);
    g.challenge = pickUnused(content.challenges, g.usedChallenges, 1)[0];
    g.responses = {};
    g.banks = {};
    g.submissions = {};
    g.ballot = [];
    g.votes = {};
    g.results = null;
    if (g.settings.wordSource === 'preset') {
      // No writing phase: deal words from the built-in list and go straight to building.
      g.prompts = [];
      g.banks = words.allocate({
        pool: presetPool, playerIds: g.players.map(p => p.id), perPlayer: wordsPerPlayer, rng: rng
      }).banks;
      g.phase = 'composing';
      g.deadline = now() + g.settings.composeSecs * 1000;
      touch();
      return;
    }
    g.phase = 'collecting';
    g.deadline = now() + g.settings.collectSecs * 1000;
    touch();
  }

  function endCollecting() {
    const entries = [];
    g.players.forEach(p => {
      (g.responses[p.id] || []).forEach(text => entries.push({ by: p.id, text: text }));
    });
    const pool = words.buildPool(entries);
    g.banks = words.allocate({
      pool: pool, playerIds: g.players.map(p => p.id), perPlayer: wordsPerPlayer, rng: rng
    }).banks;
    // Nobody wrote enough to build with: skip the round instead of leaving everyone stuck.
    if (g.players.every(p => !g.banks[p.id] || !g.banks[p.id].length)) {
      g.ballot = [];
      finishVoting(true);
      return;
    }
    g.phase = 'composing';
    g.deadline = now() + g.settings.composeSecs * 1000;
    touch();
  }

  function endComposing() {
    const authors = Object.keys(g.submissions);
    if (authors.length < 2) {
      g.ballot = authors.map((id, i) => ({ id: 'a' + (i + 1), authorId: id, text: g.submissions[id].text }));
      finishVoting(true);
      return;
    }
    g.ballot = words.shuffle(authors, rng).map((id, i) => ({
      id: 'a' + (i + 1), authorId: id, text: g.submissions[id].text
    }));
    g.phase = 'voting';
    g.deadline = now() + g.settings.voteSecs * 1000;
    touch();
  }

  function finishVoting(skipped) {
    const tally = {};
    const voters = {};
    g.ballot.forEach(a => { tally[a.id] = 0; voters[a.id] = []; });
    Object.keys(g.votes).forEach(voterId => {
      const aid = g.votes[voterId];
      if (tally[aid] !== undefined) { tally[aid] += 1; voters[aid].push(voterId); }
    });
    const top = Math.max.apply(null, [0].concat(Object.values(tally)));
    const answers = g.ballot.map(a => {
      const author = find(a.authorId);
      const votes = tally[a.id];
      const winner = !skipped && top > 0 && votes === top;   // ties: every tied answer wins
      return {
        id: a.id, text: a.text, authorId: a.authorId, authorName: author ? author.name : '?',
        votes: votes, voterNames: voters[a.id].map(v => (find(v) || {}).name).filter(Boolean),
        points: votes * POINTS_PER_VOTE + (winner ? WINNER_BONUS : 0), winner: winner
      };
    });
    const delta = {};
    answers.forEach(a => {
      const p = find(a.authorId);
      if (p) { p.score += a.points; delta[p.id] = (delta[p.id] || 0) + a.points; }
      if (a.winner) {
        g.history.push({ round: g.round, challenge: g.challenge.text, text: a.text,
          authorId: a.authorId, authorName: a.authorName, votes: a.votes });
      }
    });
    answers.sort((x, y) => y.votes - x.votes);
    g.results = { answers: answers, delta: delta, skipped: !!skipped };
    g.phase = 'reveal';
    g.deadline = now() + REVEAL_SECS * 1000;
    touch();
  }

  function advance() {
    if (g.phase !== 'reveal') return fail('wrong-phase', 'Nothing to advance');
    if (g.round >= g.settings.rounds) {
      g.phase = 'gameOver';
      g.deadline = null;
      touch();
    } else {
      beginRound();
    }
    return { ok: true };
  }

  /* Host "skip": ends the current timed phase now. */
  function skipPhase() {
    if (g.phase === 'collecting') endCollecting();
    else if (g.phase === 'composing') endComposing();
    else if (g.phase === 'voting') finishVoting(false);
    else if (g.phase === 'reveal') advance();
    else return fail('wrong-phase', 'Nothing to skip');
    return { ok: true };
  }

  function rematch() {
    if (g.phase !== 'gameOver') return fail('wrong-phase', 'Game is not over');
    return resetToLobby();
  }

  // Host abandons a game in progress: back to the lobby, same players, scores cleared.
  function restart() {
    if (g.phase === 'lobby') return fail('wrong-phase', 'Already in the lobby');
    return resetToLobby();
  }

  function resetToLobby() {
    g.players.forEach(p => { p.score = 0; });     // everyone stays, even if their phone is briefly offline
    g.phase = 'lobby';
    g.round = 0;
    g.deadline = null;
    g.history = [];
    g.results = null;
    g.ballot = [];
    g.responses = {}; g.banks = {}; g.submissions = {}; g.votes = {};
    touch();
    return { ok: true };
  }

  /* ------------------------------------------------------------ player actions */
  function submitResponses(playerId, answers) {
    if (g.phase !== 'collecting') return fail('wrong-phase', 'Not collecting answers right now');
    if (!find(playerId)) return fail('no-player', 'Unknown player');
    if (g.responses[playerId]) return { ok: true, duplicate: true };
    if (!Array.isArray(answers) || answers.length !== 2) return fail('bad-input', 'Answer both questions');
    const clean = [];
    for (const a of answers) {
      if (typeof a !== 'string') return fail('bad-input', 'Answers must be text');
      const t = a.replace(/\s+/g, ' ').trim();
      if (t.length > MAX_RESPONSE_CHARS) return fail('too-long', 'Keep each answer under ' + MAX_RESPONSE_CHARS + ' characters');
      if (words.tokenise(t).length < MIN_RESPONSE_WORDS) {
        return fail('too-short', 'Write a proper sentence - at least ' + MIN_RESPONSE_WORDS + ' words each. Get creative!');
      }
      clean.push(t);
    }
    g.responses[playerId] = clean;
    touch();
    maybeAdvance();
    return { ok: true };
  }

  /* items: [{ k:'w', id } | { k:'c', t } | { k:'p', t }] */
  function submitAnswer(playerId, items) {
    if (g.phase !== 'composing') return fail('wrong-phase', 'Not composing right now');
    if (!find(playerId)) return fail('no-player', 'Unknown player');
    if (g.submissions[playerId]) return { ok: true, duplicate: true };
    const v = validateItems(playerId, items);
    if (!v.ok) return v;
    g.submissions[playerId] = { items: v.items, text: words.renderText(v.items) };
    touch();
    maybeAdvance();
    return { ok: true, text: g.submissions[playerId].text };
  }

  function validateItems(playerId, items) {
    if (!Array.isArray(items) || !items.length) return fail('empty-answer', 'Build an answer first');
    if (items.length > MAX_ANSWER_ITEMS) return fail('too-many-items', 'Too many items (max ' + MAX_ANSWER_ITEMS + ')');
    const bank = g.banks[playerId] || [];
    const used = {};
    const out = [];
    let allocated = 0;
    for (const it of items) {
      if (!it || typeof it !== 'object') return fail('bad-item', 'Invalid item');
      if (it.k === 'w') {
        const entry = bank.find(b => b.id === it.id);
        if (!entry) return fail('word-not-yours', 'That word is not in your bank');
        used[entry.id] = (used[entry.id] || 0) + 1;
        if (used[entry.id] > entry.uses) return fail('word-overused', '"' + entry.word + '" can only be used ' + entry.uses + ' time(s)');
        out.push({ k: 'w', id: entry.id, t: entry.word });
        allocated++;
      } else if (it.k === 'c') {
        const t = typeof it.t === 'string' ? it.t.toLowerCase() : '';
        if (!words.CONNECTOR_SET.has(t)) return fail('bad-connector', 'Not a connecting word');
        out.push({ k: 'c', t: t });
      } else if (it.k === 'p') {
        if (!words.PUNCT_SET.has(it.t)) return fail('bad-punctuation', 'Unsupported punctuation');
        if (!out.length) return fail('bad-punctuation', 'Punctuation cannot come first');
        out.push({ k: 'p', t: it.t });
      } else {
        return fail('bad-item', 'Invalid item');
      }
    }
    if (!allocated) return fail('no-words', 'Use at least one of your own words');
    return { ok: true, items: out };
  }

  function vote(playerId, answerId) {
    if (g.phase !== 'voting') return fail('wrong-phase', 'Voting is not open');
    if (!find(playerId)) return fail('no-player', 'Unknown player');
    if (g.votes[playerId]) return { ok: true, duplicate: true };
    const a = g.ballot.find(x => x.id === answerId);
    if (!a) return fail('no-answer', 'No such answer');
    if (a.authorId === playerId) return fail('own-answer', 'You cannot vote for your own answer');
    g.votes[playerId] = answerId;
    touch();
    maybeAdvance();
    return { ok: true };
  }

  /* ------------------------------------------------------------ timers */
  function maybeAdvance() {
    const live = connected();
    if (!live.length) return;
    if (g.phase === 'collecting' && live.every(p => g.responses[p.id])) endCollecting();
    else if (g.phase === 'composing' && live.every(p => g.submissions[p.id])) endComposing();
    else if (g.phase === 'voting' && live.every(p => g.votes[p.id] || !canVote(p.id))) finishVoting(false);
  }

  /* A player with no possible target (only their own answer on the ballot) cannot vote. */
  function canVote(playerId) { return g.ballot.some(a => a.authorId !== playerId); }

  /* Call regularly. Returns true if the phase changed. */
  function tick() {
    if (g.deadline === null || now() < g.deadline) return false;
    const before = g.phase + ':' + g.round;
    if (g.phase === 'collecting') endCollecting();
    else if (g.phase === 'composing') endComposing();
    else if (g.phase === 'voting') finishVoting(false);
    else if (g.phase === 'reveal') advance();
    return before !== g.phase + ':' + g.round;
  }

  /* ------------------------------------------------------------ views */
  function leaderboard() {
    const sorted = g.players.slice().sort((a, b) => b.score - a.score);
    let rank = 0, prev = null;
    return sorted.map((p, i) => {
      if (p.score !== prev) { rank = i + 1; prev = p.score; }
      return { id: p.id, name: p.name, score: p.score, rank: rank,
        delta: (g.results && g.results.delta[p.id]) || 0 };
    });
  }

  function memorable() {
    return g.history.slice().sort((a, b) => b.votes - a.votes || a.round - b.round).slice(0, 6);
  }

  /* Public view (host screen). Never exposes authors before the reveal. */
  function publicState() {
    const s = {
      code: g.code, phase: g.phase, settings: g.settings, round: g.round, totalRounds: g.settings.rounds,
      deadline: g.deadline, serverNow: now(), hostConnected: g.hostConnected,
      minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS, minResponseWords: MIN_RESPONSE_WORDS,
      presetAvailable: presetPool.length >= MAX_PLAYERS * wordsPerPlayer,
      players: g.players.map(p => ({
        id: p.id, name: p.name, score: p.score, connected: p.connected,
        done: g.phase === 'collecting' ? !!g.responses[p.id]
          : g.phase === 'composing' ? !!g.submissions[p.id]
          : g.phase === 'voting' ? !!g.votes[p.id] : false
      })),
      tips: content.tips || []
    };
    if (g.phase === 'collecting') s.prompts = g.prompts;
    if (g.phase === 'composing' || g.phase === 'voting' || g.phase === 'reveal') s.challenge = g.challenge;
    if (g.phase === 'voting') s.answers = g.ballot.map(a => ({ id: a.id, text: a.text }));
    if (g.phase === 'reveal') { s.results = g.results; s.leaderboard = leaderboard(); }
    if (g.phase === 'gameOver') {
      const lb = leaderboard();
      s.leaderboard = lb;
      s.winners = lb.filter(p => p.rank === 1);
      s.memorable = memorable();
    }
    return s;
  }

  /* Private view for one phone: public state + that player's own data. */
  function playerState(playerId) {
    const s = publicState();
    const me = find(playerId);
    if (!me) return null;
    s.me = { id: me.id, name: me.name, score: me.score };
    if (g.phase === 'collecting') s.me.submittedResponses = !!g.responses[me.id];
    if (g.phase === 'composing') {
      s.me.bank = (g.banks[me.id] || []).map(b => ({ id: b.id, word: b.word, kind: b.kind, uses: b.uses }));
      s.me.connectors = words.CONNECTORS;
      s.me.punctuation = words.PUNCTUATION;
      s.me.submitted = !!g.submissions[me.id];
      if (g.submissions[me.id]) s.me.submittedText = g.submissions[me.id].text;
    }
    if (g.phase === 'voting') {
      s.me.votedFor = g.votes[me.id] || null;
      s.me.ownAnswerId = (g.ballot.find(a => a.authorId === me.id) || {}).id || null;
    }
    return s;
  }

  return {
    PHASES: PHASES,
    join: join, remove: remove, setConnected: setConnected, setHostConnected: setHostConnected,
    configure: configure, start: start, skipPhase: skipPhase, advance: advance, rematch: rematch, restart: restart,
    submitResponses: submitResponses, submitAnswer: submitAnswer, vote: vote,
    tick: tick, publicState: publicState, playerState: playerState,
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
    const game = createGame({ code: code, content: opts.content, rng: rng, now: now, wordsPerPlayer: opts.wordsPerPlayer });
    rooms.set(code, game);
    return game;
  }

  function normalise(code) { return typeof code === 'string' ? code.trim().toUpperCase() : ''; }
  function get(code) { return rooms.get(normalise(code)) || null; }

  function joinRoom(code, playerId, name) {
    const room = get(code);
    if (!room) return fail('no-such-room', 'No game with that code');
    const r = room.join(playerId, name);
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

  /* Tick every room; returns the codes whose phase changed. */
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
  createGame, createRegistry, DEFAULT_SETTINGS, SETTING_LIMITS, MIN_PLAYERS, MAX_PLAYERS,
  POINTS_PER_VOTE, WINNER_BONUS, MIN_RESPONSE_WORDS, REVEAL_SECS
};
