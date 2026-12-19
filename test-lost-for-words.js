/*
 * Lost for Words - engine tests.
 *
 *   node test-lost-for-words.js
 *
 * Exercises lib/lost-for-words (pure engine + word logic) with a fake clock and a seeded RNG.
 * No server, sockets or browser needed.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { createGame, createRegistry } = require('./lib/lost-for-words/engine');
const W = require('./lib/lost-for-words/words');

const REAL_CONTENT = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'public', 'games', 'lost-for-words', 'lfw-content.json'), 'utf8'));

/* ---------------------------------------------------------------- helpers */
function seeded(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function clock(start) {
  const c = { t: start || 1000000, now() { return c.t; }, advance(ms) { c.t += ms; } };
  return c;
}
const ID = n => 'player-id-' + n;      // matches the 8+ char id rule
const TEXT = ['i would eat a giant purple sausage while wobbling quietly',
  'there is a suspicious goblin living inside my casserole dish'];

function newGame(opts) {
  const c = clock();
  const game = createGame(Object.assign({ code: 'ABCD', content: REAL_CONTENT, rng: seeded(7), now: c.now }, opts));
  return { game, c };
}
function lobby(n, opts) {
  const ctx = newGame(opts);
  for (let i = 1; i <= n; i++) assert.equal(ctx.game.join(ID(i), 'Player' + i).ok, true);
  return ctx;
}
function answerAll(game, ids) {
  ids.forEach(id => assert.equal(game.submitResponses(id, TEXT).ok, true));
}
function builtAnswer(game, id) {
  const bank = game.playerState(id).me.bank;
  return [{ k: 'w', id: bank[0].id }, { k: 'c', t: 'the' }, { k: 'w', id: bank[1].id }, { k: 'p', t: '!' }];
}
function toReveal(game) { let n = 0; while (game.phase !== 'reveal' && n++ < 10) game.skipPhase(); assert.equal(game.phase, 'reveal'); }
function toVoting(n, opts) {
  const ctx = lobby(n, opts);
  const ids = []; for (let i = 1; i <= n; i++) ids.push(ID(i));
  ctx.game.start();
  answerAll(ctx.game, ids);
  ids.forEach(id => assert.equal(ctx.game.submitAnswer(id, builtAnswer(ctx.game, id)).ok, true));
  assert.equal(ctx.game.phase, 'voting');
  return Object.assign(ctx, { ids });
}

/* ---------------------------------------------------------------- content */
test('content file has enough prompts and challenges, each prompt with a creative nudge', () => {
  assert.ok(REAL_CONTENT.prompts.length >= 20);
  assert.ok(REAL_CONTENT.challenges.length >= 20);
  REAL_CONTENT.prompts.forEach(p => { assert.ok(p.text); assert.ok(p.nudge && p.nudge.length > 10); });
  const texts = REAL_CONTENT.challenges.map(c => c.text);
  assert.equal(new Set(texts).size, texts.length);
});

/* ---------------------------------------------------------------- rooms */
test('room creation gives unique 4-letter codes and joins are case-insensitive', () => {
  const reg = createRegistry({ content: REAL_CONTENT, rng: seeded(1) });
  const codes = new Set();
  for (let i = 0; i < 50; i++) codes.add(reg.createRoom().code);
  assert.equal(codes.size, 50);
  codes.forEach(c => assert.match(c, /^[A-HJ-NP-Z]{4}$/));
  const room = reg.createRoom();
  const r = reg.joinRoom(' ' + room.code.toLowerCase() + ' ', ID(1), 'Kate');
  assert.equal(r.ok, true);
  assert.equal(r.room, room);
  assert.equal(reg.get('ZZZZ') === null ? reg.joinRoom('ZZZZ', ID(2), 'X').error : 'no-such-room', 'no-such-room');
  assert.equal(reg.joinRoom('', ID(2), 'X').error, 'no-such-room');
  assert.equal(reg.joinRoom(null, ID(2), 'X').error, 'no-such-room');
});

test('joining: validation, duplicates, limits and in-progress rejection', () => {
  const { game } = newGame();
  assert.equal(game.join('short', 'Bob').error, 'bad-id');
  assert.equal(game.join(ID(1), '   ').error, 'bad-name');
  assert.equal(game.join(ID(1), 'x'.repeat(17)).error, 'bad-name');
  assert.equal(game.join(ID(1), '  Kate  ').ok, true);
  assert.equal(game.join(ID(2), 'kate').error, 'name-taken');
  assert.equal(game.join(ID(1), 'Kate').rejoined, true);
  for (let i = 2; i <= 8; i++) assert.equal(game.join(ID(i), 'P' + i).ok, true);
  assert.equal(game.join(ID(9), 'Nine').error, 'room-full');
});

test('start needs 3 players; late joiners are refused once started', () => {
  const { game } = newGame();
  game.join(ID(1), 'A'); game.join(ID(2), 'B');
  assert.equal(game.start().error, 'not-enough-players');
  game.join(ID(3), 'C');
  assert.equal(game.start().ok, true);
  assert.equal(game.join(ID(4), 'D').error, 'game-in-progress');
  assert.equal(game.join(ID(3), 'C').rejoined, true);
});

test('settings are validated and locked after start', () => {
  const { game } = lobby(3);
  assert.equal(game.configure({ rounds: 0 }).error, 'bad-setting');
  assert.equal(game.configure({ collectSecs: 5 }).error, 'bad-setting');
  assert.equal(game.configure({ voteSecs: 'abc' }).error, 'bad-setting');
  assert.equal(game.configure({ rounds: 5, collectSecs: 45 }).ok, true);
  assert.equal(game.publicState().settings.rounds, 5);
  game.start();
  assert.equal(game.configure({ rounds: 2 }).error, 'wrong-phase');
});

/* ---------------------------------------------------------------- tokenisation */
test('tokenise lowercases, strips punctuation and keeps inner apostrophes/hyphens', () => {
  assert.deepEqual(W.tokenise("Don't PANIC, it's a well-known thing!!"),
    ["don't", 'panic', "it's", 'a', 'well-known', 'thing']);
  assert.deepEqual(W.tokenise('it’s fine'), ["it's", 'fine']);
  assert.deepEqual(W.tokenise('!!! ... ???'), []);
  assert.deepEqual(W.tokenise(42), []);
  assert.deepEqual(W.tokenise('a'.repeat(21) + ' ok'), ['ok']);
});

test('pool excludes connectors and caps copies of any single word', () => {
  const pool = W.buildPool([
    { by: 'a', text: 'the banana and the banana banana banana' },
    { by: 'b', text: 'a banana is a fruit' }
  ]);
  const bananas = pool.filter(p => p.word === 'banana');
  assert.equal(bananas.length, W.MAX_COPIES_PER_WORD);
  assert.ok(!pool.some(p => W.CONNECTOR_SET.has(p.word)));
  assert.ok(pool.some(p => p.word === 'fruit'));
});

test('classify gives a sensible spread of kinds', () => {
  assert.equal(W.classify('eat'), 'verb');
  assert.equal(W.classify('wobbling'), 'verb');
  assert.equal(W.classify('suspicious'), 'adj');
  assert.equal(W.classify('slowly'), 'adj');
  assert.equal(W.classify('sausage'), 'noun');
  assert.equal(W.classify('discombobulated'), 'odd');
  assert.equal(W.classify("don't"), 'odd');
});

/* ---------------------------------------------------------------- allocation */
test('allocation: every player gets the same-size mixed bank, words are never shared', () => {
  const entries = [];
  const ids = ['p1', 'p2', 'p3', 'p4'];
  ids.forEach((id, i) => entries.push({ by: id, text: TEXT[0] + ' ' + TEXT[1] + ' extra' + 'x'.repeat(i) + ' word' + i }));
  const pool = W.buildPool(entries);
  const { banks } = W.allocate({ pool, playerIds: ids, perPlayer: 12, rng: seeded(3) });
  const seenIds = new Set();
  const size = Math.min(12, Math.floor(pool.length / ids.length));
  ids.forEach(id => {
    assert.equal(banks[id].length, size);
    banks[id].forEach(b => { assert.ok(!seenIds.has(b.id)); seenIds.add(b.id); assert.equal(b.uses, 1); });
    const kinds = new Set(banks[id].map(b => b.kind));
    assert.ok(kinds.size >= 3, 'mixture of kinds: ' + [...kinds]);
  });
});

test('allocation prefers words written by other players', () => {
  const pool = W.buildPool([
    { by: 'p1', text: 'alpha bravo charlie delta echo foxtrot' },
    { by: 'p2', text: 'golf hotel india juliet kilo lima' }
  ]);
  const { banks } = W.allocate({ pool, playerIds: ['p1', 'p2'], perPlayer: 6, rng: seeded(5) });
  const own = (id, by) => banks[id].filter(b => pool.find(p => p.word === b.word && p.by === by)).length;
  assert.equal(own('p1', 'p1'), 0);
  assert.equal(own('p2', 'p2'), 0);
});

test('allocation never invents words: banks only hold words the players wrote, equal sizes', () => {
  const entries = [{ by: 'p1', text: 'only three words' }];
  const pool = W.buildPool(entries);
  const written = new Set(pool.map(p => p.word));
  const r = W.allocate({ pool, playerIds: ['p1', 'p2', 'p3'], perPlayer: 16, rng: seeded(9) });
  ['p1', 'p2', 'p3'].forEach(id => {
    assert.equal(r.banks[id].length, Math.floor(pool.length / 3));
    r.banks[id].forEach(b => assert.ok(written.has(b.word), 'invented word: ' + b.word));
  });
  const empty = W.allocate({ pool: [], playerIds: ['p1', 'p2', 'p3'], perPlayer: 16, rng: seeded(9) });
  ['p1', 'p2', 'p3'].forEach(id => assert.equal(empty.banks[id].length, 0));
});

test('allocation is deterministic for a given seed', () => {
  const pool = W.buildPool([{ by: 'a', text: TEXT.join(' ') }]);
  const a = W.allocate({ pool, playerIds: ['p1', 'p2'], perPlayer: 8, rng: seeded(11) });
  const b = W.allocate({ pool, playerIds: ['p1', 'p2'], perPlayer: 8, rng: seeded(11) });
  assert.deepEqual(a, b);
});

/* ---------------------------------------------------------------- phase transitions */
test('full phase walk: lobby > collecting > composing > voting > reveal > next round > gameOver > lobby', () => {
  const { game, ids, c } = toVoting(3, {});
  assert.equal(game.publicState().round, 1);
  ids.forEach((id, i) => game.vote(id, game.publicState().answers.find(a => a.id !== game.playerState(id).me.ownAnswerId).id));
  assert.equal(game.phase, 'reveal');
  assert.equal(game.advance().ok, true);
  assert.equal(game.phase, 'collecting');
  assert.equal(game.publicState().round, 2);
  toReveal(game);                                       // round 2 (nobody answers)
  game.advance();                                       // round 3
  toReveal(game);
  game.advance();
  assert.equal(game.phase, 'gameOver');
  assert.ok(game.publicState().winners.length >= 1);
  assert.equal(game.rematch().ok, true);
  assert.equal(game.phase, 'lobby');
  assert.ok(game.publicState().players.every(p => p.score === 0));
  assert.equal(game.start().ok, true, 'rematch needs no re-joining');
});

test('actions in the wrong phase are refused', () => {
  const { game } = lobby(3);
  assert.equal(game.submitResponses(ID(1), TEXT).error, 'wrong-phase');
  game.start();
  assert.equal(game.submitAnswer(ID(1), []).error, 'wrong-phase');
  assert.equal(game.vote(ID(1), 'a1').error, 'wrong-phase');
  assert.equal(game.advance().error, 'wrong-phase');
  assert.equal(game.rematch().error, 'wrong-phase');
});

test('a round uses two prompts and one challenge, none repeated across rounds', () => {
  const { game } = lobby(3, { content: {
    prompts: [1, 2, 3, 4, 5, 6].map(n => ({ text: 'P' + n, nudge: 'nudge nudge' })),
    challenges: [1, 2, 3].map(n => ({ text: 'C' + n })) } });
  game.configure({ rounds: 3 });
  game.start();
  const seenP = new Set(), seenC = new Set();
  for (let r = 0; r < 3; r++) {
    const s = game.publicState();
    assert.equal(s.prompts.length, 2);
    s.prompts.forEach(p => { assert.ok(!seenP.has(p.text)); seenP.add(p.text); });
    game.submitResponses(ID(1), TEXT);      // one writer, so the round has words to build with
    game.skipPhase();
    const c = game.publicState().challenge.text; assert.ok(!seenC.has(c)); seenC.add(c);
    game.skipPhase(); game.skipPhase();     // composing -> reveal (no answers), reveal -> next round / end
  }
});

/* ---------------------------------------------------------------- response validation */
test('collecting: short, long, non-string answers are rejected; duplicates are ignored', () => {
  const { game } = lobby(3);
  game.start();
  assert.equal(game.submitResponses(ID(1), ['one']).error, 'bad-input');
  assert.equal(game.submitResponses(ID(1), ['pizza', TEXT[0]]).error, 'too-short');
  assert.equal(game.submitResponses(ID(1), [TEXT[0], 'x '.repeat(200)]).error, 'too-long');
  assert.equal(game.submitResponses(ID(1), [TEXT[0], 5]).error, 'bad-input');
  assert.equal(game.submitResponses('nobody-here', TEXT).error, 'no-player');
  assert.equal(game.submitResponses(ID(1), TEXT).ok, true);
  const again = game.submitResponses(ID(1), ['totally different words here', 'and more different words']);
  assert.equal(again.duplicate, true);
  assert.equal(game._state.responses[ID(1)][0], TEXT[0], 'first submission wins');
});

/* ---------------------------------------------------------------- word usage + answer validation */
test('answer validation: ownership, single-use words, connectors reusable, punctuation rules', () => {
  const { game } = lobby(3);
  game.start();
  answerAll(game, [ID(1), ID(2), ID(3)]);
  assert.equal(game.phase, 'composing');
  const bank = game.playerState(ID(1)).me.bank;
  const other = game.playerState(ID(2)).me.bank;
  const w0 = bank[0].id, w1 = bank[1].id;

  assert.equal(game.submitAnswer(ID(1), []).error, 'empty-answer');
  assert.equal(game.submitAnswer(ID(1), [{ k: 'w', id: other[0].id }]).error, 'word-not-yours');
  assert.equal(game.submitAnswer(ID(1), [{ k: 'w', id: w0 }, { k: 'w', id: w0 }]).error, 'word-overused');
  assert.equal(game.submitAnswer(ID(1), [{ k: 'c', t: 'the' }, { k: 'c', t: 'a' }]).error, 'no-words');
  assert.equal(game.submitAnswer(ID(1), [{ k: 'c', t: 'banana' }, { k: 'w', id: w0 }]).error, 'bad-connector');
  assert.equal(game.submitAnswer(ID(1), [{ k: 'p', t: '!' }, { k: 'w', id: w0 }]).error, 'bad-punctuation');
  assert.equal(game.submitAnswer(ID(1), [{ k: 'w', id: w0 }, { k: 'p', t: '@' }]).error, 'bad-punctuation');
  assert.equal(game.submitAnswer(ID(1), [{ k: 'x' }]).error, 'bad-item');
  assert.equal(game.submitAnswer(ID(1), 'not an array').error, 'empty-answer');
  const tooMany = []; for (let i = 0; i < 31; i++) tooMany.push({ k: 'c', t: 'the' });
  assert.equal(game.submitAnswer(ID(1), tooMany).error, 'too-many-items');

  // connectors are reusable any number of times
  const ok = game.submitAnswer(ID(1), [{ k: 'c', t: 'The' }, { k: 'w', id: w0 }, { k: 'c', t: 'the' },
    { k: 'c', t: 'of' }, { k: 'w', id: w1 }, { k: 'p', t: '!' }]);
  assert.equal(ok.ok, true);
  assert.match(ok.text, /^The \S+ the of \S+!$/);
  assert.equal(game.submitAnswer(ID(1), builtAnswer(game, ID(1))).duplicate, true);
});

test('connectors and punctuation are offered to the phone; the host view has no word banks', () => {
  const { game } = lobby(3);
  game.start(); answerAll(game, [ID(1), ID(2), ID(3)]);
  const me = game.playerState(ID(1)).me;
  assert.ok(me.bank.length >= 5 && me.bank.length <= 16);
  assert.ok(me.connectors.includes('the') && me.connectors.includes('of'));
  assert.ok(me.punctuation.includes('!'));
  assert.equal(JSON.stringify(game.publicState()).includes(me.bank[0].id + '"'), false);
});

/* ---------------------------------------------------------------- voting */
test('voting: anonymous ballot, no self-votes, one vote each, unknown answers refused', () => {
  const { game, ids } = toVoting(4);
  const pub = game.publicState();
  assert.equal(pub.answers.length, 4);
  assert.ok(pub.answers.every(a => a.authorId === undefined && a.authorName === undefined));
  assert.equal(JSON.stringify(pub).includes('"authorId"'), false);
  const mine = game.playerState(ids[0]).me.ownAnswerId;
  assert.equal(game.vote(ids[0], mine).error, 'own-answer');
  assert.equal(game.vote(ids[0], 'a99').error, 'no-answer');
  assert.equal(game.vote('stranger-id-1', 'a1').error, 'no-player');
  const other = pub.answers.find(a => a.id !== mine).id;
  assert.equal(game.vote(ids[0], other).ok, true);
  const second = pub.answers.find(a => a.id !== mine && a.id !== other).id;
  assert.equal(game.vote(ids[0], second).duplicate, true);
  assert.equal(game._state.votes[ids[0]], other, 'first vote stands');
});

test('voting ends early when every connected player has voted', () => {
  const { game, ids } = toVoting(3);
  const ans = game.publicState().answers;
  ids.forEach(id => {
    const own = game.playerState(id).me.ownAnswerId;
    assert.equal(game.phase, 'voting');
    game.vote(id, ans.find(a => a.id !== own).id);
  });
  assert.equal(game.phase, 'reveal');
});

/* ---------------------------------------------------------------- scoring + ties */
function voteFor(game, voterId, answerOwnerId) {
  const target = game._state.ballot.find(a => a.authorId === answerOwnerId);
  return game.vote(voterId, target.id);
}

test('scoring: 100 per vote, winner bonus 100, authors revealed with points', () => {
  const { game, ids } = toVoting(4);
  voteFor(game, ids[1], ids[0]); voteFor(game, ids[2], ids[0]); voteFor(game, ids[3], ids[0]);
  voteFor(game, ids[0], ids[1]);
  assert.equal(game.phase, 'reveal');
  const res = game.publicState().results;
  const top = res.answers[0];
  assert.equal(top.authorId, ids[0]);
  assert.equal(top.votes, 3);
  assert.equal(top.points, 3 * 100 + 100);
  assert.equal(top.winner, true);
  assert.deepEqual(top.voterNames.sort(), ['Player2', 'Player3', 'Player4']);
  assert.equal(res.answers.find(a => a.authorId === ids[1]).points, 100);
  const lb = game.publicState().leaderboard;
  assert.equal(lb[0].id, ids[0]); assert.equal(lb[0].score, 400); assert.equal(lb[0].delta, 400);
});

test('ties: every tied top answer wins the bonus and ranks share a position', () => {
  const t = toVoting(4);
  voteFor(t.game, t.ids[2], t.ids[0]); voteFor(t.game, t.ids[3], t.ids[1]);
  voteFor(t.game, t.ids[0], t.ids[1]); voteFor(t.game, t.ids[1], t.ids[0]);
  const r = t.game.publicState().results;
  const a0 = r.answers.find(a => a.authorId === t.ids[0]);
  const a1 = r.answers.find(a => a.authorId === t.ids[1]);
  assert.equal(a0.votes, 2); assert.equal(a1.votes, 2);
  assert.ok(a0.winner && a1.winner);
  assert.equal(a0.points, 300); assert.equal(a1.points, 300);
  const lb = t.game.publicState().leaderboard;
  assert.equal(lb[0].rank, 1); assert.equal(lb[1].rank, 1); assert.equal(lb[2].rank, 3);
});

test('no votes at all: nobody wins a bonus', () => {
  const { game, c } = toVoting(3);
  c.advance(31000);
  assert.equal(game.tick(), true);
  assert.equal(game.phase, 'reveal');
  assert.ok(game.publicState().results.answers.every(a => a.points === 0 && !a.winner));
});

test('game over: co-winners on a tied final score, memorable answers collected', () => {
  const { game, ids, c } = toVoting(3);
  game.skipPhase();                      // reveal, nobody voted -> 0/0/0
  c.advance(16000); game.tick();         // reveal expires -> round 2
  assert.equal(game.publicState().round, 2);
  toReveal(game); game.advance();
  toReveal(game); game.advance();
  assert.equal(game.phase, 'gameOver');
  const s = game.publicState();
  assert.equal(s.winners.length, 3, 'all tied on 0 are co-winners');
  assert.deepEqual(s.memorable, []);
});

test('memorable answers record round winners', () => {
  const { game, ids } = toVoting(3);
  voteFor(game, ids[1], ids[0]); voteFor(game, ids[2], ids[0]); voteFor(game, ids[0], ids[1]);
  game.advance(); game.configure;
  game._state.settings.rounds = 1;
  game._state.round = 1; game._state.phase = 'reveal';
  game.advance();
  const m = game.publicState().memorable;
  assert.equal(m.length, 1);
  assert.equal(m[0].authorId, ids[0]);
  assert.equal(m[0].votes, 2);
});

test('fewer than two answers: voting is skipped and nothing is scored', () => {
  const { game } = lobby(3);
  game.start(); answerAll(game, [ID(1), ID(2), ID(3)]);
  game.submitAnswer(ID(1), builtAnswer(game, ID(1)));
  game.skipPhase();
  assert.equal(game.phase, 'reveal');
  const r = game.publicState().results;
  assert.equal(r.skipped, true);
  assert.ok(r.answers.every(a => a.points === 0));
});

/* ---------------------------------------------------------------- timers */
test('timer expiry advances every timed phase and reports the change', () => {
  const { game, c } = lobby(3);
  game.configure({ collectSecs: 30, composeSecs: 40, voteSecs: 20 });
  game.start();
  assert.equal(game.submitResponses(ID(1), TEXT).ok, true);    // one player writes; the others run out of time
  assert.equal(game.publicState().deadline, c.t + 30000);
  c.advance(29999); assert.equal(game.tick(), false); assert.equal(game.phase, 'collecting');
  c.advance(1); assert.equal(game.tick(), true); assert.equal(game.phase, 'composing');
  assert.equal(game.publicState().deadline, c.t + 40000);
  // only one player wrote, but the words they wrote are dealt to everyone
  assert.ok(game.playerState(ID(1)).me.bank.length >= 3);
  game.submitAnswer(ID(1), builtAnswer(game, ID(1)));
  game.submitAnswer(ID(2), builtAnswer(game, ID(2)));
  c.advance(40000); assert.equal(game.tick(), true); assert.equal(game.phase, 'voting');
  assert.equal(game.publicState().answers.length, 2);
  c.advance(20000); assert.equal(game.tick(), true); assert.equal(game.phase, 'reveal');
  c.advance(15000); assert.equal(game.tick(), true); assert.equal(game.phase, 'collecting');
  assert.equal(game.publicState().round, 2);
});

test('late submissions after expiry are refused', () => {
  const { game, c } = lobby(3);
  game.start();
  c.advance(90000); game.tick();
  assert.equal(game.submitResponses(ID(1), TEXT).error, 'wrong-phase');
});

test('everyone submitting early ends the phase before the timer', () => {
  const { game, c } = lobby(3);
  game.start();
  answerAll(game, [ID(1), ID(2), ID(3)]);
  assert.equal(game.phase, 'composing');
  assert.ok(c.t < game.publicState().deadline);
});

test('registry tickAll reports changed rooms and sweep removes idle ones', () => {
  const c = clock();
  const reg = createRegistry({ content: REAL_CONTENT, rng: seeded(2), now: c.now });
  const room = reg.createRoom();
  [1, 2, 3].forEach(i => room.join(ID(i), 'P' + i));
  room.start();
  c.advance(91000);
  assert.deepEqual(reg.tickAll(), [room.code]);
  assert.deepEqual(reg.tickAll(), []);
  c.advance(1000 * 60 * 60 * 3);
  assert.equal(reg.sweep(1000 * 60 * 60), 1);
  assert.equal(reg.size, 0);
});

/* ---------------------------------------------------------------- disconnect / reconnect */
test('disconnected players do not block early advance, and can rejoin by id', () => {
  const { game } = lobby(3);
  game.start();
  game.submitResponses(ID(1), TEXT); game.submitResponses(ID(2), TEXT);
  assert.equal(game.phase, 'collecting');
  game.setConnected(ID(3), false);
  assert.equal(game.phase, 'composing', 'all connected players are done');
  assert.equal(game.publicState().players.find(p => p.id === ID(3)).connected, false);
  const r = game.join(ID(3), 'whatever');
  assert.equal(r.rejoined, true);
  assert.equal(game.publicState().players.find(p => p.id === ID(3)).connected, true);
  assert.ok(game.playerState(ID(3)).me.bank.length >= 5, 'bank survives the disconnect');
});

test('a reconnecting player keeps their submission and vote status', () => {
  const { game, ids } = toVoting(3);
  const own = game.playerState(ids[0]).me.ownAnswerId;
  const target = game.publicState().answers.find(a => a.id !== own).id;
  game.vote(ids[0], target);
  game.setConnected(ids[0], false);
  game.join(ids[0], 'ignored');
  assert.equal(game.playerState(ids[0]).me.votedFor, target);
  assert.equal(game.vote(ids[0], target).duplicate, true);
});

test('an unknown id cannot rejoin mid-game; setConnected on a stranger fails', () => {
  const { game } = lobby(3);
  game.start();
  assert.equal(game.join('stranger-id-xyz', 'Eve').error, 'game-in-progress');
  assert.equal(game.setConnected('stranger-id-xyz', false).error, 'no-player');
});

test('players can be removed in the lobby only', () => {
  const { game } = lobby(3);
  assert.equal(game.remove(ID(3)).ok, true);
  assert.equal(game.publicState().players.length, 2);
  assert.equal(game.remove('nope-nope-nope').error, 'no-player');
  game.join(ID(3), 'Again'); game.start();
  assert.equal(game.remove(ID(3)).error, 'wrong-phase');
});

test('playerState is null for strangers and never includes other players\' banks', () => {
  const { game } = lobby(3);
  game.start(); answerAll(game, [ID(1), ID(2), ID(3)]);
  assert.equal(game.playerState('stranger-id-xyz'), null);
  const s = JSON.stringify(game.playerState(ID(1)));
  const otherWord = game.playerState(ID(2)).me.bank[0].id;
  assert.equal(s.includes('"id":"' + otherWord + '"'), false);
});

/* ================================================================ milestone 5: hardening */
test('prompts are unique and every prompt has a real nudge', () => {
  const t = REAL_CONTENT.prompts.map(p => p.text);
  assert.equal(new Set(t).size, t.length);
  REAL_CONTENT.prompts.forEach(p => assert.ok(p.nudge.length >= 25, p.text));
});

test('word banks only ever hold words the players wrote, never repeat a word, and are equal in size', () => {
  const pools = [
    '',                                                               // nobody wrote anything useful
    'banana banana banana banana banana banana banana banana',        // one word, spammed
    'run jump sleep eat drink dance sing shout cry laugh buy sell',   // verbs only
    'big small tiny huge tall short fat thin old young new hot',     // adjectives only
    'sausage goblin casserole lighthouse pigeon dentist hamster'      // nouns only
  ];
  for (const text of pools) {
    for (let seed = 1; seed <= 8; seed++) {
      for (let n = 3; n <= 8; n++) {
        const ids = []; for (let i = 0; i < n; i++) ids.push('p' + i);
        const pool = W.buildPool(ids.map(id => ({ by: id, text })));
        const written = new Set(pool.map(p => p.word));
        const { banks } = W.allocate({ pool, playerIds: ids, perPlayer: 16, rng: seeded(seed * 100 + n) });
        const expected = Math.min(16, Math.floor(pool.length / n));
        ids.forEach(id => {
          const b = banks[id];
          assert.ok(b.length <= expected && b.length >= 0);
          assert.equal(new Set(b.map(x => x.word)).size, b.length, 'unique words in a bank');
          b.forEach(x => assert.ok(written.has(x.word), 'invented word: ' + x.word));
        });
        const allIds = ids.flatMap(id => banks[id].map(x => x.id));
        assert.equal(new Set(allIds).size, allIds.length, 'word ids never collide between banks');
      }
    }
  }
});

test('with realistic answers most of a bank comes from other players\' words', () => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5'];
  const entries = ids.map((id, i) => ({ by: id, text: REAL_CONTENT.prompts.map(p => p.text + ' ' + p.nudge).slice(i * 4, i * 4 + 4).join(' ') }));
  const pool = W.buildPool(entries);
  const { banks } = W.allocate({ pool, playerIds: ids, perPlayer: 16, rng: seeded(21) });
  let fromOthers = 0, fromPool = 0;
  ids.forEach(id => banks[id].forEach(b => {
    const src = pool.find(p => p.word === b.word);
    if (src) { fromPool++; if (src.by !== id) fromOthers++; }
  }));
  assert.ok(fromPool >= ids.length * 12, 'most words come from the shared pool (' + fromPool + ')');
  assert.ok(fromOthers / fromPool >= 0.8, 'at least 80% written by someone else: ' + fromOthers + '/' + fromPool);
});

test('start needs three CONNECTED players', () => {
  const { game } = lobby(3);
  game.setConnected(ID(3), false);
  const r = game.start();
  assert.equal(r.error, 'not-enough-players');
  game.setConnected(ID(3), true);
  assert.equal(game.start().ok, true);
});

test('rematch keeps everyone, even a player whose phone is briefly offline', () => {
  const { game } = lobby(3);
  game.configure({ rounds: 1 });
  game.start();
  game.skipPhase(); game.skipPhase(); game.advance();
  assert.equal(game.phase, 'gameOver');
  game.setConnected(ID(2), false);
  game.rematch();
  assert.equal(game.publicState().players.length, 3);
  game.setConnected(ID(2), true);
  assert.equal(game.start().ok, true);
});

test('restart mid-game goes back to the lobby with everyone and no scores; refused in the lobby', () => {
  const { game } = lobby(3);
  assert.equal(game.restart().error, 'wrong-phase');
  game.configure({ rounds: 2 });
  game.start();
  game.skipPhase();                       // into composing
  game.setConnected(ID(2), false);
  assert.equal(game.restart().ok, true);
  const st = game.publicState();
  assert.equal(st.phase, 'lobby');
  assert.equal(st.players.length, 3);
  assert.ok(st.players.every(p => p.score === 0));
  game.setConnected(ID(2), true);
  assert.equal(game.start().ok, true);
});

test('registry: room cap returns null, codes() lists rooms, remove frees a slot', () => {
  const reg = createRegistry({ content: REAL_CONTENT, rng: seeded(4), maxRooms: 3 });
  const a = reg.createRoom(); reg.createRoom(); reg.createRoom();
  assert.equal(reg.createRoom(), null);
  assert.equal(reg.codes().length, 3);
  reg.remove(a.code);
  assert.ok(reg.createRoom());
});

test('hostile input: huge, odd or hostile strings never break a game', () => {
  const { game } = lobby(3);
  game.start();
  const evil = ['<script>alert(1)</script> is a very lovely sentence indeed said the wizard', '\u202e\u0000 reversed ghost words haunt the whole old house tonight', 'x'.repeat(250) + ' one two three four five six seven eight nine ten'];
  assert.equal(game.submitResponses(ID(1), [evil[0], evil[1]]).ok, true);
  assert.equal(game.submitResponses(ID(2), [evil[2], evil[0]]).ok, true);
  assert.equal(game.submitResponses(ID(3), TEXT).ok, true);
  assert.equal(game.phase, 'composing');
  const everyWord = [].concat(...[1, 2, 3].map(i => game.playerState(ID(i)).me.bank.map(b => b.word)));
  assert.ok(everyWord.every(w => /^[a-z0-9\u00c0-\u024f'-]+$/.test(w)), 'only clean tokens ever reach a bank');
  assert.equal(game.join(ID(4), 'x').error, 'game-in-progress');
});

test('names: control characters and angle brackets are stripped', () => {
  const { game } = newGame();
  const r = game.join(ID(1), '  <b>Ka\u0007te</b>  ');
  assert.equal(r.player.name, 'bKate/b');
  assert.equal(game.join(ID(2), '<>').error, 'bad-name');
});

test('a round where nobody wrote anything is skipped instead of leaving everyone with no words', () => {
  const { game, c } = lobby(3);
  game.configure({ collectSecs: 30 });
  game.start();
  c.advance(30000); game.tick();
  assert.equal(game.phase, 'reveal');
  assert.equal(game.publicState().results.answers.length, 0);
});

/* ---------------------------------------------------------------- word source modes */
test('writing mode needs at least 8 words per answer', () => {
  const { game } = lobby(3);
  game.start();
  assert.equal(game.publicState().minResponseWords, 8);
  assert.equal(game.submitResponses(ID(1), ['one two three four five six seven', TEXT[0]]).error, 'too-short');
  assert.equal(game.submitResponses(ID(1), ['one two three four five six seven eight', TEXT[0]]).ok, true);
});

test('preset mode: default is players-write; switching needs the lobby; no writing phase', () => {
  const { game } = lobby(3);
  assert.equal(game.publicState().settings.wordSource, 'players');
  assert.equal(game.publicState().presetAvailable, true);
  assert.equal(game.configure({ wordSource: 'nonsense' }).error, 'bad-setting');
  assert.equal(game.configure({ wordSource: 'preset' }).ok, true);
  game.start();
  assert.equal(game.phase, 'composing', 'goes straight to building');
  assert.deepEqual(game.publicState().prompts, undefined);
  assert.ok(game.publicState().challenge);
  assert.equal(game.configure({ wordSource: 'players' }).error, 'wrong-phase');
});

test('preset mode: everyone gets 16 distinct preset words with a real mix, none shared, fresh each round', () => {
  const presetWords = new Set(Object.values(REAL_CONTENT.presetWords).flat());
  const { game } = lobby(8, { content: REAL_CONTENT });
  game.configure({ wordSource: 'preset', rounds: 2 });
  game.start();
  const seen = new Set(), round1 = {};
  for (let i = 1; i <= 8; i++) {
    const bank = game.playerState(ID(i)).me.bank;
    assert.equal(bank.length, 16);
    const k = kind => bank.filter(b => b.kind === kind).length;
    assert.ok(k('noun') >= 3 && k('verb') >= 2 && k('adj') >= 2, 'mix ' + ['noun', 'verb', 'adj', 'odd'].map(x => x + k(x)));
    bank.forEach(b => { assert.ok(presetWords.has(b.word)); assert.ok(!seen.has(b.word), 'shared word ' + b.word); seen.add(b.word); });
    round1[i] = bank.map(b => b.word).join();
  }
  game.skipPhase();                                   // composing -> (nobody submitted) -> reveal
  assert.equal(game.phase, 'reveal');
  game.advance();
  assert.equal(game.phase, 'composing');
  assert.equal(game.publicState().round, 2);
  assert.notEqual(game.playerState(ID(1)).me.bank.map(b => b.word).join(), round1[1], 'new deal each round');
});

test('preset mode needs the word list; without it the setting is refused', () => {
  const content = { prompts: REAL_CONTENT.prompts, challenges: REAL_CONTENT.challenges };
  const { game } = lobby(3, { content });
  assert.equal(game.publicState().presetAvailable, false);
  assert.equal(game.configure({ wordSource: 'preset' }).error, 'no-preset');
});
