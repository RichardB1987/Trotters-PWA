/*
 * Flip 7 - deterministic engine test.
 *
 *   node test-flip7-engine.js
 *
 * Loads the real server.js in a vm sandbox (express / http / https / socket.io stubbed) so it can
 * reach the pure `makeFlip7()` factory, then drives a scripted table through every rule that has
 * bitten us before: the exact 94-card deck, the scoring order, Second Chance, Freeze, Flip Three
 * (including nested actions and early stops), the mid-round reshuffle, the 200-point finish, the
 * tie-breaker round and the Rules-card pause. It prints "x/y checks passed" and exits non-zero on
 * any failure, so it stays useful after later edits.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;

/* ------------------------------------------------------------------ sandbox */
function fakeApp() {
  const app = function () {};
  app.use = function () {};
  app.get = function () {};
  return app;
}
function fakeExpress() {
  const app = fakeApp();
  fakeExpress.static = function () { return function () {}; };
  return app;
}
function fakeIo() {
  const io = {
    handlers: [],
    on(ev, fn) { if (ev === 'connection') io.handlers.push(fn); return io; },
    to() { return { emit() {} }; },
    emit() {},
    sockets: { sockets: new Map() }
  };
  return io;
}
function loadFactory() {
  const code = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8') +
    '\n;globalThis.__flip7Factory = makeFlip7;';
  const sandbox = {
    require(name) {
      if (name === 'express') return fakeExpress;
      if (name === 'http') return { createServer: () => ({ listen() {} }) };
      if (name === 'https') {
        return { request: () => ({ on() {}, end() {} }), Agent: function () {} };
      }
      if (name === 'socket.io') return () => fakeIo();
      return require(name);
    },
    console: { log() {}, error() {}, warn() {} },
    process: { env: { PORT: '0' }, version: process.version },
    __dirname: ROOT,
    __filename: path.join(ROOT, 'server.js'),
    setTimeout, clearTimeout, setInterval, clearInterval,
    module: { exports: {} },
    exports: {}
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'server.js' });
  return sandbox.__flip7Factory;
}

/* ------------------------------------------------------------------ harness */
let pass = 0;
const failures = [];
function ok(cond, label) {
  if (cond) { pass++; return true; }
  failures.push(label);
  return false;
}
function eq(got, want, label) {
  const same = JSON.stringify(got) === JSON.stringify(want);
  return ok(same, label + '  (got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want) + ')');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let socketSeq = 0;
function makeSocket() {
  const handlers = {};
  const sent = [];
  socketSeq++;
  return {
    id: 'socket-' + socketSeq,
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    emit(ev, payload) { sent.push({ ev: ev, payload: payload }); },
    fire(ev, payload) { (handlers[ev] || []).forEach((fn) => fn(payload)); },
    last(ev) {
      for (let i = sent.length - 1; i >= 0; i--) if (sent[i].ev === ev) return sent[i].payload;
      return null;
    },
    sent
  };
}

let uid = 5000;
const num = (v) => ({ id: ++uid, kind: 'number', value: v });
const add = (v) => ({ id: ++uid, kind: 'modifier', mod: 'add', value: v });
const dbl = () => ({ id: ++uid, kind: 'modifier', mod: 'x2', value: 2 });
const freezeCard = () => ({ id: ++uid, kind: 'action', action: 'freeze' });
const ftCard = () => ({ id: ++uid, kind: 'action', action: 'flipThree' });
const scCard = () => ({ id: ++uid, kind: 'action', action: 'second' });

function newTable(opts) {
  const factory = loadFactory();
  const engine = factory(Object.assign({ ftDelay: 1 }, opts || {}));
  const host = makeSocket();
  engine.attach(host);
  host.fire('flip7:host');
  const players = [];
  for (let i = 0; i < 8; i++) {
    const s = makeSocket();
    engine.attach(s);
    players.push(s);
  }
  return { engine, host, players };
}
function join(t, i, name) { t.players[i].fire('flip7:join', { playerId: 'id' + i, name: name }); }
function startTable(t, n) {
  for (let i = 0; i < (n || 3); i++) join(t, i, 'P' + i);
  t.host.fire('flip7:start');
}
// Reset the rows to a known, quiet turn so a test can script one action.
function quiet(S, turnIdx) {
  S.players.forEach((p) => {
    p.cards = []; p.numbers = [];
    p.stayed = false; p.busted = false; p.flip7 = false; p.hasSecond = false;
  });
  S.pending = null;
  S.ftStack = []; S.ftCtx = null;
  S.phase = 'turn';
  S.turnIdx = turnIdx || 0;
  S.draw = [];
  S.discard = [];
}

/* ------------------------------------------------------------------ tests */
async function run() {
  /* --- 1. the exact 94-card deck ------------------------------------- */
  {
    const t = newTable();
    const deck = t.engine._deck();
    const numbers = deck.filter((c) => c.kind === 'number');
    const mods = deck.filter((c) => c.kind === 'modifier');
    const acts = deck.filter((c) => c.kind === 'action');
    eq(deck.length, 94, 'deck: 94 cards in total');
    eq(numbers.length, 79, 'deck: 79 number cards');
    eq(mods.length, 6, 'deck: 6 score modifiers');
    eq(acts.length, 9, 'deck: 9 action cards');
    let countsOk = true;
    for (let v = 0; v <= 12; v++) {
      const want = v <= 1 ? 1 : v;
      const got = numbers.filter((c) => c.value === v).length;
      if (got !== want) countsOk = eq(got, want, 'deck: count of ' + v);
    }
    ok(countsOk, 'deck: 0 x1, 1 x1, 2 x2 ... 12 x12');
    eq(mods.map((c) => (c.mod === 'x2' ? 'x2' : '+' + c.value)).sort().join(','), '+10,+2,+4,+6,+8,x2', 'deck: +2 +4 +6 +8 +10 and x2');
    eq(acts.filter((c) => c.action === 'freeze').length, 3, 'deck: Freeze x3');
    eq(acts.filter((c) => c.action === 'flipThree').length, 3, 'deck: Flip Three x3');
    eq(acts.filter((c) => c.action === 'second').length, 3, 'deck: Second Chance x3');
    eq(new Set(deck.map((c) => c.id)).size, 94, 'deck: every card id is unique');
  }

  /* --- 2. scoring order ---------------------------------------------- */
  {
    const sc = newTable().engine._score;
    eq(sc({ cards: [num(3), num(4)] }), 7, 'score: numbers add up');
    eq(sc({ cards: [num(3), num(4), dbl()] }), 14, 'score: x2 doubles the number sum');
    eq(sc({ cards: [num(3), num(4), dbl(), add(4)] }), 18, 'score: x2 on numbers only, then +4');
    eq(sc({ cards: [num(3), add(10), dbl()] }), 16, 'score: (3 x2) + 10 = 16, never (3+10) x2');
    eq(sc({ cards: [dbl()] }), 0, 'score: x2 on its own is 0');
    eq(sc({ cards: [add(4)] }), 4, 'score: an additive modifier scores on its own');
    eq(sc({ cards: [num(0)] }), 0, 'score: the 0 card is worth 0');
    eq(sc({ cards: [num(3), num(4), dbl(), add(10)], busted: true }), 0, 'score: a bust is 0 even with modifiers');
    eq(sc({ cards: [num(0), num(1), num(2), num(3), num(4), num(5), num(6)], flip7: true }), 36, 'score: Flip 7 bonus is +15 after everything');
    eq(sc({ cards: [num(7), num(7), dbl()], flip7: true }), 43, 'score: the +15 is added after doubling, never doubled itself');
  }

  /* --- 3. a duplicate number busts ------------------------------------ */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0];
    p0.cards = [num(5), add(10)];
    p0.numbers = [5];
    t.engine._stackDraw([num(5)]);
    t.players[0].fire('flip7:hit');
    ok(p0.busted, 'bust: a second 5 busts the player');
    eq(p0.cards.filter((c) => c.kind === 'number').length, 1, 'bust: the duplicate never joins the row');
    eq(S.discard.length, 1, 'bust: the duplicate goes to the discard pile');
    const st = t.host.last('flip7:state');
    eq(st.players[0].roundScore, 0, 'bust: the live round score reads 0');
    ok(st.turnId !== 'id0', 'bust: the turn moves on');
  }
  /* --- 4. Second Chance saves the duplicate, once -------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0];
    p0.cards = [num(5), scCard()];
    p0.numbers = [5];
    p0.hasSecond = true;
    t.engine._stackDraw([num(5)]);
    t.players[0].fire('flip7:hit');
    ok(!p0.busted, 'second chance: the duplicate does not bust');
    eq(p0.cards.filter((c) => c.action === 'second').length, 0, 'second chance: the burned card leaves the row');
    ok(!p0.hasSecond, 'second chance: the flag is cleared');
    eq(p0.numbers.length, 1, 'second chance: only one 5 is in the row');
    eq(S.discard.length, 2, 'second chance: the card and the duplicate are both discarded');
    quiet(S, 0);
    S.players[0].cards = [num(5)];
    S.players[0].numbers = [5];
    t.engine._stackDraw([num(5)]);
    t.players[0].fire('flip7:hit');
    ok(S.players[0].busted, 'second chance: the next duplicate busts');
  }

  /* --- 5. Second Chance limit + pass-on ------------------------------ */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(1), scCard()];
    p0.numbers = [1];
    p0.hasSecond = true;
    t.engine._stackDraw([scCard()]);
    t.players[0].fire('flip7:hit');
    eq(S.phase, 'target', 'pass-on: the table waits for a target');
    eq(S.pending.kind, 'scPass', 'pass-on: it is a Second Chance pass');
    t.players[0].fire('flip7:target', { targetId: 'id0' });
    ok(!!S.pending, 'pass-on: you cannot keep the spare yourself');
    t.players[0].fire('flip7:target', { targetId: 'id1' });
    ok(p1.hasSecond, 'pass-on: the spare goes to another active player');
    eq(S.phase, 'turn', 'pass-on: the turn then carries on');
  }
  {
    const t = newTable();
    startTable(t, 2);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.hasSecond = true; p0.cards = [num(1), scCard()]; p0.numbers = [1];
    p1.hasSecond = true; p1.cards = [scCard()];
    const before = S.discard.length;
    t.engine._stackDraw([scCard()]);
    t.players[0].fire('flip7:hit');
    ok(!S.pending, 'pass-on: nobody can take it, so no picker opens');
    eq(S.discard.length, before + 1, 'pass-on: the spare is discarded');
    eq(p0.cards.filter((c) => c.action === 'second').length, 1, 'pass-on: the player keeps their own Second Chance');
  }

  /* --- 6. STAY banks the row ---------------------------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0];
    p0.cards = [num(9), add(4), dbl()];
    p0.numbers = [9];
    t.players[0].fire('flip7:stay');
    ok(p0.stayed, 'stay: the player banks and leaves the round');
    eq(p0.roundScore, 22, 'stay: (9 x2) + 4 = 22');
    eq(S.players[S.turnIdx].id, 'id1', 'stay: the turn passes to the next active player');
  }

  /* --- 7. Freeze forces a stay -------------------------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p1 = S.players[1];
    p1.cards = [num(6)]; p1.numbers = [6];
    t.engine._stackDraw([freezeCard()]);
    t.players[0].fire('flip7:hit');
    eq(S.phase, 'target', 'freeze: a target is asked for');
    eq(S.pending.action, 'freeze', 'freeze: it is a Freeze');
    t.players[0].fire('flip7:target', { targetId: 'id1' });
    ok(p1.stayed, 'freeze: the target has to stay');
    eq(p1.roundScore, 6, 'freeze: the target banks their row');
    eq(S.players[S.turnIdx].id, 'id2', 'freeze: the turn moves on from the Freezer');
  }
  {
    const t = newTable();
    startTable(t, 2);
    const S = t.engine._state();
    quiet(S, 0);
    S.players[1].stayed = true;
    S.players[0].cards = [num(3)]; S.players[0].numbers = [3];
    t.engine._stackDraw([freezeCard()]);
    t.players[0].fire('flip7:hit');
    ok(!S.pending, 'freeze: with one active player it auto-targets them');
    ok(S.players[0].stayed, 'freeze: the only active player is frozen');
    eq(S.phase, 'roundEnd', 'freeze: everyone is done, so the round ends');
  }
  /* --- 8. Flip 7 ends the round immediately (+15) -------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0];
    const six = [num(0), num(1), num(2), num(3), num(4), num(5)];
    p0.cards = six.slice();
    p0.numbers = [0, 1, 2, 3, 4, 5];
    S.players[1].cards = [num(8)]; S.players[1].numbers = [8];
    S.players[2].busted = true;
    t.engine._stackDraw([num(6)]);
    t.players[0].fire('flip7:hit');
    ok(p0.flip7, 'flip 7: seven different numbers (including the 0)');
    eq(S.phase, 'roundEnd', 'flip 7: the round ends at once for everyone');
    eq(p0.roundScore, 36, 'flip 7: 0+1+2+3+4+5+6 = 21, plus the +15 bonus');
    eq(S.players[1].roundScore, 8, 'flip 7: everyone else still scores their own cards');
    eq(S.players[2].roundScore, 0, 'flip 7: a busted player still scores 0');
    eq(S.roundResult.reason, 'flip7', 'flip 7: the result says why the round ended');
    eq(S.roundResult.flip7.pid, 'id0', 'flip 7: the bonus player is recorded');
  }

  /* --- 9. Flip Three draws three cards, one at a time ---------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(2)]; p0.numbers = [2];
    t.engine._stackDraw([ftCard()]);
    t.players[0].fire('flip7:hit');
    eq(S.phase, 'target', 'flip three: a target is asked for');
    t.engine._stackDraw([num(3), num(7), num(9)]);
    t.players[0].fire('flip7:target', { targetId: 'id1' });
    eq(S.phase, 'flipThree', 'flip three: the run is live');
    eq(S.ftStack.length, 1, 'flip three: one run on the stack');
    eq(S.ftStack[0].remaining, 3, 'flip three: three cards to go');
    await sleep(120);
    eq(p1.numbers.slice().sort((a, b) => a - b), [3, 7, 9], 'flip three: all three cards landed');
    eq(S.phase, 'turn', 'flip three: the turn then passes on');
    eq(S.players[S.turnIdx].id, 'id1', 'flip three: play continues to the left of the owner');
  }

  /* --- 10. Flip Three stops early on a bust -------------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(2)]; p0.numbers = [2];
    p1.cards = [num(7)]; p1.numbers = [7];
    t.engine._stackDraw([ftCard()]);
    t.players[0].fire('flip7:hit');
    t.engine._stackDraw([num(3), num(7), num(9)]);
    t.players[0].fire('flip7:target', { targetId: 'id1' });
    await sleep(120);
    ok(p1.busted, 'flip three: the run stops on the bust');
    eq(p1.numbers.slice().sort((a, b) => a - b), [3, 7], 'flip three: the third card was never drawn');
    eq(S.ftStack.length, 0, 'flip three: the run is cleared');
    eq(S.phase, 'turn', 'flip three: the bust passes the turn on');
    eq(S.draw.length, 1, 'flip three: one card is left undrawn');
  }

  /* --- 11. Flip Three stops early on Flip 7 -------------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(2)]; p0.numbers = [2];
    p1.cards = [num(0), num(1), num(2), num(3), num(4), num(5)];
    p1.numbers = [0, 1, 2, 3, 4, 5];
    t.engine._stackDraw([ftCard()]);
    t.players[0].fire('flip7:hit');
    t.engine._stackDraw([num(6), num(9), num(10)]);
    t.players[0].fire('flip7:target', { targetId: 'id1' });
    await sleep(120);
    ok(p1.flip7, 'flip three: a seventh number inside the run is a Flip 7');
    eq(S.phase, 'roundEnd', 'flip three: the Flip 7 ends the round at once');
    eq(S.draw.length, 2, 'flip three: the remaining flips are never drawn');
  }

  /* --- 12. Flip Three queues a nested Freeze until the 3 cards land --- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(2)]; p0.numbers = [2];
    p1.cards = [num(1)]; p1.numbers = [1];
    t.engine._stackDraw([ftCard()]);
    t.players[0].fire('flip7:hit');
    t.engine._stackDraw([num(4), freezeCard(), num(6)]);
    t.players[0].fire('flip7:target', { targetId: 'id1' });
    await sleep(120);
    eq(p1.numbers.slice().sort((a, b) => a - b), [1, 4, 6], 'flip three: the queued action still counts as one of the three');
    eq(S.phase, 'target', 'flip three: the queued Freeze now asks for a target');
    eq(S.pending.action, 'freeze', 'flip three: the queued card is the Freeze');
    eq(S.pending.resume, 'ft', 'flip three: the queue resumes the run afterwards');
    eq(S.pending.ownerId, 'id1', 'flip three: the player who drew it chooses');
    t.players[1].fire('flip7:target', { targetId: 'id2' });
    ok(S.players[2].stayed, 'flip three: the queued Freeze still plays on an active player');
    eq(S.phase, 'turn', 'flip three: the whole flow then finishes');
  }

  /* --- 13. A mid-round reshuffle never touches the table ------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(9), add(4)];
    p0.numbers = [9];
    p1.cards = [num(5)];
    p1.numbers = [5];
    S.draw = [];
    S.discard = [num(3), num(4), num(8)];
    const rowBefore = JSON.stringify(p0.cards) + JSON.stringify(p1.cards);
    t.players[0].fire('flip7:hit');
    eq(S.discard.length, 0, 'reshuffle: the discard pile is shuffled back in');
    eq(S.draw.length, 2, 'reshuffle: one of the three was drawn');
    eq(JSON.stringify(p0.cards.slice(0, 2)) + JSON.stringify(p1.cards), rowBefore, 'reshuffle: cards in front of players are untouched');
    eq(p0.numbers.length, 2, 'reshuffle: the drawn card joined the row');
  }
  /* --- 14. 200 points decides the game ------------------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0];
    p0.cards = [num(10)]; p0.numbers = [10]; p0.total = 195;
    S.players[1].cards = [num(3)]; S.players[1].numbers = [3];
    S.players[1].total = 120; S.players[1].stayed = true;
    S.players[2].total = 40; S.players[2].busted = true;
    t.players[0].fire('flip7:stay');
    eq(S.phase, 'roundEnd', '200: the round ends when everyone is done');
    eq(p0.total, 205, '200: the round score is added to the total');
    ok(S.roundResult.final, '200: one leader on 200+ decides the game');
    t.host.fire('flip7:nextRound');
    eq(S.phase, 'gameOver', '200: the champion screen follows');
    eq(S.champions, ['id0'], '200: the highest total wins');
  }

  /* --- 15. a 200+ tie plays another round ---------------------------- */
  {
    const t = newTable();
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(10)]; p0.numbers = [10]; p0.total = 195;
    p1.cards = [num(10)]; p1.numbers = [10]; p1.total = 195; p1.stayed = true;
    S.players[2].total = 10; S.players[2].busted = true;
    t.players[0].fire('flip7:stay');
    eq(p0.total, 205, 'tie: the first tied total is 205');
    eq(p1.total, 205, 'tie: the second tied total is 205');
    ok(S.roundResult.tieBreak, 'tie: a 200+ tie asks for another round');
    ok(!S.roundResult.final, 'tie: the game is not decided yet');
    const roundBefore = S.round;
    t.host.fire('flip7:nextRound');
    ok(S.phase !== 'gameOver', 'tie: a new round starts instead of the champion screen');
    eq(S.round, roundBefore + 1, 'tie: it is the extra tie-breaker round');
    // Resolve it so that one player is clearly ahead.
    quiet(S, 0);
    p0.cards = [num(12)]; p0.numbers = [12];
    p1.cards = [num(2)]; p1.numbers = [2]; p1.stayed = true;
    S.players[2].busted = true;
    t.players[0].fire('flip7:stay');
    eq(p0.total, 217, 'tie: the leader pulls ahead');
    ok(S.roundResult.final, 'tie: one leader now decides it');
    t.host.fire('flip7:nextRound');
    eq(S.phase, 'gameOver', 'tie: the game then ends');
    eq(S.champions, ['id0'], 'tie: the new leader is the champion');
  }
  /* --- 16. the Rules card freezes the turn timer --------------------- */
  {
    const t = newTable();
    join(t, 0, 'A');
    join(t, 1, 'B');
    t.host.fire('flip7:settings', { timer: 20 });
    t.host.fire('flip7:start');
    const S = t.engine._state();
    ok(S.timer.handle != null, 'pause: a 20s turn timer is armed when the timer is on');
    t.host.fire('flip7:pause');
    ok(S.rulesPaused, 'pause: the table freezes');
    ok(S.timer.handle == null, 'pause: the turn timeout is cleared');
    ok(S.rulesTurnRemaining > 0 && S.rulesTurnRemaining <= 20000, 'pause: the remaining ms are remembered');
    ok(t.host.last('flip7:state').paused, 'pause: the host state says paused');
    const phoneState = t.players[0].last('flip7:state');
    ok(phoneState && phoneState.paused === true, 'pause: the phones are told too');
    const idx = S.turnIdx;
    const before = S.players[idx].cards.length;
    t.players[idx].fire('flip7:hit');
    eq(S.players[idx].cards.length, before, 'pause: a hit is refused while paused');
    ok(!!t.players[idx].last('flip7:notice'), 'pause: the phone is told why');
    await sleep(140);
    eq(S.turnIdx, idx, 'pause: the turn cannot expire while paused');
    ok(S.players[idx].stayed === false, 'pause: nobody is forced to stay');
    t.host.fire('flip7:unpause');
    ok(!S.rulesPaused, 'pause: the table unfreezes');
    ok(S.timer.handle != null, 'pause: the timer re-arms from the remembered time');
    eq(S.rulesTurnRemaining, null, 'pause: the remembered time is cleared');
    t.host.fire('flip7:reset');
  }

  /* --- 17. a lobby pause is a no-op ---------------------------------- */
  {
    const t = newTable();
    join(t, 0, 'A');
    join(t, 1, 'B');
    t.host.fire('flip7:pause');
    const S = t.engine._state();
    ok(!S.rulesPaused, 'pause: reading the rules in the lobby changes nothing');
    eq(S.phase, 'lobby', 'pause: the lobby stays the lobby');
    eq(S.players.length, 2, 'pause: the roster is untouched');
  }

  /* --- 18. the pause also freezes a running Flip Three --------------- */
  {
    const t = newTable({ ftDelay: 80 });
    startTable(t, 3);
    const S = t.engine._state();
    quiet(S, 0);
    const p0 = S.players[0], p1 = S.players[1];
    p0.cards = [num(2)]; p0.numbers = [2];
    t.engine._stackDraw([ftCard()]);
    t.players[0].fire('flip7:hit');
    t.engine._stackDraw([num(3), num(4), num(5)]);
    t.players[0].fire('flip7:target', { targetId: 'id1' });
    eq(S.phase, 'flipThree', 'pause: the Flip Three is running');
    t.host.fire('flip7:pause');
    ok(S.ftHandle == null, 'pause: the Flip Three step timeout is cleared');
    ok(S.rulesFtRemaining > 0, 'pause: the step time is remembered');
    await sleep(200);
    eq(p1.cards.length, 0, 'pause: no card lands while the rules are open');
    t.host.fire('flip7:unpause');
    await sleep(600);
    eq(p1.cards.length, 3, 'pause: the Flip Three resumes and finishes afterwards');
    eq(S.phase, 'turn', 'pause: play then carries on');
  }

  /* --- 19. the deal moves one seat to the left each round ------------ */
  {
    const t = newTable();
    startTable(t, 4);
    const S = t.engine._state();
    const roundBefore = S.round;
    const dealer0 = S.dealerIdx;
    quiet(S, 0);
    S.players[0].cards = [num(3)]; S.players[0].numbers = [3];
    for (let i = 1; i < S.players.length; i++) S.players[i].busted = true;
    t.players[0].fire('flip7:stay');
    eq(S.phase, 'roundEnd', 'dealer: the round ends');
    t.host.fire('flip7:nextRound');
    eq(S.round, roundBefore + 1, 'dealer: a new round starts');
    eq(S.dealerIdx, (dealer0 + 1) % 4, 'dealer: the deal moves one seat to the left');
  }
}

/* ------------------------------------------------------------------ runner */
run().then(() => {
  const total = pass + failures.length;
  if (failures.length) {
    console.log('Flip 7 engine: ' + pass + '/' + total + ' checks passed, ' + failures.length + ' FAILED.');
    failures.forEach((f) => console.log('  FAIL  ' + f));
    process.exit(1);
  }
  console.log('Flip 7 engine: ' + pass + '/' + total + ' checks passed.');
  process.exit(0);
}).catch((err) => {
  console.error('Flip 7 engine: the harness threw -', err && err.stack ? err.stack : err);
  process.exit(1);
});
