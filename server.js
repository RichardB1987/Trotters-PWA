const express = require('express');
const http = require('http');
const https = require('https');
const url = require('url');

const app = express();
const PORT = process.env.PORT || 3000;

// Serve all static assets from the 'public' folder
app.use(express.static('public'));

// Root route handler - automatically serves your main dashboard
app.get('/', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// Robust Stream Proxy Endpoint (Clean audio stream without tick-tocking metadata)
app.get('/proxy-stream', (req, res) => {
    const targetUrl = req.query.url;
    if (!targetUrl) {
        return res.status(400).send('Missing "url" query parameter.');
    }

    try {
        const parsedUrl = new URL(targetUrl);
        const client = parsedUrl.protocol === 'https:' ? https : http;

        const proxyReq = client.request(targetUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': '*/*'
            },
            agent: new client.Agent({ keepAlive: true })
        }, (proxyRes) => {
            if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
                let redirectUrl = proxyRes.headers.location;
                if (redirectUrl.startsWith('/')) {
                    redirectUrl = `${parsedUrl.protocol}//${parsedUrl.host}${redirectUrl}`;
                }
                return res.redirect(`/proxy-stream?url=${encodeURIComponent(redirectUrl)}&_t=${Date.now()}`);
            }

            res.writeHead(proxyRes.statusCode, {
                'Content-Type': proxyRes.headers['content-type'] || 'audio/mpeg',
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*'
            });

            proxyRes.pipe(res);
        });

        proxyReq.on('error', (err) => {
            console.error('Proxy stream error:', err.message);
            if (!res.headersSent) {
                res.status(500).send('Proxy error streaming audio.');
            }
        });

        req.on('close', () => {
            proxyReq.destroy();
        });

        proxyReq.end();
    } catch (err) {
        console.error('Invalid proxy URL:', err.message);
        res.status(400).send('Invalid URL format.');
    }
});

const server = http.createServer(app);
const io = require('socket.io')(server);

// ...
// ...

io.on('connection', (socket) => {
  socket.on('join-game', (playerName) => {
    socket.playerName = playerName;
    socket.join('game');
    io.to('game').emit('player-joined', { name: playerName, id: socket.id });
  });
  socket.on('buzz', () => {
    console.log(`Buzz received from ${socket.playerName}`);
    io.to('game').emit('buzzed', { name: socket.playerName, id: socket.id });
  });
});

// ---- F*CK: THE GAME lobby roster (room 'fck') ----
// A second, self-contained connection handler, so the Countdown events above are untouched.
// The server only keeps the live lobby list (so a "clear lobby" really wipes server state)
// and relays messages; the host page owns the game itself.
const fckRoom = 'fck';
let fckPlayers = []; // { id, name, source: 'phone' | 'host' }
const fckRoster = () => fckPlayers.map((p) => ({ id: p.id, name: p.name, source: p.source }));
const fckEmitRoster = () => io.to(fckRoom).emit('fck:roster', fckRoster());

io.on('connection', (socket) => {
  // The 15.6" host display registers here and gets the current lobby back.
  socket.on('fck:host', () => {
    socket.fckRole = 'host';
    socket.join(fckRoom);
    socket.emit('fck:roster', fckRoster());
  });

  // A phone used purely as the shared table flipper (a big FLIP / SLAP pad, no name)
  // still needs the host's live state, so it can sit in the room as a watcher without
  // ever appearing in the player roster.
  socket.on('fck:watch', () => {
    if (!socket.fckRole) socket.fckRole = 'flipper';
    socket.join(fckRoom);
  });

  // A phone joins the lobby with a name (the socket id becomes the player id).
  socket.on('fck:join', (name) => {
    const nm = String(name || '').trim().slice(0, 20) || 'Player';
    const existing = fckPlayers.find((p) => p.id === socket.id);
    if (existing) existing.name = nm;
    else fckPlayers.push({ id: socket.id, name: nm, source: 'phone' });
    socket.fckRole = 'phone';
    socket.join(fckRoom);
    fckEmitRoster();
  });

  // The host can add a player straight on the touchscreen. The updated roster goes straight
  // back to the adder (so its own screen updates immediately, with no round-trip wait) and is
  // broadcast to everyone else in the room.
  socket.on('fck:add', (name) => {
    const nm = String(name || '').trim().slice(0, 20) || 'Player';
    socket.join(fckRoom);
    fckPlayers.push({ id: 'screen-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), name: nm, source: 'host' });
    socket.emit('fck:roster', fckRoster());
    socket.to(fckRoom).emit('fck:roster', fckRoster());
  });

  // Remove a player (the x button); the matching phone is told so it can show "removed".
  socket.on('fck:remove', (id) => {
    fckPlayers = fckPlayers.filter((p) => p.id !== id);
    io.to(fckRoom).emit('fck:removed', { id });
    fckEmitRoster();
  });

  // Clean lobby reset: wipe every name on the server, then tell the host and the phones.
  socket.on('fck:reset', () => {
    fckPlayers = [];
    io.to(fckRoom).emit('fck:reset');
    fckEmitRoster();
  });

  // Game traffic is relayed, never interpreted: the host owns the game state.
  socket.on('fck:started', (payload) => socket.to(fckRoom).emit('fck:started', payload || {}));
  socket.on('fck:action', (payload) => socket.to(fckRoom).emit('fck:action', payload || {}));
  socket.on('fck:state', (payload) => socket.to(fckRoom).emit('fck:state', payload || {}));

  // A phone that drops out leaves the lobby automatically.
  socket.on('disconnect', () => {
    if (socket.fckRole !== 'phone') return;
    const before = fckPlayers.length;
    fckPlayers = fckPlayers.filter((p) => p.id !== socket.id);
    if (fckPlayers.length !== before) fckEmitRoster();
  });
});


// ---- CRACK LIST ENGINE BEGIN ----
// Crack List: a server-authoritative card game in its own Socket.IO room ('crack').
// The server owns the decks, every hand, the turn order and the turn timer. Each phone is only
// ever sent ITS OWN hand (never another player's cards) plus the shared table state, and a phone
// that reloads or locks rebinds to the same hand through its persistent playerId.
// This is purely additive: the Countdown and F*CK handlers are untouched.
function makeCrackList(redCards) {
  const TOTAL_ROUNDS = 3;
  const HAND_SIZE = 8;
  const MAX_PLAYERS = 8;
  const LAST_CARD_MS = 4000;
  const PEN = { F: 1, G: 1, L: 1, N: 1, J: 2, K: 2, V: 2, W: 2, Q: 3, X: 3, Y: 3, Z: 3 };
  const EASY = 'ABCDEHIMOPRSTU'.split('');
  const conns = new Map(); // socket.id -> { socket, role: 'host' | 'player', pid }

  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  };

  // 80 blue cards: 60 letters + 20 actions (4 each of Stop, Reverse, Swap, Joker, Crack List).
  function buildBlueDeck() {
    const cards = [];
    let id = 1;
    const addLetter = (L, n) => { for (let i = 0; i < n; i++) cards.push({ id: id++, type: 'letter', letter: L }); };
    EASY.forEach((L) => addLetter(L, 3));
    'FGLN'.split('').forEach((L) => addLetter(L, 2));
    'JKVWQXYZ'.split('').forEach((L) => addLetter(L, 1));
    addLetter('A', 1);
    addLetter('E', 1);
    ['stop', 'reverse', 'swap', 'joker', 'crack'].forEach((a) => {
      for (let i = 0; i < 4; i++) cards.push({ id: id++, type: 'action', action: a });
    });
    return cards;
  }

  // A plain copy of a card, without any Joker letter that was declared on it.
  const plain = (c) => (c.type === 'letter' ? { id: c.id, type: 'letter', letter: c.letter } : { id: c.id, type: 'action', action: c.action });
  const cardView = (c) => {
    if (!c) return null;
    const v = { id: c.id, type: c.type };
    if (c.type === 'letter') { v.letter = c.letter; v.pen = PEN[c.letter] || 0; }
    else {
      v.action = c.action;
      if (c.as) { v.as = c.as; v.pen = PEN[c.as] || 0; }
    }
    return v;
  };

  function newState(keepSettings) {
    return {
      phase: 'lobby',   // lobby | pickCategory | play | penalty | swap | challenge | lastCard | roundWin | gameOver
      settings: keepSettings || { timer: 20 },
      players: [],
      round: 0,
      direction: 1,
      turnIdx: 0,
      draw: [],
      discard: [],
      redDeck: [],
      redUsed: [],
      red: null,        // { id, cats[3], activeIdx|null }
      lastPlay: null,   // { pid, card, dealt:[{pid,cards}], challenged } - the latest challengeable play
      pending: null,
      roundWin: null,
      champions: null,
      timer: { handle: null, deadline: null, remaining: null, total: 0 },
      winHandle: null,
      winDeadline: null,
      rulesPaused: false,        // true while the host has the Rules card open mid-game
      rulesTurnRemaining: null,  // ms left on the turn timer when it was paused for the rules
      rulesWinRemaining: null,   // ms left on the last-card win beat when it was paused for the rules
      seq: 0
    };
  }
  let S = newState();

  const byId = (id) => S.players.find((p) => p.id === id) || null;
  const cur = () => S.players[S.turnIdx] || null;

  function emitAll(ev, payload) {
    conns.forEach((c) => { try { c.socket.emit(ev, payload); } catch (e) { /* ignore */ } });
  }
  function toast(kind, text, extra) {
    S.seq++;
    emitAll('crack:toast', Object.assign({ kind: kind, text: text, seq: S.seq }, extra || {}));
  }

  /* ---------------- timers ---------------- */
  function clearTurnTimer() {
    if (S.timer.handle) clearTimeout(S.timer.handle);
    S.timer.handle = null; S.timer.deadline = null; S.timer.remaining = null;
  }
  function clearWinTimer() {
    if (S.winHandle) clearTimeout(S.winHandle);
    S.winHandle = null; S.winDeadline = null;
  }
  function clearTimers() { clearTurnTimer(); clearWinTimer(); }
  function armTurnTimer(ms) {
    if (S.timer.handle) clearTimeout(S.timer.handle);
    S.timer.remaining = null;
    S.timer.deadline = Date.now() + ms;
    S.timer.handle = setTimeout(onTimeout, ms);
  }
  function pauseTurnTimer() {
    if (!S.timer.handle) return;
    S.timer.remaining = Math.max(0, S.timer.deadline - Date.now());
    clearTimeout(S.timer.handle);
    S.timer.handle = null; S.timer.deadline = null;
  }
  function resumeTurnTimer() {
    if (S.settings.timer > 0 && S.timer.remaining != null) armTurnTimer(Math.max(500, S.timer.remaining));
  }

  /* ---------------- rules-card pause ----------------
     Opening the Rules card during a live game freezes the clock without expiring the turn: remember
     exactly how long was left on the turn timer (and, during a last-card beat, the win timer), stop
     both timeouts, and only count down again once the host closes the rules. A lobby pause is a
     no-op, so viewing the rules in the lobby can never start or alter the lobby state. */
  function pauseForRules() {
    if (S.rulesPaused) return;
    if (S.phase === 'lobby' || S.phase === 'roundWin' || S.phase === 'gameOver') return;
    S.rulesPaused = true;
    S.rulesTurnRemaining = null;
    S.rulesWinRemaining = null;
    if (S.timer.handle) {
      S.rulesTurnRemaining = Math.max(0, S.timer.deadline - Date.now());
      pauseTurnTimer();          // stops the timeout, keeps S.timer.remaining for the report
    }
    if (S.winHandle) {
      S.rulesWinRemaining = Math.max(0, (S.winDeadline || 0) - Date.now());
      clearWinTimer();
    }
  }
  function resumeForRules() {
    if (!S.rulesPaused) return;
    S.rulesPaused = false;
    const tr = S.rulesTurnRemaining, wr = S.rulesWinRemaining;
    S.rulesTurnRemaining = null; S.rulesWinRemaining = null;
    if (tr != null && S.phase === 'play') armTurnTimer(Math.max(500, tr));
    if (wr != null && S.phase === 'lastCard') {
      const ms = Math.max(500, wr);
      S.winDeadline = Date.now() + ms;
      S.winHandle = setTimeout(() => {
        S.winHandle = null; S.winDeadline = null;
        if (S.phase === 'lastCard') {
          const p = S.pending && byId(S.pending.pid);
          if (p) { winRound(p); broadcast(); }
        }
      }, ms);
    }
  }
  function timerView() {
    const T = S.timer;
    if (T.handle) return { total: T.total, remainingMs: Math.max(0, T.deadline - Date.now()), running: true };
    if (T.remaining != null) return { total: T.total, remainingMs: T.remaining, running: false };
    return { total: T.total, remainingMs: null, running: false };
  }

  /* ---------------- deck helpers ---------------- */
  function refill() {
    if (S.discard.length > 1) {
      const top = S.discard.pop();
      S.draw = shuffle(S.discard.map(plain));
      S.discard = [top];
    }
  }
  function drawCards(k) {
    const out = [];
    for (let i = 0; i < k; i++) {
      if (!S.draw.length) refill();
      if (!S.draw.length) break;
      out.push(S.draw.pop());
    }
    return out;
  }
  function flipRed() {
    if (S.red) S.redUsed.push({ id: S.red.id, cats: S.red.cats });
    if (!S.redDeck.length) { S.redDeck = shuffle(S.redUsed); S.redUsed = []; }
    const c = S.redDeck.pop();
    S.red = c ? { id: c.id, cats: c.cats, activeIdx: null } : null;
  }
  function removeFromHand(p, cardId) {
    const i = p.hand.findIndex((c) => c.id === cardId);
    return i < 0 ? null : p.hand.splice(i, 1)[0];
  }

  /* ---------------- turn flow ---------------- */
  function advance(steps) {
    const n = S.players.length;
    S.turnIdx = (((S.turnIdx + S.direction * steps) % n) + n) % n;
  }
  function startTurn() {
    S.phase = 'play';
    S.pending = null;
    clearTurnTimer();
    if (S.settings.timer > 0) {
      S.timer.total = S.settings.timer * 1000;
      armTurnTimer(S.timer.total);
    } else {
      S.timer.total = 0;
    }
  }
  function onTimeout() {
    S.timer.handle = null;
    if (S.rulesPaused) return;               // frozen while the Rules card is open - never expire a paused turn
    if (S.phase !== 'play') return;
    const p = cur();
    if (!p) return;
    p.hand.push.apply(p.hand, drawCards(1));
    S.lastPlay = null;
    // A distinct 'timesup' kind (not 'timeout', which the host penalty button also uses) so the host
    // screen can play its single guarded end-of-turn cue exactly once when the turn really expires.
    toast('timesup', p.name + ' ran out of time and draws 1 card!', { pid: p.id });
    advance(1);
    startTurn();
    broadcast();
  }

  function startRound(starterIdx) {
    S.round++;
    S.direction = 1;
    clearTimers();
    S.lastPlay = null;
    S.roundWin = null;
    S.draw = shuffle(buildBlueDeck());
    S.discard = [];
    S.players.forEach((p) => { p.hand = []; });
    for (let i = 0; i < HAND_SIZE; i++) S.players.forEach((p) => { p.hand.push(S.draw.pop()); });
    S.turnIdx = starterIdx;
    flipRed();
    S.phase = 'pickCategory';
    S.pending = { kind: 'start', chooserId: cur().id };
    toast('round', 'ROUND ' + S.round + ' / ' + TOTAL_ROUNDS + ' - ' + cur().name + ' picks the category!');
  }

  function winRound(p) {
    clearTimers();
    const red = S.red;
    const idx = red && red.activeIdx != null ? red.activeIdx : 0;
    if (red) p.trophies.push({ id: red.id, cats: red.cats, idx: idx });
    p.wins++;
    const cat = red ? red.cats[idx] : { text: '', level: 1 };
    S.roundWin = { pid: p.id, name: p.name, round: S.round, catText: cat.text, catLevel: cat.level, final: S.round >= TOTAL_ROUNDS };
    S.red = null;
    S.lastPlay = null;
    S.pending = null;
    S.phase = 'roundWin';
    toast('roundwin', p.name.toUpperCase() + ' WINS ROUND ' + S.round + ' - Claimed: ' + cat.text, { pid: p.id });
  }

  function enterLastCard(p) {
    clearTurnTimer();
    clearWinTimer();
    S.phase = 'lastCard';
    S.pending = { kind: 'lastCard', pid: p.id };
    S.winDeadline = Date.now() + LAST_CARD_MS;
    S.winHandle = setTimeout(() => {
      S.winHandle = null; S.winDeadline = null;
      if (S.phase === 'lastCard') { winRound(p); broadcast(); }
    }, LAST_CARD_MS);
    toast('lastcard', p.name + ' is out of cards - last chance to challenge!', { pid: p.id });
  }

  // Called once a play (and any penalty dealing) is finished. An empty hand wins the round; a
  // letter / Joker that emptied the hand first opens a short window in which it can be challenged.
  function finishTurn(p, steps) {
    if (p.hand.length === 0) {
      if (S.lastPlay && S.lastPlay.pid === p.id && !S.lastPlay.challenged) enterLastCard(p);
      else winRound(p);
      return;
    }
    advance(steps || 1);
    startTurn();
  }

  function champions() {
    const best = Math.max.apply(null, S.players.map((p) => p.wins));
    return S.players.filter((p) => p.wins === best).map((p) => p.id);
  }

  /* ---------------- player actions ---------------- */
  function fail(pid, text) {
    conns.forEach((c) => { if (c.pid === pid) { try { c.socket.emit('crack:notice', { text: text }); } catch (e) { /* ignore */ } } });
  }

  function playCard(pid, msg) {
    if (S.rulesPaused) return fail(pid, 'The game is paused - the host is showing the rules.');
    const p = cur();
    if (S.phase !== 'play' || !p || p.id !== pid) return fail(pid, 'It is not your turn.');
    const card = p.hand.find((c) => c.id === msg.cardId);
    if (!card) return fail(pid, 'That card is not in your hand.');
    const lastCard = p.hand.length === 1;
    const isAction = card.type === 'action';
    const act = isAction ? card.action : null;

    if (act === 'crack' && lastCard) return fail(pid, 'You cannot win the round with a Crack List card!');
    if (act === 'joker' && !/^[A-Z]$/.test(String(msg.as || ''))) return fail(pid, 'Pick a letter for your Joker.');

    let swapMode = null, target = null, giveCard = null;
    if (act === 'swap') {
      target = byId(msg.targetId);
      if (!target || target.id === p.id) return fail(pid, 'Pick another player to swap with.');
      swapMode = lastCard ? 'hand' : (msg.mode === 'hand' ? 'hand' : 'card');
      if (swapMode === 'card') {
        giveCard = p.hand.find((c) => c.id === msg.giveCardId && c.id !== card.id);
        if (!giveCard) return fail(pid, 'Pick one of your cards to hand over.');
      }
    }

    removeFromHand(p, card.id);
    clearTurnTimer();
    const played = plain(card);
    if (act === 'joker') played.as = String(msg.as);
    S.discard.push(played);

    if (!isAction || act === 'joker') {
      // Letter or Joker: it may be challenged, and a hard letter owes penalty cards.
      const letter = act === 'joker' ? played.as : card.letter;
      S.lastPlay = { pid: p.id, card: played, dealt: [], challenged: false };
      if (act === 'joker') toast('joker', p.name + ' plays a JOKER as ' + letter + '!', { pid: p.id });
      const owed = PEN[letter] || 0;
      if (owed > 0) {
        S.phase = 'penalty';
        S.pending = { kind: 'penalty', pid: p.id, owed: owed };
        return;
      }
      return finishTurn(p, 1);
    }

    S.lastPlay = null;
    if (act === 'stop') {
      const n = S.players.length;
      const skipped = S.players[(((S.turnIdx + S.direction) % n) + n) % n];
      toast('stop', 'STOP! ' + skipped.name + ' misses a turn.', { pid: skipped.id });
      return finishTurn(p, 2);
    }
    if (act === 'reverse') {
      S.direction = -S.direction;
      toast('reverse', 'REVERSE! Play now goes ' + (S.direction === 1 ? 'clockwise' : 'anti-clockwise') + '.');
      return finishTurn(p, S.players.length === 2 ? 2 : 1);
    }
    if (act === 'swap') {
      if (swapMode === 'hand') {
        const mine = p.hand; p.hand = target.hand; target.hand = mine;
        if (target.hand.length === 0) {
          toast('swap', p.name + ' swaps hands with ' + target.name + ' - and hands them the win!', { pid: target.id });
          return winRound(target);
        }
        toast('swap', p.name + ' swaps their whole hand with ' + target.name + '!', { pid: p.id });
      } else {
        const gi = p.hand.findIndex((c) => c.id === giveCard.id);
        const ti = Math.floor(Math.random() * target.hand.length);
        const got = target.hand.splice(ti, 1)[0];
        p.hand.splice(gi, 1);
        target.hand.push(giveCard);
        p.hand.push(got);
        toast('swap', p.name + ' swaps a card with ' + target.name + '!', { pid: p.id });
      }
      return finishTurn(p, 1);
    }
    if (act === 'crack') {
      toast('crack', p.name + ' plays CRACK LIST - a new category card!', { pid: p.id });
      flipRed();
      S.phase = 'pickCategory';
      S.pending = { kind: 'crack', chooserId: p.id };
      return;
    }
  }

  function pickCategory(pid, idx, isHost) {
    if (S.rulesPaused) { if (!isHost && pid) fail(pid, 'The game is paused - the host is showing the rules.'); return; }
    if (S.phase !== 'pickCategory' || !S.red || !S.pending) return;
    if (!isHost && pid !== S.pending.chooserId) return fail(pid, 'It is not your pick.');
    idx = Number(idx);
    if (!(idx === 0 || idx === 1 || idx === 2)) return;
    S.red.activeIdx = idx;
    const kind = S.pending.kind, chooser = byId(S.pending.chooserId);
    S.pending = null;
    toast('category', 'Category: ' + S.red.cats[idx].text);
    if (kind === 'crack' && chooser) return finishTurn(chooser, 1);
    if (kind === 'flip') {
      S.phase = 'play';
      if (S.timer.remaining != null) resumeTurnTimer(); else startTurn();
      return;
    }
    startTurn();
  }

  function dealPenalty(pid, alloc) {
    if (S.rulesPaused) return fail(pid, 'The game is paused - the host is showing the rules.');
    if (S.phase !== 'penalty' || !S.pending || S.pending.pid !== pid) return;
    const p = byId(pid);
    alloc = alloc || {};
    let total = 0;
    const list = [];
    for (const k of Object.keys(alloc)) {
      const n = Number(alloc[k]);
      if (!n) continue;
      if (!Number.isInteger(n) || n < 0 || k === pid || !byId(k)) return fail(pid, 'That deal is not valid.');
      total += n;
      list.push([k, n]);
    }
    if (total !== S.pending.owed) return fail(pid, 'Deal exactly ' + S.pending.owed + ' card' + (S.pending.owed === 1 ? '' : 's') + '.');
    const bits = [];
    list.forEach((pair) => {
      const q = byId(pair[0]);
      const cards = drawCards(pair[1]);
      q.hand.push.apply(q.hand, cards);
      if (S.lastPlay) S.lastPlay.dealt.push({ pid: q.id, ids: cards.map((c) => c.id) });
      bits.push('+' + pair[1] + ' to ' + q.name);
    });
    toast('penalty', p.name + ' dealt ' + bits.join(', ') + '!', { pid: p.id, deals: list.map((x) => ({ pid: x[0], n: x[1] })) });
    S.pending = null;
    finishTurn(p, 1);
  }

  /* ---------------- challenge ---------------- */
  function challenge(pid) {
    if (S.rulesPaused) return fail(pid, 'The game is paused - the host is showing the rules.');
    const lp = S.lastPlay;
    if (!lp || lp.challenged || lp.pid === pid) return;
    if (S.phase !== 'play' && S.phase !== 'lastCard') return;
    const challenger = byId(pid), accused = byId(lp.pid);
    if (!challenger || !accused) return;
    const prev = S.phase;
    if (prev === 'play') pauseTurnTimer();
    clearWinTimer();
    S.phase = 'challenge';
    S.pending = { kind: 'challenge', challengerId: pid, accusedId: accused.id, prev: prev };
    toast('challenge', 'CHALLENGE! ' + challenger.name + ' challenges ' + accused.name + '!', { pid: pid, accusedId: accused.id });
  }
  function resolveChallenge(reject) {
    if (S.phase !== 'challenge' || !S.pending) return;
    const pend = S.pending, lp = S.lastPlay;
    const accused = byId(pend.accusedId);
    S.pending = null;
    if (!reject) {
      toast('accept', 'Answer accepted - play continues.');
      if (lp) lp.challenged = true;
      S.lastPlay = null;
      if (pend.prev === 'lastCard') { winRound(accused); return; }
      S.phase = 'play';
      resumeTurnTimer();
      return;
    }
    // Reject: the bad card goes back to the player, every penalty it dealt is undone, and they draw 1.
    if (lp && accused) {
      const top = S.discard[S.discard.length - 1];
      if (top && top.id === lp.card.id) S.discard.pop();
      accused.hand.push(plain(lp.card));
      (lp.dealt || []).forEach((d) => {
        const q = byId(d.pid);
        if (!q) return;
        d.ids.forEach((cid) => { const c = removeFromHand(q, cid); if (c) S.draw.push(c); });
      });
    }
    if (accused) accused.hand.push.apply(accused.hand, drawCards(1));
    S.lastPlay = null;
    toast('reject', 'Rejected! ' + (accused ? accused.name : 'The player') + ' takes the card back and draws 1.', { pid: accused ? accused.id : null });
    if (pend.prev === 'lastCard') advance(1);
    startTurn();
  }

  /* ---------------- host tools ---------------- */
  function startGame() {
    if (S.phase !== 'lobby' || S.players.length < 2) return;
    S.players.forEach((p) => { p.trophies = []; p.wins = 0; });
    S.round = 0;
    S.redDeck = shuffle(redCards.map((c) => ({ id: c.id, cats: c.cats })));
    S.redUsed = [];
    S.red = null;
    S.champions = null;
    startRound(Math.floor(Math.random() * S.players.length));
  }
  function nextRound() {
    if (S.phase !== 'roundWin' || !S.roundWin) return;
    if (S.roundWin.final) {
      S.champions = champions();
      S.phase = 'gameOver';
      toast('champion', 'We have a champion!');
      return;
    }
    const idx = S.players.findIndex((p) => p.id === S.roundWin.pid);
    startRound(idx < 0 ? 0 : idx);
  }
  function flipNew() {
    if (S.rulesPaused || S.phase !== 'play') return;
    pauseTurnTimer();
    flipRed();
    S.phase = 'pickCategory';
    S.pending = { kind: 'flip', chooserId: cur().id };
    toast('crack', 'A fresh category card is flipped!');
  }
  function hostPenalty() {
    if (S.rulesPaused || S.phase !== 'play') return;
    const p = cur();
    p.hand.push.apply(p.hand, drawCards(1));
    S.lastPlay = null;
    toast('timeout', p.name + ' takes a penalty card.', { pid: p.id });
    advance(1);
    startTurn();
  }
  function hostSkip() {
    if (S.rulesPaused || S.phase !== 'play') return;
    const p = cur();
    S.lastPlay = null;
    toast('stop', p.name + "'s turn is skipped.", { pid: p.id });
    advance(1);
    startTurn();
  }
  // Play Again: back to the lobby with the same players (hands and trophies cleared).
  function playAgain() {
    if (S.phase !== 'gameOver') return;
    clearTimers();
    const keep = S.players; const set = S.settings;
    S = newState(set);
    keep.forEach((p) => { p.hand = []; p.trophies = []; p.wins = 0; });
    S.players = keep;
  }
  function resetAll() {
    clearTimers();
    const keep = S.settings;
    S = newState(keep);
    emitAll('crack:reset', {});
    conns.forEach((c) => { if (c.role === 'player') c.pid = null; });
  }

  /* ---------------- state views ---------------- */
  function publicState() {
    const lp = S.lastPlay;
    const c = cur();
    return {
      phase: S.phase,
      paused: !!S.rulesPaused,
      round: S.round,
      totalRounds: TOTAL_ROUNDS,
      direction: S.direction,
      settings: S.settings,
      turnId: S.phase === 'lobby' || !c ? null : c.id,
      players: S.players.map((p) => ({
        id: p.id, name: p.name, count: p.hand.length, connected: p.connected, wins: p.wins,
        trophies: p.trophies.map((t) => ({ id: t.id, text: t.cats[t.idx].text, level: t.cats[t.idx].level }))
      })),
      red: S.red,
      discard: S.discard.slice(-4).map(cardView),
      discardCount: S.discard.length,
      drawCount: S.draw.length,
      timer: timerView(),
      pending: S.pending,
      lastPlay: lp ? { pid: lp.pid, card: cardView(lp.card) } : null,
      roundWin: S.roundWin,
      champions: S.champions,
      seq: S.seq
    };
  }
  function stateFor(pid) {
    const st = publicState();
    const me = byId(pid);
    st.me = me ? { id: me.id, name: me.name, hand: me.hand.map(cardView), wins: me.wins } : null;
    st.canChallenge = !!(S.lastPlay && !S.lastPlay.challenged && S.lastPlay.pid !== pid && me && !S.rulesPaused && (S.phase === 'play' || S.phase === 'lastCard'));
    return st;
  }
  function broadcast() {
    const pub = publicState();
    conns.forEach((c) => {
      try {
        if (c.role === 'host') c.socket.emit('crack:state', pub);
        else if (c.role === 'player' && c.pid) c.socket.emit('crack:state', stateFor(c.pid));
      } catch (e) { /* ignore */ }
    });
  }
  function refreshOnline(pid) {
    const p = byId(pid);
    if (p) p.connected = Array.from(conns.values()).some((c) => c.role === 'player' && c.pid === pid);
  }

  /* ---------------- socket wiring ---------------- */
  function attach(socket) {
    const me = { socket: socket, role: null, pid: null };
    const act = (fn) => (a) => { try { fn(a); } catch (e) { console.error('crack error:', e && e.message); } broadcast(); };
    const needHost = (fn) => act((a) => { if (me.role === 'host') fn(a); });

    socket.on('crack:host', () => {
      me.role = 'host';
      conns.set(socket.id, me);
      socket.emit('crack:state', publicState());
    });
    socket.on('crack:join', act((msg) => {
      msg = msg || {};
      const pid = String(msg.playerId || '').slice(0, 64);
      const name = String(msg.name || '').trim().slice(0, 14);
      if (!pid) return;
      let p = byId(pid);
      if (!p) {
        if (S.phase !== 'lobby') { socket.emit('crack:joinFailed', { reason: 'A game is already in progress.' }); return; }
        if (S.players.length >= MAX_PLAYERS) { socket.emit('crack:joinFailed', { reason: 'The table is full.' }); return; }
        if (!name) { socket.emit('crack:joinFailed', { reason: 'Please enter your name.' }); return; }
        p = { id: pid, name: name, hand: [], trophies: [], wins: 0, connected: true };
        S.players.push(p);
      } else if (name && S.phase === 'lobby') {
        p.name = name;
      }
      me.role = 'player'; me.pid = pid;
      conns.set(socket.id, me);
      p.connected = true;
      socket.emit('crack:joined', { playerId: pid, name: p.name });
    }));
    socket.on('crack:play', act((m) => { if (me.pid) playCard(me.pid, m || {}); }));
    socket.on('crack:pickCategory', act((m) => {
      const idx = m && typeof m === 'object' ? m.idx : m;
      if (me.role === 'host') pickCategory(null, idx, true);
      else if (me.pid) pickCategory(me.pid, idx, false);
    }));
    socket.on('crack:deal', act((m) => { if (me.pid) dealPenalty(me.pid, (m && m.alloc) || {}); }));
    socket.on('crack:challenge', act(() => { if (me.pid) challenge(me.pid); }));
    socket.on('crack:sync', act(() => { /* the broadcast sends the caller its state */ }));
    // The host freezes / unfreezes the whole table while the Rules card is open.
    socket.on('crack:pause', needHost(pauseForRules));
    socket.on('crack:unpause', needHost(resumeForRules));

    socket.on('crack:start', needHost(startGame));
    socket.on('crack:settings', needHost((m) => {
      const t = Number(m && m.timer);
      if ((t === 0 || t === 20 || t === 30) && S.phase === 'lobby') S.settings.timer = t;
    }));
    socket.on('crack:nextRound', needHost(nextRound));
    socket.on('crack:flipNew', needHost(flipNew));
    socket.on('crack:penalty', needHost(hostPenalty));
    socket.on('crack:skip', needHost(hostSkip));
    socket.on('crack:accept', needHost(() => resolveChallenge(false)));
    socket.on('crack:reject', needHost(() => resolveChallenge(true)));
    socket.on('crack:reset', needHost(resetAll));
    socket.on('crack:again', needHost(playAgain));
    socket.on('crack:kick', needHost((m) => {
      if (S.phase !== 'lobby') return;
      const id = m && m.id;
      S.players = S.players.filter((p) => p.id !== id);
      conns.forEach((c) => { if (c.pid === id) { c.pid = null; try { c.socket.emit('crack:reset', {}); } catch (e) { /* ignore */ } } });
    }));
    socket.on('disconnect', () => {
      conns.delete(socket.id);
      if (me.pid) { refreshOnline(me.pid); broadcast(); }
    });
  }

  // _state / _conns are only here so a test harness can set up a known hand.
  return { attach: attach, _state: () => S, _conns: conns, _broadcast: broadcast };
}

// Load the 80 red category cards; a missing / broken file must never stop the rest of the server.
let crackRedCards = [];
try {
  const raw = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'public', 'games', 'crack-list-categories.json'), 'utf8'));
  crackRedCards = (raw.cards || []).filter((c) => c && Array.isArray(c.cats) && c.cats.length === 3);
} catch (err) {
  console.error('Crack List: could not read crack-list-categories.json:', err.message);
}
const crackList = makeCrackList(crackRedCards);
io.on('connection', (socket) => crackList.attach(socket));
// ---- CRACK LIST ENGINE END ----


// ---- FLIP 7 ENGINE BEGIN ----
// Flip 7: a server-authoritative push-your-luck card game in its own room ('flip7').
// The server owns the 94-card deck, every player's face-up row, the dealer, the turn order, the
// turn timer and the Flip Three step timer. Every card in Flip 7 is face up, so each screen may see
// the whole table; a phone that reloads or locks rebinds to the same seat through its playerId.
// This is purely additive: the Countdown, F*CK and Crack List handlers are untouched.
function makeFlip7(opts) {
  opts = opts || {};
  const MIN_PLAYERS = 2;
  const MAX_PLAYERS = 8;
  const WIN_TARGET = 200;
  const FLIP7_BONUS = 15;
  const FT_DELAY = opts.ftDelay != null ? Math.max(0, Number(opts.ftDelay)) : 900;
  const NUMBER_WORDS = ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE'];
  const ACTION_LABEL = { freeze: 'FREEZE', flipThree: 'FLIP THREE', second: 'SECOND CHANCE' };
  const conns = new Map(); // socket.id -> { socket, role: 'host' | 'player', pid }

  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  };

  // The exact 94-card deck: 79 number cards (0 x1, 1 x1, 2 x2 ... 12 x12), 6 score modifiers
  // (+2 +4 +6 +8 +10 and x2) and 9 action cards (Freeze x3, Flip Three x3, Second Chance x3).
  function buildDeck() {
    const cards = [];
    let id = 1;
    cards.push({ id: id++, kind: 'number', value: 0 });
    for (let n = 1; n <= 12; n++) {
      for (let i = 0; i < n; i++) cards.push({ id: id++, kind: 'number', value: n });
    }
    [2, 4, 6, 8, 10].forEach((v) => { cards.push({ id: id++, kind: 'modifier', mod: 'add', value: v }); });
    cards.push({ id: id++, kind: 'modifier', mod: 'x2', value: 2 });
    ['freeze', 'flipThree', 'second'].forEach((a) => {
      for (let i = 0; i < 3; i++) cards.push({ id: id++, kind: 'action', action: a });
    });
    return cards;
  }

  function cardView(c) {
    if (!c) return null;
    if (c.kind === 'number') return { id: c.id, kind: 'number', value: c.value, label: String(c.value), word: NUMBER_WORDS[c.value] };
    if (c.kind === 'modifier') return { id: c.id, kind: 'modifier', mod: c.mod, value: c.value, label: c.mod === 'x2' ? '\u00D72' : '+' + c.value };
    return { id: c.id, kind: 'action', action: c.action, label: ACTION_LABEL[c.action] || 'ACTION' };
  }

  function newPlayer(id, name) {
    return {
      id: id, name: name, connected: true,
      cards: [], numbers: [],
      stayed: false, busted: false, flip7: false, hasSecond: false,
      total: 0, roundScore: 0
    };
  }

  function newState(keepSettings) {
    return {
      phase: 'lobby',        // lobby | dealing | turn | flipThree | target | roundEnd | gameOver
      settings: keepSettings || { timer: 0 },
      players: [],
      round: 0,
      dealerIdx: 0,
      turnIdx: 0,
      dealIdx: 0,
      draw: [],
      discard: [],
      last: null,
      pending: null,
      ftStack: [],
      ftCtx: null,
      ftHandle: null,
      ftDeadline: null,
      timer: { handle: null, deadline: null, remaining: null, total: 0 },
      rulesPaused: false,
      rulesTurnRemaining: null,
      rulesFtRemaining: null,
      roundResult: null,
      champions: null,
      seq: 0
    };
  }
  let S = newState();

  const byId = (id) => S.players.find((p) => p.id === id) || null;
  const cur = () => S.players[S.turnIdx] || null;
  const isActive = (p) => !!p && !p.stayed && !p.busted;
  const activePlayers = () => S.players.filter(isActive);

  function firstActiveFrom(from) {
    const n = S.players.length;
    if (!n) return -1;
    for (let i = 0; i < n; i++) {
      const idx = ((from + i) % n + n) % n;
      if (isActive(S.players[idx])) return idx;
    }
    return -1;
  }

  function emitAll(ev, payload) {
    conns.forEach((c) => { try { c.socket.emit(ev, payload); } catch (e) { /* ignore */ } });
  }
  function toast(kind, text, extra) {
    S.seq++;
    emitAll('flip7:toast', Object.assign({ kind: kind, text: text, seq: S.seq }, extra || {}));
  }
  function fail(pid, text) {
    conns.forEach((c) => {
      if (c.pid === pid) { try { c.socket.emit('flip7:notice', { text: text }); } catch (e) { /* ignore */ } }
    });
  }

  /* ---------------- timers ---------------- */
  function clearTurnTimer() {
    if (S.timer.handle) clearTimeout(S.timer.handle);
    S.timer.handle = null; S.timer.deadline = null; S.timer.remaining = null;
  }
  function clearFtStep() {
    if (S.ftHandle) clearTimeout(S.ftHandle);
    S.ftHandle = null; S.ftDeadline = null;
  }
  function clearAllTimers() { clearTurnTimer(); clearFtStep(); }
  function armTurnTimer(ms) {
    if (S.timer.handle) clearTimeout(S.timer.handle);
    S.timer.remaining = null;
    S.timer.deadline = Date.now() + ms;
    S.timer.handle = setTimeout(onTimeout, ms);
  }
  function armTurnIfOn() {
    clearTurnTimer();
    if (S.settings.timer > 0) {
      S.timer.total = S.settings.timer * 1000;
      armTurnTimer(S.timer.total);
    } else {
      S.timer.total = 0;
    }
  }
  function pauseTurnTimer() {
    if (!S.timer.handle) return;
    S.timer.remaining = Math.max(0, S.timer.deadline - Date.now());
    clearTimeout(S.timer.handle);
    S.timer.handle = null; S.timer.deadline = null;
  }
  function timerView() {
    const T = S.timer;
    if (T.handle) return { total: T.total, remainingMs: Math.max(0, T.deadline - Date.now()), running: true };
    if (T.remaining != null) return { total: T.total, remainingMs: T.remaining, running: false };
    return { total: T.total, remainingMs: null, running: false };
  }
  /* ---------------- rules-card pause ----------------
     Opening the Rules card during a live game freezes the table: remember exactly how long was left
     on the turn timer and on any Flip Three step, stop both timeouts, and only count down again once
     the host closes the rules. A lobby / round-end pause is a no-op, so the lobby never changes. */
  function pauseForRules() {
    if (S.rulesPaused) return;
    if (S.phase === 'lobby' || S.phase === 'roundEnd' || S.phase === 'gameOver') return;
    S.rulesPaused = true;
    S.rulesTurnRemaining = null;
    S.rulesFtRemaining = null;
    if (S.timer.handle) {
      S.rulesTurnRemaining = Math.max(0, S.timer.deadline - Date.now());
      pauseTurnTimer();
    }
    if (S.ftHandle) {
      S.rulesFtRemaining = Math.max(0, (S.ftDeadline || 0) - Date.now());
      clearFtStep();
    }
  }
  function resumeForRules() {
    if (!S.rulesPaused) return;
    S.rulesPaused = false;
    const tr = S.rulesTurnRemaining, fr = S.rulesFtRemaining;
    S.rulesTurnRemaining = null; S.rulesFtRemaining = null;
    if (tr != null && S.phase === 'turn') armTurnTimer(Math.max(500, tr));
    if (fr != null && S.phase === 'flipThree') scheduleFtStep(Math.max(60, fr));
  }

  /* ---------------- deck ---------------- */
  // Used cards only come back when the draw pile runs dry MID-ROUND (a reshuffle of the discard
  // pile); a new round never rebuilds the deck, and cards in front of players are never taken.
  function ensureDeck() {
    if (!S.draw.length && !S.discard.length) S.draw = shuffle(buildDeck());
  }
  function drawCard() {
    if (!S.draw.length) {
      if (!S.discard.length) return null;
      S.draw = shuffle(S.discard);
      S.discard = [];
    }
    return S.draw.pop() || null;
  }

  /* ---------------- scoring (the exact order matters) ----------------
     1) busted = 0 no matter what; 2) sum the NUMBER cards only; 3) an x2 doubles that number sum
     only; 4) additive modifiers are added afterwards (they score on their own); 5) +15 for Flip 7. */
  function scoreFor(p) {
    if (!p || p.busted) return 0;
    let numberSum = 0, hasDouble = false, bonus = 0;
    p.cards.forEach((c) => {
      if (c.kind === 'number') numberSum += c.value;
      else if (c.kind === 'modifier') {
        if (c.mod === 'x2') hasDouble = true;
        else bonus += c.value;
      }
    });
    let score = hasDouble ? numberSum * 2 : numberSum;
    score += bonus;
    if (p.flip7) score += FLIP7_BONUS;
    return score;
  }

  function removeOneAction(p, action) {
    for (let i = p.cards.length - 1; i >= 0; i--) {
      const c = p.cards[i];
      if (c.kind === 'action' && c.action === action) return p.cards.splice(i, 1)[0];
    }
    return null;
  }

  // Adds a freshly drawn card to a player's row and settles the immediate consequences.
  // Returns { flip7, busted, action } - the caller decides what a pending action needs.
  function addCard(p, card, ctx) {
    S.last = { pid: p.id, card: cardView(card) };
    if (card.kind === 'number') {
      if (p.numbers.indexOf(card.value) >= 0) {
        // A duplicate number: Second Chance saves it (both cards are discarded), otherwise BUST.
        if (p.hasSecond) {
          const sc = removeOneAction(p, 'second');
          p.hasSecond = false;
          S.discard.push(card);
          if (sc) S.discard.push(sc);
          toast('second', p.name + ' uses SECOND CHANCE on the duplicate ' + card.value + '.', { pid: p.id });
          return { flip7: false, busted: false, action: null };
        }
        S.discard.push(card);
        p.busted = true;
        toast('bust', 'BUST! ' + p.name + ' drew a second ' + card.value + '.', { pid: p.id });
        return { flip7: false, busted: true, action: null };
      }
      p.cards.push(card);
      p.numbers.push(card.value);
      if (p.numbers.length >= 7) {
        p.flip7 = true;
        toast('flip7', 'FLIP 7! ' + p.name + ' has seven different numbers!', { pid: p.id });
        return { flip7: true, busted: false, action: null };
      }
      return { flip7: false, busted: false, action: null };
    }
    p.cards.push(card);
    if (card.kind === 'modifier') return { flip7: false, busted: false, action: null };
    if (card.action !== 'second') return { flip7: false, busted: false, action: card.action };
    // Second Chance: one per player. A spare must be passed on, or discarded if nobody can take it.
    if (!p.hasSecond) {
      p.hasSecond = true;
      toast('second', p.name + ' keeps a SECOND CHANCE.', { pid: p.id });
      return { flip7: false, busted: false, action: null };
    }
    const takers = activePlayers().filter((q) => q.id !== p.id && !q.hasSecond);
    if (!takers.length) {
      const sc = removeOneAction(p, 'second');
      if (sc) S.discard.push(sc);
      toast('second', 'Nobody can take the spare SECOND CHANCE - it is discarded.', { pid: p.id });
      return { flip7: false, busted: false, action: null };
    }
    S.pending = { kind: 'scPass', pid: p.id, ownerId: p.id, cardId: card.id, resume: ctx || 'turn' };
    toast('second', p.name + ' must pass the spare SECOND CHANCE on.', { pid: p.id });
    return { flip7: false, busted: false, action: 'second' };
  }
  /* ---------------- round + deal ---------------- */
  function startRound() {
    S.round++;
    clearAllTimers();
    S.players.forEach((p) => {
      p.cards.forEach((c) => S.discard.push(c));
      p.cards = []; p.numbers = [];
      p.stayed = false; p.busted = false; p.flip7 = false; p.hasSecond = false;
      p.roundScore = 0;
    });
    S.last = null; S.pending = null; S.ftStack = []; S.ftCtx = null; S.roundResult = null;
    ensureDeck();
    S.phase = 'dealing';
    S.dealIdx = 0;
    dealNext();
  }

  // Deal one card face up to each player in turn order. An action card pauses the deal so it can be
  // played before the next player is dealt.
  function dealNext() {
    if (S.phase !== 'dealing') return;
    if (S.dealIdx >= S.players.length) {
      const first = firstActiveFrom(S.dealerIdx + 1);
      if (first < 0) { endRound('allDone'); return; }
      S.turnIdx = first;
      S.phase = 'turn';
      armTurnIfOn();
      toast('round', 'Round ' + S.round + ' - ' + S.players[first].name + ' is up first.');
      broadcast();
      return;
    }
    const p = S.players[S.dealIdx];
    const card = drawCard();
    if (card) {
      const r = addCard(p, card, 'deal');
      if (r.flip7) { endRound('flip7'); return; }
      if (r.action === 'second') { S.phase = 'target'; S.pending.resume = 'deal'; return; }
      if (r.action === 'freeze' || r.action === 'flipThree') {
        openTarget(r.action, card.id, p.id, 'deal');
        return;
      }
    }
    S.dealIdx++;
    dealNext();
  }

  /* ---------------- turn flow ---------------- */
  function endTurn(ownerId) {
    if (S.ftStack.length) return;      // never end a turn while a Flip Three is still running
    clearTurnTimer();
    const oi = S.players.findIndex((q) => q.id === ownerId);
    const next = firstActiveFrom((oi < 0 ? S.turnIdx : oi) + 1);
    if (next < 0) { endRound('allDone'); return; }
    S.turnIdx = next;
    S.phase = 'turn';
    armTurnIfOn();
  }

  function hit(pid) {
    if (S.rulesPaused) return fail(pid, 'The game is paused - the host is showing the rules.');
    if (S.phase !== 'turn') return;
    const p = cur();
    if (!p || (pid && p.id !== pid)) return fail(pid, 'It is not your turn.');
    if (!isActive(p)) return;
    clearTurnTimer();
    const card = drawCard();
    if (!card) return;
    const r = addCard(p, card, 'turn');
    if (r.flip7) { endRound('flip7'); return; }
    if (r.busted) { endTurn(p.id); return; }
    if (r.action === 'second') { S.phase = 'target'; return; }
    if (r.action === 'freeze' || r.action === 'flipThree') { openTarget(r.action, card.id, p.id, 'turn'); return; }
    endTurn(p.id);
  }

  function stay(pid, isHost) {
    if (S.rulesPaused) { if (!isHost) fail(pid, 'The game is paused - the host is showing the rules.'); return; }
    if (S.phase !== 'turn') return;
    const p = cur();
    if (!p) return;
    if (!isHost && pid && p.id !== pid) return fail(pid, 'It is not your turn.');
    if (!isActive(p)) return;
    if (p.cards.length < 1) return fail(pid, 'You need at least one card before you can stay.');
    clearTurnTimer();
    p.stayed = true;
    p.roundScore = scoreFor(p);
    toast('stay', p.name + ' stays and banks ' + p.roundScore + '.', { pid: p.id });
    endTurn(p.id);
  }

  // Turning the timer on means a turn can expire: the player banks and the turn passes on.
  function onTimeout() {
    S.timer.handle = null; S.timer.deadline = null;
    if (S.rulesPaused) return;
    if (S.phase !== 'turn') return;
    const p = cur();
    if (!isActive(p)) return;
    p.stayed = true;
    p.roundScore = scoreFor(p);
    toast('timesup', p.name + ' ran out of time and must stay.', { pid: p.id });
    endTurn(p.id);
    broadcast();
  }
  /* ---------------- round end + game end ---------------- */
  function endRound(reason) {
    clearAllTimers();
    S.ftStack = []; S.ftCtx = null; S.pending = null;
    if (!S.players.length) { S.phase = 'lobby'; return; }
    S.players.forEach((p) => {
      p.roundScore = scoreFor(p);
      p.total += p.roundScore;
    });
    const best = Math.max.apply(null, S.players.map((p) => p.total));
    const leaders = S.players.filter((p) => p.total === best);
    const seven = S.players.filter((p) => p.flip7)[0] || null;
    S.roundResult = {
      round: S.round,
      reason: reason,
      flip7: seven ? { pid: seven.id, name: seven.name } : null,
      scores: S.players.map((p) => ({
        id: p.id, name: p.name, delta: p.roundScore, total: p.total,
        busted: !!p.busted, stayed: !!p.stayed, flip7: !!p.flip7, hasSecond: !!p.hasSecond
      })),
      final: false, tieBreak: false, champions: null
    };
    if (best >= WIN_TARGET) {
      if (leaders.length === 1) { S.roundResult.final = true; S.roundResult.champions = [leaders[0].id]; }
      else S.roundResult.tieBreak = true;      // tied on 200+: play another round until one leads
    }
    S.phase = 'roundEnd';
    toast(reason === 'flip7' ? 'flip7' : 'roundwin', reason === 'flip7' && seven
      ? 'FLIP 7! ' + seven.name + ' ends the round with a +15 bonus!'
      : 'Round ' + S.round + ' is over - everyone scores.');
    broadcast();
  }

  function nextRound() {
    if (S.phase !== 'roundEnd' || !S.roundResult) return;
    if (S.roundResult.final) {
      S.champions = (S.roundResult.champions || []).slice();
      S.phase = 'gameOver';
      toast('champion', 'We have a champion!');
      return;
    }
    S.dealerIdx = (S.dealerIdx + 1) % S.players.length;
    startRound();
  }

  function startGame() {
    if (S.phase !== 'lobby' || S.players.length < MIN_PLAYERS) return;
    clearAllTimers();
    S.round = 0;
    S.champions = null; S.roundResult = null;
    S.draw = []; S.discard = [];
    S.players.forEach((p) => {
      p.cards = []; p.numbers = [];
      p.stayed = false; p.busted = false; p.flip7 = false; p.hasSecond = false;
      p.total = 0; p.roundScore = 0;
    });
    S.dealerIdx = Math.floor(Math.random() * S.players.length);
    startRound();
  }

  function playAgain() {
    if (S.phase !== 'gameOver') return;
    clearAllTimers();
    const keep = S.players, set = S.settings;
    S = newState(set);
    keep.forEach((p) => {
      p.cards = []; p.numbers = [];
      p.stayed = false; p.busted = false; p.flip7 = false; p.hasSecond = false;
      p.total = 0; p.roundScore = 0;
    });
    S.players = keep;
  }

  function resetAll() {
    clearAllTimers();
    const keep = S.settings;
    S = newState(keep);
    emitAll('flip7:reset', {});
    conns.forEach((c) => { if (c.role === 'player') c.pid = null; });
  }
  /* ---------------- Flip Three ----------------
     A stack of Flip Three runs, innermost last. Each card lands ~0.9s after the previous one so the
     big screen can show it. A Freeze / Flip Three drawn during those flips counts as one of the
     three cards and is queued on that run to be played after the flips finish (a nested Flip Three
     pushes its own run on top and hands control back when it is done). */
  function startFlipThree(targetId, ownerId, resume) {
    if (!S.ftStack.length) S.ftCtx = { resume: resume === 'deal' ? 'deal' : 'turn', ownerId: ownerId };
    S.ftStack.push({ pid: targetId, ownerId: ownerId, remaining: 3, queue: [] });
    S.phase = 'flipThree';
    S.pending = null;
    scheduleFtStep(FT_DELAY);
  }
  function scheduleFtStep(ms) {
    clearFtStep();
    S.ftDeadline = Date.now() + ms;
    S.ftHandle = setTimeout(() => {
      S.ftHandle = null; S.ftDeadline = null;
      if (S.rulesPaused) return;
      ftStep();
    }, ms);
  }
  function ftStep() {
    if (S.rulesPaused) return;
    const top = S.ftStack[S.ftStack.length - 1];
    if (!top) { finishFtFlow(); return; }
    const p = byId(top.pid);
    if (!p || top.remaining <= 0 || !isActive(p)) { ftDrain(); return; }
    const card = drawCard();
    if (!card) { top.remaining = 0; ftDrain(); return; }
    top.remaining--;
    const r = addCard(p, card, 'ft');
    if (r.flip7) { endRound('flip7'); return; }
    if (r.busted) { top.remaining = 0; broadcast(); scheduleFtStep(FT_DELAY); return; }
    if (r.action === 'freeze' || r.action === 'flipThree') {
      top.queue.push({ action: r.action, cardId: card.id, ownerId: p.id });
    } else if (r.action === 'second') {
      S.phase = 'target'; S.pending.resume = 'ft';
      broadcast();
      return;                       // the spare Second Chance must be passed on first
    }
    broadcast();
    scheduleFtStep(FT_DELAY);
  }
  function ftAfterStep() {
    const top = S.ftStack[S.ftStack.length - 1];
    if (!top) { finishFtFlow(); return; }
    const p = byId(top.pid);
    if (top.remaining > 0 && isActive(p) && S.phase !== 'roundEnd' && S.phase !== 'gameOver') {
      scheduleFtStep(FT_DELAY);
      return;
    }
    ftDrain();
  }
  function ftDrain() {
    const top = S.ftStack[S.ftStack.length - 1];
    if (!top) { finishFtFlow(); return; }
    if (top.queue.length) {
      const item = top.queue.shift();
      openTarget(item.action, item.cardId, item.ownerId, 'ft');   // pauses, or carries on by itself
      return;
    }
    S.ftStack.pop();
    ftAfterStep();                  // back to the parent run (or finish the whole flow)
  }
  function finishFtFlow() {
    const ctx = S.ftCtx || { resume: 'turn', ownerId: null };
    S.ftCtx = null;
    S.ftStack = [];
    if (S.phase === 'roundEnd' || S.phase === 'gameOver') return;
    if (ctx.resume === 'deal') { S.phase = 'dealing'; S.dealIdx++; broadcast(); dealNext(); return; }
    S.phase = 'turn';
    endTurn(ctx.ownerId);
    broadcast();
  }
  /* ---------------- action targets ---------------- */
  // Finish whatever the target choice interrupted: a turn, the initial deal, or a Flip Three run.
  function afterTargetResolved(resume, ownerId) {
    if (resume === 'ft') { S.phase = 'flipThree'; ftDrain(); return; }
    if (resume === 'deal') { S.phase = 'dealing'; S.dealIdx++; dealNext(); return; }
    S.phase = 'turn';
    endTurn(ownerId);
  }

  // Opens the picker for a Freeze / Flip Three card, or plays it straight away when there is only
  // one legal target (or none at all). Returns true when the card was resolved on the spot.
  function openTarget(action, cardId, ownerId, resume) {
    const alive = activePlayers();
    if (!alive.length) {                      // nobody can be targeted - the card is discarded
      S.discard.push({ id: cardId, kind: 'action', action: action });
      afterTargetResolved(resume, ownerId);
      return true;
    }
    if (alive.length === 1) {                 // one legal target only - play it straight away
      resolveActionOn(action, ownerId, alive[0].id, resume);
      if (action !== 'flipThree') afterTargetResolved(resume, ownerId);
      return true;
    }
    S.phase = 'target';
    S.pending = { kind: 'target', action: action, cardId: cardId, ownerId: ownerId, resume: resume };
    return false;
  }

  function resolveActionOn(action, ownerId, targetId, resume) {
    const t = byId(targetId);
    if (!t || !isActive(t)) return false;
    if (action === 'freeze') {
      t.stayed = true;
      t.roundScore = scoreFor(t);
      toast('freeze', 'FREEZE! ' + t.name + ' has to stay and banks ' + t.roundScore + '.', { pid: t.id });
      return true;
    }
    if (action === 'flipThree') {
      toast('action', 'FLIP THREE on ' + t.name + '!', { pid: t.id });
      startFlipThree(t.id, ownerId, resume);
      return true;
    }
    return false;
  }

  function resolveTarget(pid, targetId, isHost) {
    if (S.rulesPaused) { if (!isHost) fail(pid, 'The game is paused - the host is showing the rules.'); return; }
    const pend = S.pending;
    if (!pend || S.phase !== 'target') return;
    if (!isHost && pid !== pend.ownerId && pid !== pend.pid) return fail(pid, 'That is not your choice to make.');
    const t = byId(targetId);
    if (!t) return;
    if (pend.kind === 'scPass') {
      if (t.id === pend.pid || t.hasSecond) { if (!isHost) fail(pid, 'Pick another active player with no Second Chance.'); return; }
      if (!isActive(t)) { if (!isHost) fail(pid, 'Pick an active player.'); return; }
      t.hasSecond = true;
      toast('second', t.name + ' takes the spare SECOND CHANCE.', { pid: t.id });
      S.pending = null;
      if (pend.resume === 'ft') { S.phase = 'flipThree'; ftAfterStep(); return; }
      if (pend.resume === 'deal') { S.phase = 'dealing'; S.dealIdx++; dealNext(); return; }
      S.phase = 'turn';
      endTurn(pend.ownerId);
      return;
    }
    if (!isActive(t)) { if (!isHost) fail(pid, 'Pick an active player.'); return; }
    S.pending = null;
    resolveActionOn(pend.action, pend.ownerId, t.id, pend.resume);
    if (pend.action === 'flipThree') return;     // the Flip Three run owns the flow from here
    afterTargetResolved(pend.resume, pend.ownerId);
  }
  /* ---------------- state views ---------------- */
  function playerView(p) {
    return {
      id: p.id, name: p.name, connected: !!p.connected,
      cards: p.cards.map(cardView),
      numbers: p.numbers.slice(),
      stayed: !!p.stayed, busted: !!p.busted, flip7: !!p.flip7,
      hasSecond: !!p.hasSecond,
      roundScore: scoreFor(p), total: p.total
    };
  }
  function publicState() {
    const c = cur();
    const top = S.ftStack.length ? S.ftStack[S.ftStack.length - 1] : null;
    return {
      phase: S.phase,
      paused: !!S.rulesPaused,
      round: S.round,
      settings: S.settings,
      target: WIN_TARGET,
      dealerId: S.players[S.dealerIdx] ? S.players[S.dealerIdx].id : null,
      turnId: S.phase === 'lobby' || !c ? null : c.id,
      players: S.players.map(playerView),
      drawCount: S.draw.length,
      discardCount: S.discard.length,
      last: S.last,
      ft: top ? { pid: top.pid, ownerId: top.ownerId, remaining: top.remaining } : null,
      pending: S.pending,
      timer: timerView(),
      roundResult: S.roundResult,
      champions: S.champions,
      seq: S.seq
    };
  }
  function stateFor(pid) {
    const st = publicState();
    const me = byId(pid);
    st.me = me ? playerView(me) : null;
    return st;
  }
  function broadcast() {
    const pub = publicState();
    conns.forEach((c) => {
      try {
        if (c.role === 'host') c.socket.emit('flip7:state', pub);
        else if (c.role === 'player' && c.pid) c.socket.emit('flip7:state', stateFor(c.pid));
      } catch (e) { /* ignore */ }
    });
  }
  function refreshOnline(pid) {
    const p = byId(pid);
    if (p) p.connected = Array.from(conns.values()).some((c) => c.role === 'player' && c.pid === pid);
  }

  /* ---------------- socket wiring ---------------- */
  function attach(socket) {
    const me = { socket: socket, role: null, pid: null };
    const act = (fn) => (a) => { try { fn(a); } catch (e) { console.error('flip7 error:', e && e.message); } broadcast(); };
    const needHost = (fn) => act((a) => { if (me.role === 'host') fn(a); });

    socket.on('flip7:host', () => {
      me.role = 'host';
      conns.set(socket.id, me);
      socket.emit('flip7:state', publicState());
    });
    socket.on('flip7:join', act((msg) => {
      msg = msg || {};
      const pid = String(msg.playerId || '').slice(0, 64);
      const name = String(msg.name || '').trim().slice(0, 14);
      if (!pid) return;
      let p = byId(pid);
      if (!p) {
        if (S.phase !== 'lobby') { socket.emit('flip7:joinFailed', { reason: 'A game is already in progress.' }); return; }
        if (S.players.length >= MAX_PLAYERS) { socket.emit('flip7:joinFailed', { reason: 'The table is full.' }); return; }
        if (!name) { socket.emit('flip7:joinFailed', { reason: 'Please enter your name.' }); return; }
        p = newPlayer(pid, name);
        S.players.push(p);
      } else if (name && S.phase === 'lobby') {
        p.name = name;
      }
      me.role = 'player'; me.pid = pid;
      conns.set(socket.id, me);
      p.connected = true;
      socket.emit('flip7:joined', { playerId: pid, name: p.name });
    }));
    socket.on('flip7:sync', act(() => { /* the broadcast sends the caller its state */ }));
    socket.on('flip7:hit', act(() => { if (me.pid) hit(me.pid); }));
    socket.on('flip7:stay', act(() => { if (me.pid) stay(me.pid, false); }));
    socket.on('flip7:target', act((m) => {
      const tid = m && m.targetId;
      if (me.role === 'host') resolveTarget(null, tid, true);
      else if (me.pid) resolveTarget(me.pid, tid, false);
    }));
    // The host freezes / unfreezes the whole table while the Rules card is open.
    socket.on('flip7:pause', needHost(pauseForRules));
    socket.on('flip7:unpause', needHost(resumeForRules));

    socket.on('flip7:start', needHost(startGame));
    socket.on('flip7:settings', needHost((m) => {
      const t = Number(m && m.timer);
      if ((t === 0 || t === 20 || t === 30) && S.phase === 'lobby') S.settings.timer = t;
    }));
    socket.on('flip7:nextRound', needHost(nextRound));
    socket.on('flip7:forceStay', needHost(() => stay(null, true)));
    socket.on('flip7:again', needHost(playAgain));
    socket.on('flip7:reset', needHost(resetAll));
    socket.on('flip7:kick', needHost((m) => {
      if (S.phase !== 'lobby') return;
      const id = m && m.id;
      S.players = S.players.filter((p) => p.id !== id);
      conns.forEach((c) => { if (c.pid === id) { c.pid = null; try { c.socket.emit('flip7:reset', {}); } catch (e) { /* ignore */ } } });
    }));
    socket.on('disconnect', () => {
      conns.delete(socket.id);
      if (me.pid) { refreshOnline(me.pid); broadcast(); }
    });
  }

  // _state / _conns / _stackDraw are only here so a test harness can set up a known table.
  return {
    attach: attach,
    _state: () => S,
    _conns: conns,
    _broadcast: broadcast,
    _score: scoreFor,
    _deck: buildDeck,
    _stackDraw: (cards) => { for (let i = cards.length - 1; i >= 0; i--) S.draw.push(cards[i]); },
    _buildCard: (kind, extra) => Object.assign({ id: 9000 + Math.floor(Math.random() * 900), kind: kind }, extra || {})
  };
}

const flip7 = makeFlip7();
io.on('connection', (socket) => flip7.attach(socket));
// ---- FLIP 7 ENGINE END ----

// ---- LOST FOR WORDS BEGIN ----
// Lost for Words: all rules live in lib/lost-for-words/ (pure engine); lib/lost-for-words/socket.js
// is the thin Socket.IO adapter (rooms, one server timer, per-phone state). Purely additive: every
// event is prefixed `lfw:`. If the content file is missing the game is skipped and the rest runs.
try {
  const lfwContent = JSON.parse(require('fs').readFileSync(
    require('path').join(__dirname, 'public', 'games', 'lost-for-words', 'lfw-content.json'), 'utf8'));
  const lfw = require('./lib/lost-for-words/socket').makeLostForWordsServer({ content: lfwContent });
  io.on('connection', (socket) => lfw.attach(socket));
  lfw.start();
} catch (err) {
  console.error('Lost for Words disabled:', err.message);
}
// ---- LOST FOR WORDS END ----

// ---- DINGBATS BEGIN ----
// Dingbats: rules live in lib/dingbats/engine.js (pure); lib/dingbats/socket.js is the thin Socket.IO
// adapter. Purely additive: every event is prefixed `dingbats:`. If the card file is missing the
// game is skipped and the rest of the server runs.
try {
  const dbCards = JSON.parse(require('fs').readFileSync(
    require('path').join(__dirname, 'public', 'games', 'dingbats', 'dingbats-cards.json'), 'utf8'));
  const db = require('./lib/dingbats/socket').makeDingbatsServer({ cards: dbCards });
  io.on('connection', (socket) => db.attach(socket));
  db.start();
} catch (err) {
  console.error('Dingbats disabled:', err.message);
}
// ---- DINGBATS END ----

server.listen(PORT, () => {
  console.log(`Server running successfully at: http://localhost:${PORT}`);
});
