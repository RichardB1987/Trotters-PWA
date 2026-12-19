'use strict';
/*
 * Lost for Words - Socket.IO adapter.
 *
 * Thin glue between sockets and the pure engine: it owns the room registry, the single server
 * timer that ticks every room, and per-socket state projection. All game rules live in engine.js.
 *
 *   host screen  -> lfw:host-create | lfw:host-resume {code}
 *                   lfw:configure | lfw:start | lfw:skip | lfw:advance | lfw:rematch | lfw:restart | lfw:kick {id} | lfw:close
 *   phone        -> lfw:join {code, playerId, name}   (same message rejoins after a reload)
 *                   lfw:responses {answers:[a,b]} | lfw:answer {items} | lfw:vote {answerId}
 *   server       -> lfw:hosted {code} | lfw:joined {...} | lfw:joinFailed {error,message}
 *                   lfw:state {...} (host gets the public view, a phone gets its own view)
 *                   lfw:notice {error,message} (an action was refused) | lfw:closed {}
 */

const engine = require('./engine');

const IDLE_ROOM_MS = 3 * 60 * 60 * 1000;          // any room nobody has touched for 3 hours
const ABANDONED_ROOM_MS = 30 * 60 * 1000;        // a room with nobody connected for 30 minutes
const BUCKET_SIZE = 30;                           // per-socket message burst
const BUCKET_REFILL_PER_SEC = 15;
const MAX_JOIN_FAILS = 8;                         // wrong codes/names before a short lockout
const JOIN_LOCK_MS = 15000;

function makeLostForWordsServer(opts) {
  opts = opts || {};
  const now = opts.now || Date.now;
  const registry = engine.createRegistry({ content: opts.content, rng: opts.rng, now: now, wordsPerPlayer: opts.wordsPerPlayer, maxRooms: opts.maxRooms });
  const conns = new Map();            // socket.id -> { socket, role: 'host'|'player'|null, code, pid }
  let tickTimer = null;
  let sweepTimer = null;

  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const safeEmit = (socket, ev, payload) => { try { socket.emit(ev, payload); } catch (e) { /* ignore */ } };

  function stateFor(conn, room) {
    if (conn.role === 'host') return room.publicState();
    if (conn.role === 'player') return room.playerState(conn.pid) || room.publicState();
    return null;
  }

  function broadcast(code) {
    const room = registry.get(code);
    if (!room) return;
    conns.forEach(conn => {
      if (conn.code !== room.code || !conn.role) return;
      const s = stateFor(conn, room);
      if (s) safeEmit(conn.socket, 'lfw:state', s);
    });
  }

  function refreshPresence(code) {
    const room = registry.get(code);
    if (!room) return;
    let host = false;
    const online = new Set();
    conns.forEach(c => {
      if (c.code !== room.code) return;
      if (c.role === 'host') host = true;
      if (c.role === 'player') online.add(c.pid);
    });
    room.setHostConnected(host);
    room._state.players.forEach(p => {
      if (online.has(p.id) !== p.connected) room.setConnected(p.id, online.has(p.id));
    });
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
        if (t - me.warnedAt > 1000) { me.warnedAt = t; safeEmit(socket, 'lfw:notice', { error: 'slow-down', message: 'Slow down a little!' }); }
        return;
      }
      me.tokens -= 1;
      fn(msg);
    });
    const notice = r => { if (!r.ok) safeEmit(socket, 'lfw:notice', { error: r.error, message: r.message }); return r; };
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
      safeEmit(socket, 'lfw:hosted', { code: room.code });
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

    on('lfw:host-create', () => {
      const existing = me.role === 'host' && registry.get(me.code);
      if (existing) { bindHost(existing); return; }          // never leak a second room for one screen
      const room = registry.createRoom();
      if (!room) { notice({ ok: false, error: 'too-many-rooms', message: 'The server is full of games right now - try again shortly' }); return; }
      bindHost(room);
    });

    on('lfw:host-resume', msg => {
      const room = registry.get(isObj(msg) ? msg.code : '');
      if (!room) { safeEmit(socket, 'lfw:closed', {}); return; }
      bindHost(room);
    });

    on('lfw:join', msg => {
      msg = isObj(msg) ? msg : {};
      if (now() < me.lockUntil) {
        safeEmit(socket, 'lfw:joinFailed', { error: 'too-many-attempts', message: 'Too many tries - wait a few seconds and try again' });
        return;
      }
      const r = registry.joinRoom(msg.code, msg.playerId, msg.name);
      if (!r.ok) {
        if (r.error === 'no-such-room' && ++me.joinFails >= MAX_JOIN_FAILS) { me.joinFails = 0; me.lockUntil = now() + JOIN_LOCK_MS; }
        safeEmit(socket, 'lfw:joinFailed', { error: r.error, message: r.message });
        return;
      }
      me.joinFails = 0;
      me.role = 'player'; me.code = r.room.code; me.pid = msg.playerId;
      refreshPresence(r.room.code);
      safeEmit(socket, 'lfw:joined', { code: r.room.code, playerId: msg.playerId, name: r.player.name, rejoined: r.rejoined });
      broadcast(r.room.code);
    });

    on('lfw:configure', hostAct((room, m) => room.configure(m)));
    on('lfw:start', hostAct(room => room.start()));
    on('lfw:skip', hostAct(room => room.skipPhase()));
    on('lfw:advance', hostAct(room => room.advance()));
    on('lfw:rematch', hostAct(room => room.rematch()));
    on('lfw:restart', hostAct(room => room.restart()));
    on('lfw:kick', hostAct((room, m) => {
      const r = room.remove(m.id);
      if (r.ok) {
        conns.forEach(c => {
          if (c.code === room.code && c.role === 'player' && c.pid === m.id) {
            safeEmit(c.socket, 'lfw:closed', {}); c.role = null; c.code = null; c.pid = null;
          }
        });
      }
      return r;
    }));
    on('lfw:close', () => {
      const room = hostRoom();
      if (!room) return;
      const code = room.code;
      conns.forEach(c => { if (c.code === code) { safeEmit(c.socket, 'lfw:closed', {}); c.role = null; c.code = null; c.pid = null; } });
      registry.remove(code);
    });

    on('lfw:responses', playerAct((room, m) => room.submitResponses(me.pid, m.answers)));
    on('lfw:answer', playerAct((room, m) => room.submitAnswer(me.pid, m.items)));
    on('lfw:vote', playerAct((room, m) => room.vote(me.pid, m.answerId)));

    socket.on('disconnect', () => {
      conns.delete(socket.id);
      if (me.code) { refreshPresence(me.code); broadcast(me.code); }
    });
  }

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
        if (c.code === code) { safeEmit(c.socket, 'lfw:closed', {}); c.role = null; c.code = null; c.pid = null; }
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

module.exports = { makeLostForWordsServer };
