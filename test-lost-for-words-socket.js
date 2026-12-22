/*
 * Lost for Words - Socket.IO adapter tests (fake sockets, fake clock, real engine).
 *
 *   node --test test-lost-for-words-socket.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeLostForWordsServer } = require('./lib/lost-for-words/socket');

const CONTENT = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'public', 'games', 'lost-for-words', 'lfw-content.json'), 'utf8'));
const TEXT = ['i would eat a giant purple sausage while wobbling quietly',
  'there is a suspicious goblin living inside my casserole dish'];

let nextSock = 1;
function fakeSocket() {
  const handlers = {};
  const s = {
    id: 'sock' + (nextSock++), got: [],
    on(ev, fn) { handlers[ev] = fn; },
    emit(ev, payload) { s.got.push({ ev, payload }); },
    send(ev, msg) { if (handlers[ev]) handlers[ev](msg); },   // what the browser would emit
    last(ev) { for (let i = s.got.length - 1; i >= 0; i--) if (s.got[i].ev === ev) return s.got[i].payload; return null; },
    count(ev) { return s.got.filter(g => g.ev === ev).length; }
  };
  return s;
}

function setup() {
  const clock = { t: 5000000 };
  const srv = makeLostForWordsServer({ content: CONTENT, now: () => clock.t });
  const host = fakeSocket(); srv.attach(host);
  host.send('lfw:host-create');
  const code = host.last('lfw:hosted').code;
  const phones = [];
  for (let i = 1; i <= 3; i++) {
    const s = fakeSocket(); srv.attach(s);
    const pid = 'phone-id-' + i;
    s.send('lfw:join', { code, playerId: pid, name: 'P' + i });
    phones.push({ s, pid });
  }
  return { srv, clock, host, code, phones };
}
const bankOf = ph => ph.s.last('lfw:state').me.bank;

function playToVoting(ctx) {
  ctx.host.send('lfw:start');
  ctx.phones.forEach(ph => ph.s.send('lfw:responses', { answers: TEXT }));
  ctx.phones.forEach(ph => {
    const b = bankOf(ph);
    ph.s.send('lfw:answer', { items: [{ k: 'w', id: b[0].id }, { k: 'c', t: 'the' }, { k: 'w', id: b[1].id }] });
  });
}

test('host creates a room and phones join it', () => {
  const { host, code, phones } = setup();
  assert.match(code, /^[A-HJ-NP-Z]{4}$/);
  assert.equal(host.last('lfw:state').phase, 'lobby');
  assert.equal(host.last('lfw:state').players.length, 3);
  phones.forEach(ph => {
    const j = ph.s.last('lfw:joined');
    assert.equal(j.code, code); assert.equal(j.rejoined, false);
    assert.equal(ph.s.last('lfw:state').me.id, ph.pid);
  });
});

test('join failures are reported to the joiner only', () => {
  const { srv, code, host, phones } = setup();
  const s = fakeSocket(); srv.attach(s);
  s.send('lfw:join', { code: 'QQQQ', playerId: 'phone-id-9', name: 'X' });
  assert.equal(s.last('lfw:joinFailed').error, 'no-such-room');
  s.send('lfw:join', { code, playerId: 'phone-id-9', name: 'p1' });
  assert.equal(s.last('lfw:joinFailed').error, 'name-taken');
  s.send('lfw:join', { code, playerId: 'x', name: 'Bob' });
  assert.equal(s.last('lfw:joinFailed').error, 'bad-id');
  assert.equal(host.last('lfw:state').players.length, 3);
  assert.equal(phones[0].s.count('lfw:joinFailed'), 0);
});

test('only the host screen can run host actions; phones get a notice', () => {
  const { host, phones } = setup();
  phones[0].s.send('lfw:start');
  assert.equal(phones[0].s.last('lfw:notice').error, 'not-host');
  assert.equal(host.last('lfw:state').phase, 'lobby');
  const stranger = fakeSocket();
  stranger.send('lfw:vote', { answerId: 'a1' });      // not even attached: must not throw
  host.send('lfw:start');
  assert.equal(host.last('lfw:state').phase, 'collecting');
  host.send('lfw:responses', { answers: TEXT });     // host cannot play
  assert.equal(host.last('lfw:notice').error, 'not-joined');
});

test('host view is public, phone view is private and personal', () => {
  const ctx = setup();
  playToVoting(ctx);
  const h = ctx.host.last('lfw:state');
  assert.equal(h.phase, 'voting');
  assert.equal(h.me, undefined);
  assert.equal(JSON.stringify(h).includes('authorId'), false);
  const p1 = ctx.phones[0].s.last('lfw:state');
  assert.equal(p1.phase, 'voting');
  assert.ok(p1.me.ownAnswerId);
  assert.equal(typeof h.serverNow, 'number');
});

test('a whole round over sockets: votes, reveal with authors, scores, next round', () => {
  const ctx = setup();
  playToVoting(ctx);
  const answers = ctx.host.last('lfw:state').answers;
  ctx.phones.forEach(ph => {
    const own = ph.s.last('lfw:state').me.ownAnswerId;
    // everyone votes for the first answer that isn't theirs
    ph.s.send('lfw:vote', { answerId: answers.find(a => a.id !== own).id });
  });
  const r = ctx.host.last('lfw:state');
  assert.equal(r.phase, 'reveal');
  assert.ok(r.results.answers.every(a => a.authorName));
  assert.equal(r.leaderboard.reduce((n, p) => n + p.score, 0) > 0, true);
  ctx.host.send('lfw:advance');
  assert.equal(ctx.host.last('lfw:state').round, 2);
});

test('refused actions only notify the sender; duplicates are harmless', () => {
  const ctx = setup();
  playToVoting(ctx);
  const own = ctx.phones[0].s.last('lfw:state').me.ownAnswerId;
  ctx.phones[0].s.send('lfw:vote', { answerId: own });
  assert.equal(ctx.phones[0].s.last('lfw:notice').error, 'own-answer');
  assert.equal(ctx.phones[1].s.count('lfw:notice'), 0);
  const other = ctx.host.last('lfw:state').answers.find(a => a.id !== own).id;
  ctx.phones[0].s.send('lfw:vote', { answerId: other });
  ctx.phones[0].s.send('lfw:vote', { answerId: other });
  assert.equal(ctx.phones[0].s.count('lfw:notice'), 1, 'duplicate vote is silently ok');
});

test('malformed payloads never throw', () => {
  const ctx = setup();
  const s = ctx.phones[0].s;
  [undefined, null, 'x', 42, [], { items: 'no' }, { answers: null }].forEach(m => {
    ['lfw:responses', 'lfw:answer', 'lfw:vote', 'lfw:join', 'lfw:host-resume', 'lfw:configure', 'lfw:kick'].forEach(ev => {
      assert.doesNotThrow(() => s.send(ev, m));
      assert.doesNotThrow(() => ctx.host.send(ev, m));
    });
  });
});

test('disconnect hook updates presence and reconnect restores the seat', () => {
  const ctx = setup();
  const ph = ctx.phones[1];
  // simulate the socket dropping: the adapter registers a 'disconnect' handler through socket.on
  const dropped = ph.s; dropped.send('disconnect');
  const hostSees = () => ctx.host.last('lfw:state').players.find(p => p.id === ph.pid).connected;
  assert.equal(hostSees(), false);
  const again = fakeSocket(); ctx.srv.attach(again);
  again.send('lfw:join', { code: ctx.code, playerId: ph.pid, name: 'whatever' });
  assert.equal(again.last('lfw:joined').rejoined, true);
  assert.equal(again.last('lfw:joined').name, 'P2', 'original name kept');
  assert.equal(hostSees(), true);
});

test('mid-game reconnect gets the word bank back; a stranger cannot join mid-game', () => {
  const ctx = setup();
  ctx.host.send('lfw:start');
  ctx.phones.forEach(ph => ph.s.send('lfw:responses', { answers: TEXT }));
  const ph = ctx.phones[2];
  const before = bankOf(ph).map(b => b.word).join();
  ph.s.send('disconnect');
  const again = fakeSocket(); ctx.srv.attach(again);
  again.send('lfw:join', { code: ctx.code, playerId: ph.pid, name: 'P3' });
  assert.equal(again.last('lfw:state').me.bank.map(b => b.word).join(), before);
  const late = fakeSocket(); ctx.srv.attach(late);
  late.send('lfw:join', { code: ctx.code, playerId: 'phone-id-77', name: 'Late' });
  assert.equal(late.last('lfw:joinFailed').error, 'game-in-progress');
});

test('a player with two sockets stays online until both drop', () => {
  const ctx = setup();
  const ph = ctx.phones[0];
  const second = fakeSocket(); ctx.srv.attach(second);
  second.send('lfw:join', { code: ctx.code, playerId: ph.pid, name: 'P1' });
  ph.s.send('disconnect');
  assert.equal(ctx.host.last('lfw:state').players.find(p => p.id === ph.pid).connected, true);
  second.send('disconnect');
  assert.equal(ctx.host.last('lfw:state').players.find(p => p.id === ph.pid).connected, false);
});

test('the server timer advances phases and pushes the new state to everyone', () => {
  const ctx = setup();
  ctx.host.send('lfw:configure', { collectSecs: 30 });
  ctx.host.send('lfw:start');
  ctx.phones[0].s.send('lfw:responses', { answers: TEXT });   // one writer, so there are words to deal
  const before = ctx.phones[0].s.count('lfw:state');
  ctx.clock.t += 29000; ctx.srv.tick();
  assert.equal(ctx.host.last('lfw:state').phase, 'collecting');
  ctx.clock.t += 1500; ctx.srv.tick();
  assert.equal(ctx.host.last('lfw:state').phase, 'composing');
  assert.equal(ctx.phones[0].s.last('lfw:state').phase, 'composing');
  assert.ok(ctx.phones[0].s.count('lfw:state') > before);
  assert.ok(ctx.phones[0].s.last('lfw:state').me.bank.length >= 3);
  const n = ctx.phones[0].s.count('lfw:state');
  ctx.srv.tick();
  assert.equal(ctx.phones[0].s.count('lfw:state'), n, 'no spurious broadcast when nothing changed');
});

test('host can resume after a reload; the room survives the host being away', () => {
  const ctx = setup();
  ctx.host.send('disconnect');
  assert.equal(ctx.phones[0].s.last('lfw:state').hostConnected, false);
  const host2 = fakeSocket(); ctx.srv.attach(host2);
  host2.send('lfw:host-resume', { code: ctx.code });
  assert.equal(host2.last('lfw:hosted').code, ctx.code);
  assert.equal(host2.last('lfw:state').players.length, 3);
  assert.equal(ctx.phones[0].s.last('lfw:state').hostConnected, true);
  const host3 = fakeSocket(); ctx.srv.attach(host3);
  host3.send('lfw:host-resume', { code: 'NOPE' });
  assert.equal(host3.count('lfw:closed'), 1);
});

test('kick removes a lobby player; close ends the room for everyone', () => {
  const ctx = setup();
  ctx.host.send('lfw:kick', { id: ctx.phones[2].pid });
  assert.equal(ctx.host.last('lfw:state').players.length, 2);
  assert.equal(ctx.phones[2].s.count('lfw:closed'), 1);
  ctx.host.send('lfw:close');
  assert.equal(ctx.phones[0].s.count('lfw:closed'), 1);
  assert.equal(ctx.srv.registry.get(ctx.code), null);
  const late = fakeSocket(); ctx.srv.attach(late);
  late.send('lfw:join', { code: ctx.code, playerId: 'phone-id-5', name: 'Z' });
  assert.equal(late.last('lfw:joinFailed').error, 'no-such-room');
});

test('rooms are isolated from each other', () => {
  const a = setup();
  const hostB = fakeSocket(); a.srv.attach(hostB); hostB.send('lfw:host-create');
  const codeB = hostB.last('lfw:hosted').code;
  assert.notEqual(codeB, a.code);
  const phoneB = fakeSocket(); a.srv.attach(phoneB);
  phoneB.send('lfw:join', { code: codeB, playerId: 'phone-id-b1', name: 'Solo' });
  a.host.send('lfw:start');
  assert.equal(hostB.last('lfw:state').phase, 'lobby');
  assert.equal(phoneB.last('lfw:state').phase, 'lobby');
  assert.equal(hostB.last('lfw:state').players.length, 1);
});

test('rematch from game over needs no re-joining', () => {
  const ctx = setup();
  ctx.host.send('lfw:configure', { rounds: 1 });
  ctx.host.send('lfw:start');
  ctx.host.send('lfw:skip'); ctx.host.send('lfw:skip'); ctx.host.send('lfw:skip');   // -> reveal
  ctx.host.send('lfw:advance');
  assert.equal(ctx.host.last('lfw:state').phase, 'gameOver');
  ctx.host.send('lfw:rematch');
  assert.equal(ctx.host.last('lfw:state').phase, 'lobby');
  assert.equal(ctx.host.last('lfw:state').players.length, 3);
  ctx.host.send('lfw:start');
  assert.equal(ctx.host.last('lfw:state').phase, 'collecting');
});

test('host can restart a game in progress without anyone rejoining', () => {
  const ctx = setup();
  ctx.host.send('lfw:start');
  assert.equal(ctx.host.last('lfw:state').phase, 'collecting');
  ctx.phones[0].s.send('lfw:restart');                       // a phone may not
  assert.equal(ctx.host.last('lfw:state').phase, 'collecting');
  ctx.host.send('lfw:restart');
  assert.equal(ctx.host.last('lfw:state').phase, 'lobby');
  assert.equal(ctx.host.last('lfw:state').players.length, 3);
});

/* ================================================================ milestone 5: hardening */
test('flooding events is rate limited with one polite notice per second', () => {
  const ctx = setup();
  const s = ctx.phones[0].s;
  for (let i = 0; i < 200; i++) s.send('lfw:vote', { answerId: 'a1' });
  const slow = s.got.filter(g => g.ev === 'lfw:notice' && g.payload.error === 'slow-down');
  assert.equal(slow.length, 1);
  const wrong = s.got.filter(g => g.ev === 'lfw:notice' && g.payload.error === 'wrong-phase').length;
  assert.ok(wrong <= 30, 'only a burst got through: ' + wrong);
  ctx.clock.t += 2000;            // the bucket refills over time
  s.send('lfw:vote', { answerId: 'a1' });
  assert.ok(s.got.filter(g => g.ev === 'lfw:notice' && g.payload.error === 'wrong-phase').length > wrong);
});

test('guessing room codes locks the socket out for a few seconds', () => {
  const ctx = setup();
  const s = fakeSocket(); ctx.srv.attach(s);
  for (let i = 0; i < 8; i++) s.send('lfw:join', { code: 'Q' + 'ABC'.charAt(i % 3) + 'ZZ', playerId: 'guess-id-' + i, name: 'G' });
  s.send('lfw:join', { code: ctx.code, playerId: 'guess-id-ok', name: 'Real' });
  assert.equal(s.last('lfw:joinFailed').error, 'too-many-attempts');
  assert.equal(ctx.host.last('lfw:state').players.length, 3, 'nobody got in while locked');
  ctx.clock.t += 16000;
  s.send('lfw:join', { code: ctx.code, playerId: 'guess-id-ok', name: 'Real' });
  assert.equal(s.last('lfw:joined').name, 'Real');
});

test('a host socket asking twice for a room gets the same one (no leak)', () => {
  const ctx = setup();
  ctx.host.send('lfw:host-create');
  ctx.host.send('lfw:host-create');
  assert.equal(ctx.host.last('lfw:hosted').code, ctx.code);
  assert.equal(ctx.srv.registry.size, 1);
});

test('the room cap tells the host politely', () => {
  const clock = { t: 1 };
  const srv = makeLostForWordsServer({ content: CONTENT, now: () => clock.t, maxRooms: 2 });
  const hosts = [1, 2, 3].map(() => { const h = fakeSocket(); srv.attach(h); h.send('lfw:host-create'); return h; });
  assert.equal(hosts[2].last('lfw:notice').error, 'too-many-rooms');
  assert.equal(hosts[2].last('lfw:hosted'), null);
});

test('abandoned rooms (nobody connected for 30 minutes) are cleaned up; occupied ones are not', () => {
  const ctx = setup();
  const lone = fakeSocket(); ctx.srv.attach(lone); lone.send('lfw:host-create');
  const loneCode = lone.last('lfw:hosted').code;
  lone.send('disconnect');
  ctx.clock.t += 31 * 60 * 1000;
  ctx.srv.sweep();
  assert.equal(ctx.srv.registry.get(loneCode), null);
  assert.ok(ctx.srv.registry.get(ctx.code), 'a room with people connected survives');
});

test('a test phone URL (?p=, ?name=) style join works for several identities at once', () => {
  const ctx = setup();
  const extra = [4, 5].map(i => { const s = fakeSocket(); ctx.srv.attach(s); s.send('lfw:join', { code: ctx.code, playerId: 'tab-id-' + i, name: 'Tester ' + i }); return s; });
  assert.equal(ctx.host.last('lfw:state').players.length, 5);
  extra.forEach(s => assert.equal(s.last('lfw:joined').rejoined, false));
});
