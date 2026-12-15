/* F*CK: THE GAME - phone controller.
   Opens straight up as the shared "table flipper": one giant FLIP CARD button with a live
   status line and nothing else, so the phone can sit in the middle of the table without a
   stray mistake button being hit. No name, no join step - the phone sits in the 'fck' room
   as a watcher (fck:watch) so the host's live state reaches it, and it only sends the host
   action (fck:action: flip) plus the sync request. The host owns the game. */
(function () {
  'use strict';
  var socket = io();
  function $(id) { return document.getElementById(id); }

  var elPadStatus = $('padStatus');
  var elFlip = $('flipBtn');

  var locked = true;
  var started = false;
  var lastState = null;

  function buzz(pattern) { try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* ignore */ } }

  /* Hold the screen awake for the whole game, if the browser allows it. */
  function requestWakeLock() {
    try {
      if (navigator.wakeLock && navigator.wakeLock.request) {
        navigator.wakeLock.request('screen').catch(function () { /* unsupported / denied */ });
      }
    } catch (e) { /* ignore */ }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && started) requestWakeLock();
  });

  /* ---------------- the table flipper ---------------- */
  /* Sit in the 'fck' room so the host's live state reaches this phone (it is never added to
     the player roster), then ask the host to re-send the live state, so a phone that opens
     mid-game is unlocked straight away and shows whose turn it is. */
  function watchRoom() { socket.emit('fck:watch'); }
  function syncState() { socket.emit('fck:action', { to: 'host', action: 'sync' }); }
  function openFlipper() {
    watchRoom();
    syncState();
    renderPadStatus();
    requestWakeLock();
  }

  function setPadLock(state) {
    locked = !!state;
    elFlip.disabled = locked;
  }
  /* The pad status is rendered from the last host state, so a late 'fck:started'
     can never clobber the live "X's turn" line. */
  function renderPadStatus() {
    if (!lastState) { elPadStatus.textContent = 'Waiting for the host\u2026'; return; }
    if (lastState.phase === 'lobby') { elPadStatus.textContent = 'Waiting for the host to start\u2026'; return; }
    if (lastState.phase === 'over') { elPadStatus.textContent = 'Game over'; return; }
    var who = lastState.turnName ? lastState.turnName + "'s turn" : 'Waiting';
    elPadStatus.textContent = lastState.locked
      ? 'Resolving on the big screen\u2026'
      : who + ' \u00b7 Centre pile ' + (lastState.centre || 0);
  }

  elFlip.addEventListener('click', function () {
    if (locked) return;
    buzz(30);
    socket.emit('fck:action', { to: 'host', action: 'flip' });
  });

  /* ---------------- socket ---------------- */
  socket.on('connect', function () {
    watchRoom();
    syncState();
  });
  socket.on('fck:started', function () {
    started = true;
    setPadLock(false);
    renderPadStatus();
    requestWakeLock();
  });
  socket.on('fck:state', function (s) {
    if (!s) return;
    lastState = s;
    if (s.phase === 'play' || s.phase === 'mistake') started = true;
    setPadLock(s.locked);
    renderPadStatus();
  });
  socket.on('fck:reset', function () {
    started = false;
    lastState = null;
    setPadLock(true);
    openFlipper();          // back to a clean table flipper, ready for the next game
  });
  socket.on('disconnect', function () {
    setPadLock(true);
    elPadStatus.textContent = 'Reconnecting\u2026';
  });

  /* ---------------- init ---------------- */
  setPadLock(true);       // the pad starts locked and unlocks on the host's first live state
  openFlipper();
})();
