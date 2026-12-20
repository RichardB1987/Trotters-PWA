/*
 * Dingbats - engine tests (deterministic RNG + fake clock, the real card dataset).
 *
 *   node --test test-dingbats.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const engine = require('./lib/dingbats/engine');

const RAW = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'games', 'dingbats', 'dingbats-cards.json'), 'utf8'));
const SMALL = { cards: [
  { id: 1, source: 'justfamilyfun', image: 'images/a.png', answer: 'A one' },
  { id: 2, source: 'justfamilyfun500', image: 'images/b.png', answer: 'B two' },
  { id: 3, source: 'eslvault', image: 'images/c.png', answer: 'C three' },
  { id: 4, source: 'eslvault', text: 'win eee', answer: 'Winner' },
  { id: 5, puzzle: 9, answer: 'ignored - no image or text' },
  { id: 6, source: 'justfamilyfun', image: 'images/d.png', answer: '' }
] };

function rngSeq(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}
function mk(cards, seed) {
  const clock = { t: 1000000 };
  const game = engine.createGame({ code: 'TEST', cards: cards || RAW, rng: rngSeq(seed || 7), now: () => clock.t });
  return { game: game, clock: clock };
}
function seat(game, n) { for (let i = 1; i <= n; i++) game.join('phone-id-' + i, 'P' + i); }
function readerPid(game) { const st = game.publicState(); return game._state.seats.find(s => s.id === st.readerId).pid; }
function hasAnswer(st) { return !!(st.card && Object.prototype.hasOwnProperty.call(st.card, 'answer')); }

test('the real dataset loads with the expected packs', () => {
  const cards = engine.normaliseCards(RAW);
  assert.equal(cards.length, 688);
  assert.equal(cards.filter(c => c.level === 'easy').length, 459);    // justfamilyfun + justfamilyfun500
  assert.equal(cards.filter(c => c.level === 'hard').length, 229);     // eslvault
  assert.equal(cards.filter(c => c.level === 'other').length, 0);
  assert.equal(cards.filter(c => c.kind === 'image').length, 688);
  assert.equal(new Set(cards.map(c => c.id)).size, 688);
  assert.equal(engine.normaliseCards(SMALL).length, 4);                 // no image/text or no answer: skipped
});

test('difficulty picks the right packs and never repeats until the deck is exhausted', () => {
  const { game } = mk(SMALL);
  seat(game, 2);
  assert.deepEqual(game.publicState().deckSizes, { easy: 2, hard: 2, mixed: 4 });
  game.start();
  assert.equal(game.publicState().turn, 1);
  const seen = [game.publicState().card.id];
  for (let i = 0; i < 7; i++) { game.nextCard(readerPid(game), false); seen.push(game.publicState().card.id); }
  assert.ok(seen[0] === 1 || seen[0] === 2, 'easy pack only: ' + seen);
  assert.notEqual(seen[0], seen[1], 'a pass deals every card once');
  assert.notEqual(seen[1], seen[2], 'the new pass never opens with the card just shown');
  assert.ok(seen.every(id => id === 1 || id === 2));
  assert.equal(game.publicState().turn, 8);
  game.reset();
  game.configure({ difficulty: 'hard' });
  game.start();
  const ids = new Set();
  for (let i = 0; i < 4; i++) { ids.add(game.publicState().card.id); game.nextCard(readerPid(game), false); }
  assert.deepEqual([...ids].sort(), [3, 4]);                             // eslvault only
  assert.equal(game.publicState().card.kind, 'image');
});

test('the deck is rebuilt for every difficulty filter and the real dataset has no untagged cards', () => {
  const { game } = mk(RAW, 17);
  seat(game, 2);
  assert.deepEqual(game.publicState().deckSizes, { easy: 459, hard: 229, mixed: 688 });
  assert.equal(game.configure({ difficulty: 'hard' }).ok, true);
  assert.equal(game._state.deck.length, 229, 'hard = eslvault only');
  assert.ok(game._state.deck.every(c => c.level === 'hard' && c.source === 'eslvault'));
  assert.equal(game.configure({ difficulty: 'easy' }).ok, true);
  assert.equal(game._state.deck.length, 459, 'easy = justfamilyfun + justfamilyfun500');
  assert.ok(game._state.deck.every(c => c.level === 'easy' &&
    (c.source === 'justfamilyfun' || c.source === 'justfamilyfun500')));
  assert.equal(game.configure({ difficulty: 'mixed' }).ok, true);
  assert.equal(game._state.deck.length, 688, 'mixed = every tagged card');
  assert.ok(game._state.deck.every(c => c.level !== 'other'));
  game.start();
  assert.equal(game._state.usedIds.size, 1, 'the dealt card is tracked');
  assert.equal(game._state.passes, 0);
});

test('one game never serves a card twice, and exhausting the deck reshuffles a fresh pass', () => {
  const { game } = mk(RAW, 11);
  seat(game, 3);
  game.configure({ difficulty: 'mixed' });
  game.start();
  const seen = [game.publicState().card.id];
  for (let i = 1; i < 688; i++) {
    assert.equal(game.nextCard(null, true).ok, true);
    seen.push(game.publicState().card.id);
  }
  assert.equal(seen.length, 688);
  assert.equal(new Set(seen).size, 688, 'no card is served twice in one pass');
  assert.equal(game._state.deckPos, 688, 'the whole 688-card deck was dealt exactly once');
  assert.equal(game._state.usedIds.size, 688);
  assert.equal(game._state.passes, 0, 'still the first pass');
  assert.equal(game.nextCard(null, true).ok, true, 'exhaustion reshuffles instead of erroring');
  assert.equal(game._state.passes, 1, 'a new pass was started');
  assert.equal(game._state.deckPos, 1);
  assert.equal(game._state.usedIds.size, 1, 'the new pass tracks its own cards');
  assert.notEqual(game.publicState().card.id, seen[seen.length - 1],
    'the new pass never opens with the card that was just shown');
});

test('every new game gets a freshly shuffled deck (different order, same cards)', () => {
  const a = mk(RAW, 3), b = mk(RAW, 5);
  [a, b].forEach(x => { seat(x.game, 3); x.game.configure({ difficulty: 'mixed' }); x.game.start(); });
  const order = x => {
    const ids = [x.game.publicState().card.id];
    for (let i = 1; i < 20; i++) { x.game.nextCard(null, true); ids.push(x.game.publicState().card.id); }
    return ids;
  };
  const firstGame = order(a), secondGame = order(b);
  assert.equal(new Set(firstGame).size, 20, 'no repeats inside a game');
  assert.equal(new Set(secondGame).size, 20, 'no repeats inside a game');
  assert.notDeepEqual(firstGame, secondGame, 'two games shuffle independently');
  const allIds = new Set(engine.normaliseCards(RAW).map(c => c.id));
  assert.ok(firstGame.concat(secondGame).every(id => allIds.has(id)), 'only real cards are dealt');

  a.game.reset();
  assert.equal(a.game.start().ok, true);
  const replay = order(a);
  assert.equal(new Set(replay).size, 20);
  assert.notDeepEqual(replay, firstGame, 'Reset + Start reshuffles the whole deck again');
});

test('duplicate ids are skipped and an explicit difficulty tag wins over the source pack', () => {
  const CARDS = { cards: [
    { id: 1, source: 'justfamilyfun', image: 'images/a1.png', answer: 'A' },
    { id: 1, source: 'justfamilyfun', image: 'images/a2.png', answer: 'A duplicate id' },
    { id: 2, source: 'justfamilyfun', image: 'images/b.png', answer: 'B' },
    { id: 3, source: 'eslvault', difficulty: 'easy', image: 'images/c.png', answer: 'C' }
  ] };
  const cards = engine.normaliseCards(CARDS);
  assert.equal(cards.length, 4);
  assert.equal(cards.find(c => c.id === 3).level, 'easy', 'an explicit difficulty tag is honoured');
  assert.equal(cards.filter(c => c.level === 'other').length, 0);
  const { game } = mk(CARDS, 4);
  seat(game, 2);
  game.configure({ difficulty: 'mixed' });
  game.start();
  const ids = [game.publicState().card.id];
  for (let i = 0; i < 2; i++) { game.nextCard(null, true); ids.push(game.publicState().card.id); }
  assert.deepEqual([...ids].sort(), [1, 2, 3], 'the duplicated id is never served twice');
});

test('text puzzles are supported alongside image cards', () => {
  const { game } = mk(SMALL);
  seat(game, 2);
  game.configure({ difficulty: 'hard' });
  game.start();
  let text = null;
  for (let i = 0; i < 4 && !text; i++) {
    const c = game.publicState().card;
    if (c.kind === 'text') text = c;
    game.nextCard(readerPid(game), false);
  }
  assert.ok(text, 'the text card was dealt');
  assert.equal(text.text, 'win eee');
  assert.equal(text.image, undefined);
});

test('seats: phones bind, rejoin and bind by name to host-added seats; mid-game joins are guests', () => {
  const { game } = mk(SMALL);
  const r1 = game.join('phone-id-1', 'Alice');
  assert.equal(r1.role, 'seat');
  assert.equal(game.join('phone-id-1', 'Alice').rejoined, true);
  const added = game.addSeat('Grandad');
  assert.equal(added.ok, true);
  assert.equal(added.seat.pid, null);
  assert.equal(game.join('phone-id-2', 'grandad').boundByName, true);    // takes over the seat with that name
  assert.equal(game._state.seats.length, 2);
  assert.equal(game.addSeat('alice').error, 'name-taken');
  assert.equal(game.addSeat('').error, 'bad-name');
  for (let i = 3; i <= 8; i++) game.addSeat('P' + i);
  assert.equal(game.addSeat('Ninth').error, 'room-full');
  assert.equal(game.remove(added.seat.id).ok, true);
  assert.equal(game._state.seats.length, 7);
  game.start();
  const guest = game.join('phone-id-99', 'Latecomer');
  assert.equal(guest.role, 'guest');
  assert.equal(game.playerState('phone-id-99').me.seatId, null);
});

test('start needs two seats; the first lobby seat reads first and the player to the left guesses with 1 pip', () => {
  const { game } = mk(SMALL);
  assert.equal(game.start().error, 'not-enough-players');
  seat(game, 4);
  assert.equal(game.start().ok, true);
  const st = game.publicState();
  assert.equal(st.phase, 'play');
  assert.equal(st.turn, 1);
  assert.ok(st.readerId);
  assert.equal(st.readerId, st.players[0].id, 'the first lobby seat reads first (deterministic)');
  const n = 4, ri = st.players.findIndex(p => p.id === st.readerId), gi = st.players.findIndex(p => p.id === st.guesserId);
  assert.equal(gi, (ri + 1) % n, 'the guesser sits to the reader\'s left');
  st.players.forEach((p, i) => {
    if (i === ri) assert.equal(p.pips, null, 'the reader has no pips');
    else { assert.equal(p.pips, 1); assert.equal(p.isReader, false); }
  });
  assert.equal(st.players[ri].isReader, true);
  assert.equal(st.players[gi].isGuesser, true);
  assert.equal(st.settings.difficulty, 'easy');
  assert.equal(st.settings.target, 5);
});

test('wrong guesses use pips and pass the turn clockwise; the last miss auto-stumps', () => {
  const { game } = mk(SMALL);
  seat(game, 4);                                    // three guessers
  game.start();
  const pid = readerPid(game);
  assert.equal(game.wrong('phone-id-x', false).error, 'not-reader');
  for (let i = 0; i < 2; i++) {                     // the first two guessers miss; the turn passes on
    const before = game.publicState();
    assert.equal(game.wrong(pid, false).ok, true);
    const after = game.publicState();
    assert.equal(after.revealed, false, 'still unresolved');
    assert.equal(after.players.find(p => p.id === before.guesserId).pips, 0);
    assert.notEqual(after.guesserId, before.guesserId, 'the next guesser takes over');
    assert.notEqual(after.guesserId, after.readerId, 'the reader never guesses');
  }
  const before = game.publicState();
  const readerId = before.readerId;
  assert.equal(game.wrong(pid, false).ok, true, 'the final guesser misses');
  const after = game.publicState();
  assert.equal(after.guesserId, null, 'every guesser is out');
  assert.equal(after.revealed, true, 'the card resolves automatically');
  assert.equal(after.outcome.kind, 'stump');
  assert.equal(after.players.find(p => p.id === readerId).score, 1, 'the reader takes the stump point');
  assert.equal(game.undo().ok, true, 'undo reverts the automatic stump cleanly');
  const undone = game.publicState();
  assert.equal(undone.revealed, false);
  assert.equal(undone.outcome, null);
  assert.equal(undone.players.find(p => p.id === readerId).score, 0);
  assert.equal(undone.players.find(p => p.id === before.guesserId).pips, 1, 'the last pip is back');
  assert.equal(undone.guesserId, before.guesserId, 'and it is their guess again');
});

test('with only one guesser (2 players) a miss never auto-stumps - the manual Stump is kept', () => {
  const { game } = mk(SMALL);
  seat(game, 2);
  game.start();
  const pid = readerPid(game);
  assert.equal(game.wrong(pid, false).ok, true);
  let st = game.publicState();
  assert.equal(st.revealed, false, 'the card stays open for a manual Stump');
  assert.equal(st.guesserId, null, 'the lone guesser is out');
  assert.equal(game.wrong(pid, false).error, 'no-guesser');
  assert.equal(game.stump(pid, false).ok, true, 'the reader can still Stump by hand');
  st = game.publicState();
  assert.equal(st.outcome.kind, 'stump');
  assert.equal(st.players.find(p => p.id === st.readerId).score, 1);
});

test('correct awards the active guesser, reveals the answer everywhere and refuses non-readers', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.start();
  const pid = readerPid(game), st0 = game.publicState();
  assert.equal(hasAnswer(st0), false, 'the TV never sees the answer first');
  assert.equal(JSON.stringify(st0).includes('"answer"'), false);
  assert.equal(game.correct('phone-id-other', false).error, 'not-reader');
  const guesser = st0.players.find(p => p.id === st0.guesserId);
  assert.equal(game.correct(pid, false).ok, true);
  const st = game.publicState();
  assert.equal(st.revealed, true);
  assert.equal(st.card.answer, game._state.card.answer);
  assert.equal(st.outcome.kind, 'correct');
  assert.equal(st.outcome.seatId, guesser.id);
  assert.equal(st.players.find(p => p.id === guesser.id).score, 1);
  assert.equal(game.correct(pid, false).error, 'already');
  assert.equal(game.wrong(pid, false).error, 'already');
  assert.equal(game.nextCard(pid, false).ok, true);
  const st2 = game.publicState();
  assert.equal(st2.revealed, false);
  assert.equal(hasAnswer(st2), false, 'the answer is cleared on every screen');
  assert.equal(st2.outcome, null);
  assert.equal(st2.turn, 2);
  assert.notEqual(st2.readerId, st0.readerId, 'the reader moves clockwise on Next Card');
});

test('only the reader phone is given the answer before the reveal', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.start();
  const pid = readerPid(game);
  const readerView = game.playerState(pid);
  assert.equal(readerView.me.isReader, true);
  assert.equal(readerView.card.answer, game._state.card.answer);
  assert.equal(readerView.me.canClaim, false);
  const other = game._state.seats.find(s => s.pid !== pid);
  const guestView = game.playerState(other.pid);
  assert.equal(guestView.me.isReader, false);
  assert.equal(hasAnswer(guestView), false);
  assert.equal(JSON.stringify(guestView).includes(game._state.card.answer), false);
});

test('Reclaim Reader blocks the reader phone and hands back; the TV can always act as a backup', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.start();
  const pid = readerPid(game);
  assert.equal(game.reclaim().ok, true);
  assert.equal(game.publicState().tvReader, true);
  assert.equal(game.correct(pid, false).error, 'tv-reading');
  assert.equal(game.wrong(null, true).ok, true, 'the TV can mark a wrong guess');
  assert.equal(game.correct(null, true).ok, true, 'the TV can award the point');
  assert.equal(game.publicState().tvReader, false, 'a resolved card ends the reclaim');
  assert.equal(game.correct(null, true).error, 'already', 'the card is finished');
  game.reclaim();                              // a resolved card lines up the next card for the TV
  assert.equal(game.wrong(null, true).ok, true, 'the TV can still drive the next card');
  assert.equal(game.reclaim().tvReader, false, 'hand back to the phone');
  assert.equal(game.wrong(pid, false).ok, true, 'the reader phone can act again');
});

test('the host can drive the card as a backup without reclaiming the reader', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.start();
  assert.equal(game.publicState().tvReader, false);
  assert.equal(game.wrong(null, true).ok, true, 'the TV can mark a wrong guess without reclaiming');
  assert.equal(game.correct(null, true).ok, true, 'the TV can award a point without reclaiming');
  const st = game.publicState();
  assert.equal(st.outcome.kind, 'correct');
  assert.equal(st.players.find(p => p.id === st.outcome.seatId).score, 1);
  assert.equal(game.nextCard(null, true).ok, true, 'the TV can advance without reclaiming');
  assert.equal(game.publicState().turn, 2);
  assert.equal(game.wrong(readerPid(game), false).ok, true, 'the reader phone still works normally');
});

test('pass-the-phone: any phone may claim a reader seat with no connected phone', () => {
  const { game } = mk(SMALL);
  game.addSeat('Alice'); game.addSeat('Bob'); game.addSeat('Carol');     // nobody has a phone
  game.start();
  let st = game.publicState();
  assert.equal(st.readerConnected, false);
  assert.equal(st.readerHasPhone, false);
  const guest = game.join('phone-id-g1', 'Passer');
  assert.equal(guest.role, 'guest');
  assert.equal(game.playerState('phone-id-g1').me.canClaim, true);
  assert.equal(game.claim('phone-id-g1').ok, true);
  st = game.publicState();
  assert.equal(st.readerConnected, true);
  assert.equal(st.readerHasPhone, true);
  assert.equal(game.playerState('phone-id-g1').me.isReader, true);
  assert.equal(hasAnswer(game.playerState('phone-id-g1')), true, 'the claiming phone now reads');
  assert.equal(game.claim('phone-id-g2').error, 'reader-connected');       // that seat is being read
  assert.equal(game.playerState('phone-id-g2').me.canClaim, false);
  game.setPresence(new Set());                                            // the reader's phone drops Wi-Fi
  assert.equal(game.publicState().readerConnected, false);
  assert.equal(game.playerState('phone-id-g2').me.canClaim, true);
  assert.equal(game.claim('phone-id-g2').ok, true, 'the next holder takes over');
  assert.equal(hasAnswer(game.playerState('phone-id-g1')), false, 'the old phone is only a guest again');
  game.reclaim();
  assert.equal(game.claim('phone-id-g3').error, 'tv-reading', 'not while the TV is reading');
  game.reclaim();
  // A phone bound to another seat that claims leaves its own seat without a phone.
  const other = game._state.seats.find(s => s.id !== game.publicState().readerId);
  other.pid = 'phone-id-9';
  game.setPresence(new Set(['phone-id-g2', 'phone-id-9']));
  assert.equal(game.claim('phone-id-9').error, 'reader-connected');
  game.setPresence(new Set(['phone-id-9']));
  assert.equal(game.claim('phone-id-9').ok, true);
  assert.equal(other.pid, null, 'the claimer\'s old seat is unbound');
  assert.equal(game.playerState('phone-id-9').me.isReader, true);
});

test('undo restores pips, scores, reveals and even the previous card', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.start();
  const pid = readerPid(game), st0 = game.publicState();
  assert.equal(game.undo().error, 'nothing');
  const g0 = st0.guesserId;
  assert.equal(game.wrong(pid, false).ok, true);
  assert.equal(game.publicState().players.find(p => p.id === g0).pips, 0, 'the first guesser is out');
  assert.equal(game.undo().ok, true);
  assert.equal(game.publicState().players.find(p => p.id === g0).pips, 1, 'the wrong guess is undone');
  assert.equal(game.publicState().guesserId, g0, 'and it is their guess again');
  game.correct(pid, false);
  assert.equal(game.publicState().revealed, true);
  game.undo();
  let st = game.publicState();
  assert.equal(st.revealed, false);
  assert.equal(st.players.find(p => p.id === g0).score, 0);
  assert.equal(hasAnswer(st), false, 'the TV answer is hidden again');
  const before = st.card.id;
  game.nextCard(pid, false);
  assert.equal(game.publicState().turn, 2);
  game.undo();
  st = game.publicState();
  assert.equal(st.turn, 1);
  assert.equal(st.card.id, before, 'the previous card is back on the table');
  assert.equal(st.readerId, st0.readerId);
  game.nextCard(pid, false);
  assert.notEqual(game.publicState().card.id, before, 'and the same next card is dealt again');
});

test('race to the target ends the game with the right winner(s)', () => {
  const { game } = mk(SMALL);
  seat(game, 2);
  game.configure({ target: 5 });
  game.start();
  let guard = 0;
  while (game.phase === 'play' && guard++ < 50) {
    game.correct(readerPid(game), false);
    if (game.phase === 'play') game.nextCard(readerPid(game), false);
  }
  const st = game.publicState();
  assert.equal(st.phase, 'gameOver');
  assert.equal(st.endReason, 'target');
  assert.equal(Math.max(...st.players.map(p => p.score)), 5);
  assert.deepEqual(st.winners, st.players.filter(p => p.score === 5).map(p => p.id));
  assert.equal(game.correct(readerPid(game), false).error, 'wrong-phase');
  assert.equal(game.rematch().ok, true);
  assert.equal(game.publicState().phase, 'lobby');
  assert.equal(game.publicState().players.length, 2, 'rematch keeps every seat');
  assert.ok(game.publicState().players.every(p => p.score === 0));
});

test('game length is only First to 5 / 10 / 15 - the old Timer setting is gone', () => {
  const { game } = mk(SMALL);
  seat(game, 2);
  assert.equal(game.configure({ mode: 'timed' }).error, 'bad-setting', 'timed mode no longer exists');
  assert.equal(game.configure({ mode: 'challenge' }).ok, true);
  assert.equal(game.configure({ target: 7 }).error, 'bad-setting');
  assert.equal(game.configure({ target: 10 }).ok, true);
  assert.deepEqual(game.publicState().settings, { difficulty: 'easy', mode: 'challenge', target: 10 });
  assert.equal(game.start().ok, true);
  assert.equal(game.configure({ difficulty: 'mixed' }).error, 'wrong-phase', 'settings reopen in the lobby');
});

test('lobby Mode + Game Length always configure as a matched pair - switching Play / Challenge never errors', () => {
  const { game } = mk(SMALL);
  seat(game, 2);
  /* A Mode chip sends the selected length with it (and a length chip sends the current mode), so the
     two rows can never drift out of step. Every accepted pick is a clean { ok: true } with no message -
     the exact path that used to surface an "Unknown game length" notice / toast. */
  const pairs = [];
  for (let i = 0; i < 12; i++) pairs.push({ mode: i % 2 ? 'play' : 'challenge', target: engine.TARGETS[i % 3] });
  pairs.forEach(p => {
    const r = game.configure(p);
    assert.equal(r.ok, true, 'accepted: ' + JSON.stringify(p));
    assert.equal(r.message, undefined, 'no notice message for ' + JSON.stringify(p));
    assert.deepEqual(game.publicState().settings, { difficulty: 'easy', mode: p.mode, target: p.target });
  });
  /* A single-field pick still works, and a stale Timer patch is ignored rather than rejected. */
  assert.equal(game.configure({ mode: 'challenge' }).ok, true);
  assert.equal(game.configure({ target: 15 }).ok, true);
  assert.equal(game.configure({ mins: 20 }).ok, true, 'a stale Timer patch is silently ignored');
  assert.deepEqual(game.publicState().settings, { difficulty: 'easy', mode: 'challenge', target: 15 });
  /* Only genuinely stale / unmapped values are refused, and the pair stays valid afterwards. */
  assert.equal(game.configure({ mode: 'target' }).error, 'bad-setting', 'the old First to N mode is gone');
  assert.equal(game.configure({ mode: 'timed' }).error, 'bad-setting');
  assert.equal(game.configure({ target: 7 }).error, 'bad-setting');
  assert.deepEqual(game.publicState().settings, { difficulty: 'easy', mode: 'challenge', target: 15 });
});

test('challenge mode: the card starts hidden, Show Card reveals it, and Skip burns it with no turn pointer', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.configure({ mode: 'challenge' });
  game.start();
  let st = game.publicState();
  assert.equal(st.settings.mode, 'challenge');
  assert.equal(st.readerId, null, 'no reader in challenge mode');
  assert.equal(st.guesserId, null);
  assert.equal(st.shown, false, 'the card starts behind the curtain');
  assert.equal(st.turn, 1);
  assert.ok(st.card, 'a card is dealt straight away');
  assert.equal(hasAnswer(st), false, 'the TV never sees the answer');
  assert.ok(st.players.every(p => p.pips === null && !p.isReader && !p.isGuesser));
  /* The reader / guesser actions are refused in challenge mode. */
  assert.equal(game.correct(null, true).error, 'wrong-mode');
  assert.equal(game.wrong(null, true).error, 'wrong-mode');
  assert.equal(game.stump(null, true).error, 'wrong-mode');
  assert.equal(game.reclaim().error, 'wrong-mode');
  assert.equal(game.claim('phone-id-1').error, 'wrong-mode');
  /* Show Card turns it over. */
  assert.equal(game.show().ok, true);
  st = game.publicState();
  assert.equal(st.shown, true);
  assert.equal(game.show().ok, true, 'Show Card is idempotent');
  /* A phone cannot skip; the host can - it burns the card and deals the next one hidden. */
  assert.equal(game.nextCard('phone-id-1', false).error, 'not-host');
  const firstId = st.card.id;
  const usedBefore = game._state.usedIds.size;
  assert.equal(game.nextCard(null, true).ok, true);
  st = game.publicState();
  assert.equal(st.turn, 2);
  assert.equal(st.shown, false, 'the next card starts hidden again');
  assert.notEqual(st.card.id, firstId, 'a fresh, unseen card is dealt');
  assert.equal(game._state.usedIds.size, usedBefore + 1, 'the burned card stays used (never returns)');
});

test('challenge mode: reaching the target as a lone leader wins immediately (no match-point hop)', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.configure({ mode: 'challenge', target: 5 });
  game.start();
  const ids = game.publicState().players.map(p => p.id);
  assert.equal(game.score('nope').error, 'no-player');
  const push = (id, n) => { for (let i = 0; i < n; i++) assert.equal(game.score(id).ok, true); };
  push(ids[0], 4); push(ids[1], 2);
  let st = game.publicState();
  assert.equal(st.phase, 'play', 'still below the target');
  assert.equal(st.suddenDeath, false);
  /* The fifth point takes A clear of everyone - the game ends at once. */
  push(ids[0], 1);
  st = game.publicState();
  assert.equal(st.phase, 'gameOver');
  assert.equal(st.endReason, 'target');
  assert.equal(st.players.find(p => p.id === ids[0]).score, 5);
  assert.deepEqual(st.winners, [ids[0]]);
  assert.equal(game.score(ids[1]).error, 'wrong-phase', 'no further points can be scored');
  /* Undo reverses the win. */
  assert.equal(game.undo().ok, true);
  st = game.publicState();
  assert.equal(st.phase, 'play');
  assert.equal(st.players.find(p => p.id === ids[0]).score, 4);
  assert.equal(st.cardScored, true, 'the earlier points on the card are still there');
});

test('challenge mode: the host knows whether a +1 has landed on the current card', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.configure({ mode: 'challenge', target: 15 });   // a big target so nothing ends here
  game.start();
  const ids = game.publicState().players.map(p => p.id);
  let st = game.publicState();
  assert.equal(st.cardScored, false, 'a fresh card has no points yet');
  const firstCard = st.card.id;
  assert.equal(game.score(ids[0]).ok, true);
  st = game.publicState();
  assert.equal(st.cardScored, true, 'the +1 marks the card as scored');
  assert.equal(st.card.id, firstCard, 'still the same card');
  /* Skip / Pass burns the card and the flag resets for the new card. */
  assert.equal(game.nextCard(null, true).ok, true);
  st = game.publicState();
  assert.notEqual(st.card.id, firstCard);
  assert.equal(st.cardScored, false, 'the new card starts unscored');
  /* Undo reverses the skip (the card and its scored flag come back). */
  assert.equal(game.undo().ok, true);
  st = game.publicState();
  assert.equal(st.card.id, firstCard);
  assert.equal(st.cardScored, true);
  /* Undo again reverses the +1 itself. */
  assert.equal(game.undo().ok, true);
  st = game.publicState();
  assert.equal(st.cardScored, false, 'undoing the +1 clears the flag');
  assert.equal(st.players.find(p => p.id === ids[0]).score, 0);
});

test('challenge mode: a tie at the target enters Sudden Death; Skip burns, the next +1 breaks it, Undo reverses both', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.configure({ mode: 'challenge', target: 5 });
  game.start();
  const ids = game.publicState().players.map(p => p.id);
  /* A tie at/above the target can only appear when two players are level there - e.g. two +1 taps
     landing before the win is settled, or an Undo bringing a tie back. Set that state up directly. */
  game._state.seats[0].score = 5;
  game._state.seats[1].score = 4;
  game._state.seats[2].score = 1;
  assert.equal(game.score(ids[1]).ok, true);          // B 4 -> 5 ties A -> Sudden Death
  let st = game.publicState();
  assert.equal(st.phase, 'play');
  assert.equal(st.suddenDeath, true, 'a tie at the target enters Sudden Death');
  assert.equal(st.players.find(p => p.id === ids[0]).score, 5);
  assert.equal(st.players.find(p => p.id === ids[1]).score, 5);
  /* Undo reverses the Sudden Death entry itself. */
  assert.equal(game.undo().ok, true);
  st = game.publicState();
  assert.equal(st.phase, 'play');
  assert.equal(st.suddenDeath, false, 'undo reverses the Sudden Death entry');
  assert.equal(st.players.find(p => p.id === ids[1]).score, 4);
  /* Re-create the tie to carry on. */
  assert.equal(game.score(ids[1]).ok, true);
  st = game.publicState();
  assert.equal(st.suddenDeath, true);
  /* Skip / Pass burns the card and stays in Sudden Death. */
  const burn = st.card.id;
  assert.equal(game.nextCard(null, true).ok, true);
  st = game.publicState();
  assert.equal(st.suddenDeath, true, 'still Sudden Death');
  assert.notEqual(st.card.id, burn, 'the card was burned');
  assert.equal(st.shown, false, 'the next card is hidden');
  assert.equal(st.cardScored, false, 'the new card has no points on it yet');
  /* A point to a player below the tie does not win - they simply join it. */
  assert.equal(game.score(ids[2]).ok, true);
  st = game.publicState();
  assert.equal(st.phase, 'play');
  assert.equal(st.players.find(p => p.id === ids[2]).score, 2);
  /* The next +1 to a tied player breaks the tie and wins outright. */
  assert.equal(game.score(ids[0]).ok, true);
  st = game.publicState();
  assert.equal(st.phase, 'gameOver');
  assert.deepEqual(st.winners, [ids[0]]);
  /* Undo reverses both the point and the win. */
  assert.equal(game.undo().ok, true);
  st = game.publicState();
  assert.equal(st.phase, 'play');
  assert.equal(st.suddenDeath, true, 'Sudden Death is restored');
  assert.equal(st.players.find(p => p.id === ids[0]).score, 5, 'the point is reversed');
});


test('challenge mode: a 3-way tie at the target stays in Sudden Death when Undo narrows it to 2', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.configure({ mode: 'challenge', target: 5 });
  game.start();
  const ids = game.publicState().players.map(p => p.id);
  /* A tie at the target (as can only arise via a race / Undo). */
  game._state.seats[0].score = 5;
  game._state.seats[1].score = 4;
  game._state.seats[2].score = 4;
  assert.equal(game.score(ids[1]).ok, true);          // B ties A -> Sudden Death
  assert.equal(game.publicState().suddenDeath, true);
  assert.equal(game.score(ids[2]).ok, true);          // C joins -> 3-way tie
  let st = game.publicState();
  assert.equal(st.suddenDeath, true);
  assert.equal(st.players.filter(p => p.score === 5).length, 3);
  /* Undo the point that created the 3-way tie -> back to a 2-way tie, still Sudden Death. */
  assert.equal(game.undo().ok, true);
  st = game.publicState();
  assert.equal(st.phase, 'play');
  assert.equal(st.suddenDeath, true);
  assert.equal(st.players.filter(p => p.score === 5).length, 2, 'narrowed to 2');
  /* One of the remaining tied players still wins on the next point. */
  assert.equal(game.score(ids[0]).ok, true);
  assert.equal(game.publicState().phase, 'gameOver');
});

test('challenge mode: every phone is sent the answer for its own tap-to-reveal', () => {
  const { game } = mk(SMALL);
  seat(game, 2);
  game.configure({ mode: 'challenge' });
  game.start();
  const p1 = game.playerState('phone-id-1');
  assert.equal(p1.settings.mode, 'challenge');
  assert.equal(p1.me.canClaim, false, 'there is no reader to claim');
  assert.equal(p1.card.answer, game._state.card.answer);
  assert.equal(hasAnswer(p1), true);
  assert.equal(game.playerState('phone-id-2').card.answer, game._state.card.answer);
  /* The public (TV) view still hides the answer. */
  assert.equal(hasAnswer(game.publicState()), false);
});

test('switching back to play mode restores the reader flow after a challenge game', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.configure({ mode: 'challenge', target: 5 });
  game.start();
  game.score(game.publicState().players[0].id);
  assert.equal(game.reset().ok, true);
  assert.equal(game.publicState().phase, 'lobby');
  assert.equal(game.configure({ mode: 'play' }).ok, true);
  assert.equal(game.start().ok, true);
  const st = game.publicState();
  assert.equal(st.readerId, st.players[0].id, 'the first lobby seat reads again');
  assert.equal(st.shown, true, 'play-mode cards are dealt face-up');
  assert.equal(st.players.filter(p => p.isGuesser).length, 1);
  assert.equal(game.correct(readerPid(game), false).ok, true, 'the reader flow works again');
});


test('presence marks a seat offline when its phone goes away', () => {
  const { game } = mk(SMALL);
  seat(game, 3);
  game.setPresence(new Set(['phone-id-1', 'phone-id-2', 'phone-id-3']));
  assert.ok(game.publicState().players.every(p => p.connected));
  game.setPresence(new Set(['phone-id-1']));
  const st = game.publicState();
  assert.equal(st.players[0].connected, true);
  assert.equal(st.players[1].connected, false);
  assert.equal(st.players[1].hasPhone, true);
  game.setHostConnected(true);
  assert.equal(game.publicState().hostConnected, true);
});
