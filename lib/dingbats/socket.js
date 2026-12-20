'use strict';
/*
 * Dingbats - Socket.IO adapter.
 *
 * Thin glue between sockets and the pure engine: it owns the room registry, the single server
 * timer that ticks every room, and per-socket state projection. All game rules live in engine.js
 * (there is no game clock any more - tick() is a no-op kept for this adapter's tick contract).
 * Every event is prefixed `dingbats:`.
 *
 *   host screen  -> dingbats:host-create | dingbats:host-resume {code}
 *                   dingbats:configure {difficulty?, mode?, target?} | dingbats:add {name}
 *                   dingbats:start | dingbats:reclaim | dingbats:undo | dingbats:kick {id}
 *                   dingbats:reset | dingbats:rematch | dingbats:close
 *                   dingbats:show (challenge: turn the card over)
 *                   dingbats:score {seatId} (challenge: +1 to a player)
 *   TV reading   -> dingbats:correct | dingbats:wrong | dingbats:stump | dingbats:next-card
 *   phone        -> dingbats:join {code, playerId, name}   (the same message rejoins after a reload)
 *                   dingbats:claim                          (pass-the-phone: take the Reader seat)
 *                   dingbats:correct | dingbats:wrong | dingbats:stump | dingbats:next-card (Reader only)
 *   server       -> dingbats:hosted {code} | dingbats:joined {...} | dingbats:joinFailed {error,message}
 *                   dingbats:state {...} (the host gets the public view, a phone gets its own view)
 *                   dingbats:notice {error,message} | dingbats:kicked {} | dingbats:closed {}
 */

const engine = require('./engine');

const IDLE_ROOM_MS = 3 * 60 * 60 * 1000;          // any room nobody has touched for 3 hours
const ABANDONED_ROOM_MS = 30 * 60 * 1000;        // a room with nobody connected for 30 minutes
const BUCKET_SIZE = 30;                           // per-socket message burst
const BUCKET_REFILL_PER_SEC = 15;
const MAX_JOIN_FAILS = 8;                         // wrong codes/names before a short lockout
const JOIN_LOCK_MS = 15000;

function makeDingbatsServer(opts) {
  opts = opts || {};
  const now = opts.now || Date.now;
  const registry = engine.createRegistry({ cards: opts.cards, rng: opts.rng, now: now, maxRooms: opts.maxRooms });
  const conns = new Map();            // socket.id -> { socket, role: 'host'|'player'|null, code, pid }
  let tickTimer = null;
  let sweepTimer = null;

  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const safeEmit = (socket, ev, payload) => { try { socket.emit(ev, payload); } catch (e) { /* ignore */ } };

  /* The host gets the public view (never an answer before the reveal); a phone gets its own view
     (the Reader phone alone is given the answer). */
  function stateFor(conn, room) {
    if (conn.role === 'host') return room.publicState();
    if (conn.role === 'player') return room.playerState(conn.pid);
    return null;
  }

  function broadcast(code) {
    const room = registry.get(code);
    if (!room) return;
    conns.forEach(conn => {
      if (conn.code !== room.code || !conn.role) return;
      const s = stateFor(conn, room);
      if (s) safeEmit(conn.socket, 'dingbats:state', s);
    });
  }

  /* A seat is "connected" while a socket with its bound phone id is in the room. */
  function refreshPresence(code) {
    const room = registry.get(code);
    if (!room) return;
    let host = false;
    const online = new Set();
    conns.forEach(c => {
      if (c.code !== room.code) return;
      if (c.role === 'host') host = true;
      if (c.role === 'player' && c.pid) online.add(c.pid);
    });
    room.setHostConnected(host);
    room.setPresence(online);
  }

  function attach(socket) {
    const me = { socket: socket, role: null, code: null, pid: null, tokens: BUCKET_SIZE, last: now(), warnedAt: 0, joinFails: 0, lockUntil: 0 };
    conns.set(socket.id, me);

    /* Token bucket: a phone (or a script) hammering events gets dropped, not queued. */
    const on = (ev, fn) => socket.on(ev, msg => {
      const t = now();
      me.tokens = Math.min(BUCKET_SIZE, me.tokens + ((t - me.last) / 1000) * BUCKET_REFILL_PER_SEC);
      me.last = t;
      if (me.tokens < 1) {
        if (t - me.warnedAt > 1000) { me.warnedAt = t; safeEmit(socket, 'dingbats:notice', { error: 'slow-down', message: 'Slow down a little!' }); }
        return;
      }
      me.tokens -= 1;
      fn(msg);
    });
    const notice = r => { if (!r.ok) safeEmit(socket, 'dingbats:notice', { error: r.error, message: r.message }); return r; };
    const hostRoom = () => {
      if (me.role !== 'host') { notice({ ok: false, error: 'not-host', message: 'Only the host screen can do that' }); return null; }
      const room = registry.get(me.code);
      if (!room) { notice({ ok: false, error: 'no-such-room', message: 'That game has ended' }); return null; }
      return room;
    };
    const playerRoom = () => {
      if (me.role !== 'player') { notice({ ok: false, error: 'not-joined', message: 'Join a game first' }); return null; }
      const room = registry.get(me.code);
      if (!room) { notice({ ok: false, error: 'no-such-room', message: 'That game has ended' }); return null; }
      return room;
    };
    const bindHost = room => {
      me.role = 'host'; me.code = room.code; me.pid = null;
      refreshPresence(room.code);
      safeEmit(socket, 'dingbats:hosted', { code: room.code });
      broadcast(room.code);
    };
    const hostAct = fn => msg => {
      const room = hostRoom();
      if (!room) return;
      notice(fn(room, isObj(msg) ? msg : {}));
      broadcast(room.code);
    };
    const playerAct = fn => msg => {
      const room = playerRoom();
      if (!room) return;
      notice(fn(room, isObj(msg) ? msg : {}));
      broadcast(room.code);
    };
    /* Reader actions come from the Reader phone, or from the TV after a Reclaim Reader. */
    const readAct = fn => () => {
      if (me.role === 'host') { const room = hostRoom(); if (!room) return; notice(fn(room, null, true)); broadcast(room.code); return; }
      if (me.role === 'player') { const room = playerRoom(); if (!room) return; notice(fn(room, me.pid, false)); broadcast(room.code); return; }
      notice({ ok: false, error: 'not-joined', message: 'Join a game first' });
    };

    on('dingbats:host-create', () => {
      const existing = me.role === 'host' && registry.get(me.code);
      if (existing) { bindHost(existing); return; }          // never leak a second room for one screen
      const room = registry.createRoom();
      if (!room) { notice({ ok: false, error: 'too-many-rooms', message: 'The server is full of games right now - try again shortly' }); return; }
      bindHost(room);
    });

    on('dingbats:host-resume', msg => {
      const room = registry.get(isObj(msg) ? msg.code : '');
      if (!room) { safeEmit(socket, 'dingbats:closed', {}); return; }
      bindHost(room);
    });

    /* A phone joins a seat (lobby), rejoins its own seat (reload / reconnect) or - mid-game with
       no seat of its own - sits in the room as a guest that may claim the Reader seat. */
    on('dingbats:join', msg => {
      msg = isObj(msg) ? msg : {};
      if (now() < me.lockUntil) {
        safeEmit(socket, 'dingbats:joinFailed', { error: 'too-many-attempts', message: 'Too many tries - wait a few seconds and try again' });
        return;
      }
      const r = registry.joinRoom(msg.code, msg.playerId, msg.name);
      if (!r.ok) {
        if (r.error === 'no-such-room' && ++me.joinFails >= MAX_JOIN_FAILS) { me.joinFails = 0; me.lockUntil = now() + JOIN_LOCK_MS; }
        safeEmit(socket, 'dingbats:joinFailed', { error: r.error, message: r.message });
        return;
      }
      me.joinFails = 0;
      me.role = 'player'; me.code = r.room.code; me.pid = msg.playerId;
      refreshPresence(r.room.code);
      safeEmit(socket, 'dingbats:joined', {
        code: r.room.code, playerId: msg.playerId, rejoined: !!r.rejoined, role: r.role,
        seatId: r.seat ? r.seat.id : null, name: r.seat ? r.seat.name : null
      });
      broadcast(r.room.code);
    });

    on('dingbats:claim', playerAct(room => room.claim(me.pid)));

    on('dingbats:correct', readAct((room, pid, isHost) => room.correct(pid, isHost)));
    on('dingbats:wrong', readAct((room, pid, isHost) => room.wrong(pid, isHost)));
    on('dingbats:stump', readAct((room, pid, isHost) => room.stump(pid, isHost)));
    on('dingbats:next-card', readAct((room, pid, isHost) => room.nextCard(pid, isHost)));

    on('dingbats:configure', hostAct((room, m) => room.configure(m)));
    on('dingbats:add', hostAct((room, m) => room.addSeat(m.name)));
    on('dingbats:start', hostAct(room => room.start()));
    /* Challenge-mode host controls: show the hidden card, and +1 a player. */
    on('dingbats:show', hostAct(room => room.show()));
    on('dingbats:score', hostAct((room, m) => room.score(m.seatId || m.id)));
    on('dingbats:reclaim', hostAct(room => room.reclaim()));
    on('dingbats:undo', hostAct(room => room.undo()));
    on('dingbats:reset', hostAct(room => room.reset()));
    on('dingbats:rematch', hostAct(room => room.rematch()));
    /* Removing a seat also unbinds its phone, which is told so it can return to the join screen. */
    on('dingbats:kick', hostAct((room, m) => {
      const seat = room._state.seats.find(s => s.id === m.id) || null;
      const r = room.remove(m.id);
      if (r.ok && seat && seat.pid) {
        conns.forEach(c => {
          if (c.code === room.code && c.role === 'player' && c.pid === seat.pid) {
            safeEmit(c.socket, 'dingbats:kicked', {});
            c.role = null; c.code = null; c.pid = null;
          }
        });
      }
      return r;
    }));
    on('dingbats:close', () => {
      const room = hostRoom();
      if (!room) return;
      const code = room.code;
      conns.forEach(c => { if (c.code === code) { safeEmit(c.socket, 'dingbats:closed', {}); c.role = null; c.code = null; c.pid = null; } });
      registry.remove(code);
    });

    socket.on('disconnect', () => {
      conns.delete(socket.id);
      if (me.code) { refreshPresence(me.code); broadcast(me.code); }
    });
  }

  /* ---- timers ---- */
  function tick() {
    registry.tickAll().forEach(broadcast);
  }

  function sweep() {
    const before = new Set();
    conns.forEach(c => { if (c.code) before.add(c.code); });
    registry.sweep(IDLE_ROOM_MS);
    const occupied = new Set();
    conns.forEach(c => { if (c.code) occupied.add(c.code); });
    registry.codes().forEach(code => {
      const room = registry.get(code);
      if (room && !occupied.has(code) && now() - room.lastActivity > ABANDONED_ROOM_MS) registry.remove(code);
    });
    before.forEach(code => {
      if (registry.get(code)) return;
      conns.forEach(c => {
        if (c.code === code) { safeEmit(c.socket, 'dingbats:closed', {}); c.role = null; c.code = null; c.pid = null; }
      });
    });
  }

  function start() {
    if (tickTimer) return;
    tickTimer = setInterval(tick, opts.tickMs || 500);
    sweepTimer = setInterval(sweep, 10 * 60 * 1000);
    if (tickTimer.unref) tickTimer.unref();
    if (sweepTimer.unref) sweepTimer.unref();
  }

  function stop() {
    clearInterval(tickTimer); clearInterval(sweepTimer);
    tickTimer = null; sweepTimer = null;
  }

  return { attach: attach, start: start, stop: stop, tick: tick, sweep: sweep, registry: registry, _conns: conns };
}

module.exports = { makeDingbatsServer };
