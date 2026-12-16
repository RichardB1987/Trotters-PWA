/* Colour Brain: phone Player Hand view. Works 100% locally (no connection to the host).
   Round state is kept in localStorage ("colourBrain:hand") so a refresh cannot re-roll Colour Capture.

   State rules (so actions never conflict):
   - Colour Capture: once per round. Keeps 3 random playable cards, removes the rest (8 of 11 on a fresh hand).
   - Colour Blind:   once per round. All cards turn face down and swap places; Lock In still works.
   - Colour Steal:   repeatable in a round. Tap it, then tap a colour to remove it. Never below 1 playable card.
   - Any action can be used again in a later round (Clear / Next Round resets everything).
   - Locked: actions and cards are frozen; only Clear / Next Round works.
   - Tapping Capture / Blind while Steal is armed simply cancels the armed Steal first. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var COLOURS = CB.COLOURS;
  var KEEP_AFTER_CAPTURE = 3;

  /* Display-only aliases: the internal keys stay "Yellow"/"Grey" so picking,
     stealing, capture and reveal matching all keep working; only the phone
     label shown to the player changes. */
  var ALIAS = { Yellow: 'Gold', Grey: 'Silver' };
  function labelHtml(colour) {
    return colour + (ALIAS[colour] ? '<small class="sub">' + ALIAS[colour] + '</small>' : '');
  }

  /* ---------- Phone-local sounds (Web Audio) ----------
     The phone plays its own feedback: a ding on any colour card and the action-card sound on the three
     action buttons. The files live in public/sounds/, reached from this page as ../../sounds/ (a relative
     path so hosting from a subpath, e.g. GitHub Pages, keeps working).

     iOS Safari is fussy about <audio>: a pool of Audio elements can silently drop or miss quick repeat
     taps, and playback stays locked until a real user gesture. So instead of an Audio pool we fetch and
     decode each clip ONCE into an in-memory AudioBuffer, then spawn a lightweight AudioBufferSourceNode
     on every tap. The AudioContext is created lazily, resumed on the first pointerdown / touchstart /
     click (iOS only unlocks audio from a real gesture), and because each tap makes a brand-new one-shot
     source, rapid taps overlap cleanly and are never missed. If AudioContext is unavailable we fall back
     to the old pooled <audio> approach so the hand still makes its sounds. */
  var SOUND_FILES = { ding: '../../sounds/ding.mp3', action: '../../sounds/action-card.mp3' };
  var SOUND_VOLUME = { ding: 0.6, action: 0.6 };
  var audioCtx = null;
  var audioBuffers = {};   // name -> decoded AudioBuffer (loaded once)
  var audioLoading = {};   // name -> Promise while a clip is being fetched/decoded
  var audioUnlocked = false;

  function getAudioCtx() {
    if (audioCtx) return audioCtx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { audioCtx = new AC(); } catch (e) { audioCtx = null; }
    return audioCtx;
  }

  function loadBuffer(name) {
    var ctx = getAudioCtx();
    var src = SOUND_FILES[name];
    if (!ctx || !src) return null;
    if (audioBuffers[name]) return Promise.resolve(audioBuffers[name]);
    if (audioLoading[name]) return audioLoading[name];
    var p = fetch(src)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
      .then(function (arr) {
        return new Promise(function (resolve, reject) {
          var settled = false;
          var ok = function (buf) { if (!settled) { settled = true; resolve(buf); } };
          var bad = function (err) { if (!settled) { settled = true; reject(err); } };
          try { ctx.decodeAudioData(arr, ok, bad); } catch (e) { bad(e); }
        });
      })
      .then(function (buf) { audioBuffers[name] = buf; return buf; })
      .catch(function () { audioLoading[name] = null; return null; });
    audioLoading[name] = p;
    return p;
  }

  function preloadSounds() { loadBuffer('ding'); loadBuffer('action'); }

  /* Fallback used only when Web Audio is unavailable: the old pooled <audio> players. */
  var FALLBACK_POOL_SIZE = 4;
  var fallbackPools = {};
  function playFallback(name) {
    try {
      var src = SOUND_FILES[name];
      if (!src) return;
      var pool = fallbackPools[name];
      if (!pool) {
        pool = { players: [], next: 0 };
        for (var i = 0; i < FALLBACK_POOL_SIZE; i++) { var a = new Audio(src); a.preload = 'auto'; pool.players.push(a); }
        fallbackPools[name] = pool;
      }
      var player = pool.players[pool.next];
      pool.next = (pool.next + 1) % pool.players.length;
      if (player.error) { try { player.load(); } catch (e) { /* ignore */ } }
      player.volume = SOUND_VOLUME[name] !== undefined ? SOUND_VOLUME[name] : 0.6;
      try { player.currentTime = 0; } catch (e) { /* not seekable yet - ignore */ }
      var played = player.play();
      if (played && typeof played.catch === 'function') played.catch(function () { /* blocked or interrupted - ignore */ });
    } catch (e) { /* audio must never break the hand */ }
  }

  function playSound(name) {
    try {
      var ctx = getAudioCtx();
      if (!ctx) { playFallback(name); return; }
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* ignore */ } }
      var buf = audioBuffers[name];
      if (!buf) { loadBuffer(name); return; } // not decoded yet: start loading, nothing to play this tap
      var source = ctx.createBufferSource();
      source.buffer = buf;
      var gain = ctx.createGain();
      gain.gain.value = SOUND_VOLUME[name] !== undefined ? SOUND_VOLUME[name] : 0.6;
      source.connect(gain); gain.connect(ctx.destination);
      source.start(0);
    } catch (e) { /* audio must never break the hand */ }
  }

  /* Resume/unlock the AudioContext on the first real user gesture (required by iOS Safari), then warm
     the clip cache so the very first tap already has its buffer. */
  function unlockAudio() {
    var ctx = getAudioCtx();
    if (ctx && ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* ignore */ } }
    if (!audioUnlocked) { audioUnlocked = true; preloadSounds(); }
  }
  ['pointerdown', 'touchstart', 'click'].forEach(function (evt) {
    document.addEventListener(evt, unlockAudio, { passive: true });
  });
  preloadSounds();

  function fresh() {
    return { selected: [], removed: [], blind: false, captured: false, stealArmed: false, locked: false, order: COLOURS.slice() };
  }

  function sanitise(s) {
    var d = fresh();
    if (!s || typeof s !== 'object') return d;
    function list(a) { return Array.isArray(a) ? a.filter(function (c, i) { return COLOURS.indexOf(c) > -1 && a.indexOf(c) === i; }) : []; }
    d.removed = list(s.removed);
    d.selected = list(s.selected).filter(function (c) { return d.removed.indexOf(c) === -1; });
    d.blind = !!s.blind; d.captured = !!s.captured; d.locked = !!s.locked && d.selected.length > 0; d.stealArmed = !!s.stealArmed && !d.locked;
    var o = list(s.order);
    d.order = o.length === COLOURS.length ? o : COLOURS.slice();
    return d;
  }

  var state = sanitise(CB.load('hand', null));

  function playable() { return COLOURS.filter(function (c) { return state.removed.indexOf(c) === -1; }); }
  function persist() { CB.save('hand', state); }

  function shuffle(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  /* ---------- Actions ---------- */
  function guard() {
    if (state.locked) { CB.toast('Locked in. Tap Clear / Next Round first.'); return false; }
    return true;
  }

  function doCapture() {
    if (!guard()) return;
    state.stealArmed = false;
    if (state.captured) { CB.toast('Colour Capture already used this round'); persist(); render(); return; }
    var p = playable();
    if (p.length <= KEEP_AFTER_CAPTURE) { CB.toast('Only ' + p.length + ' colours left to play'); persist(); render(); return; }
    var keep = shuffle(p).slice(0, KEEP_AFTER_CAPTURE);
    state.removed = COLOURS.filter(function (c) { return keep.indexOf(c) === -1; });
    state.selected = state.selected.filter(function (c) { return keep.indexOf(c) > -1; });
    state.captured = true;
    persist(); render();
    CB.toast('Colour Capture! ' + KEEP_AFTER_CAPTURE + ' colours left');
  }

  function doBlind() {
    if (!guard()) return;
    state.stealArmed = false;
    if (state.blind) { CB.toast('Already blind this round'); persist(); render(); return; }
    state.blind = true;
    state.order = shuffle(COLOURS); // blind means you cannot rely on where a colour sits
    persist(); render();
    CB.toast('Colour Blind! Pick without peeking');
  }

  function doSteal() {
    if (!guard()) return;
    if (state.stealArmed) { state.stealArmed = false; persist(); render(); return; }
    if (playable().length <= 1) { CB.toast('Only 1 colour left. Cannot steal more'); return; }
    state.stealArmed = true;
    persist(); render();
  }

  function tapCard(colour) {
    if (state.locked) return;
    if (state.removed.indexOf(colour) > -1) return;
    if (state.stealArmed) {
      if (playable().length <= 1) { state.stealArmed = false; CB.toast('Only 1 colour left'); persist(); render(); return; }
      state.removed.push(colour);
      state.selected = state.selected.filter(function (c) { return c !== colour; });
      state.stealArmed = false;
      persist(); render();
      CB.toast(state.blind ? 'Colour removed' : colour + ' removed');
      return;
    }
    var i = state.selected.indexOf(colour);
    if (i > -1) state.selected.splice(i, 1); else state.selected.push(colour);
    persist(); render();
  }

  function lockIn() {
    if (state.locked) return;
    if (!state.selected.length) { CB.toast('Pick at least one colour first'); return; }
    state.stealArmed = false; state.locked = true;
    persist(); render();
  }

  function clearRound() {
    state = fresh();
    persist(); render();
  }

  /* ---------- Rendering ---------- */
  function isLight(c) { return c === 'Yellow' || c === 'White'; }

  function cardHtml(colour) {
    var gone = state.removed.indexOf(colour) > -1;
    var sel = state.selected.indexOf(colour) > -1;
    var cls = 'card';
    var label = labelHtml(colour);
    var style = '';
    if (gone) { cls += ' gone'; if (state.blind) label = '\u2715'; }
    else if (state.blind) { cls += ' back'; label = '?'; if (sel) cls += ' sel'; }
    else {
      style = CB.faceStyle(colour);
      if (isLight(colour)) cls += ' lightface';
      if (sel) cls += ' sel';
    }
    if (state.stealArmed && !gone) cls += ' steal-target';
    var aria = gone ? 'Removed' : (state.blind ? 'Hidden colour' : colour) + (sel ? ', selected' : '');
    return '<button type="button" class="' + cls + '" data-colour="' + colour + '" style="' + style + '"' +
      (gone || state.locked ? ' disabled' : '') + ' aria-label="' + aria + '" aria-pressed="' + (sel ? 'true' : 'false') + '">' +
      '<span class="lbl">' + label + '</span></button>';
  }

  function render() {
    $('grid').innerHTML = state.order.map(cardHtml).join('');

    var steal = $('btnSteal'), cap = $('btnCapture'), bl = $('btnBlind');
    steal.classList.toggle('on', state.stealArmed); steal.setAttribute('aria-pressed', String(state.stealArmed));
    cap.classList.toggle('on', state.captured); cap.setAttribute('aria-pressed', String(state.captured));
    bl.classList.toggle('on', state.blind); bl.setAttribute('aria-pressed', String(state.blind));
    [cap, bl, steal].forEach(function (b) { b.disabled = state.locked; });
    $('banner').hidden = !state.stealArmed;

    var chips = [];
    chips.push('<span class="chip">' + playable().length + ' of ' + COLOURS.length + ' colours in play</span>');
    chips.push('<span class="chip">' + state.selected.length + ' picked</span>');
    if (state.captured) chips.push('<span class="chip fx">Captured</span>');
    if (state.blind) chips.push('<span class="chip fx">Blind</span>');
    if (state.locked) chips.push('<span class="chip fx">Locked in</span>');
    $('status').innerHTML = chips.join('');

    $('btnLock').disabled = state.locked || !state.selected.length;

    var rv = $('reveal');
    if (state.locked) {
      var chosen = COLOURS.filter(function (c) { return state.selected.indexOf(c) > -1; });
      rv.innerHTML = chosen.map(function (c) {
        return '<div class="rv' + (isLight(c) ? ' lightface' : '') + '" style="' + CB.faceStyle(c) + '">' + labelHtml(c) + '</div>';
      }).join('') + '<div class="rvbar"><button type="button" class="cb-btn dark" id="btnClear2">Clear / Next Round</button></div>';
      rv.hidden = false;
      $('btnClear2').addEventListener('click', clearRound);
    } else {
      rv.hidden = true; rv.innerHTML = '';
    }
  }

  /* ---------- Wiring ---------- */
  $('logo').innerHTML = CB.logoHtml(2.6);
  $('grid').addEventListener('click', function (e) {
    var b = e.target.closest('.card');
    if (b && b.dataset.colour) { playSound('ding'); tapCard(b.dataset.colour); }
  });
  $('btnCapture').addEventListener('click', function () { playSound('action'); doCapture(); });
  $('btnBlind').addEventListener('click', function () { playSound('action'); doBlind(); });
  $('btnSteal').addEventListener('click', function () { playSound('action'); doSteal(); });
  $('btnLock').addEventListener('click', lockIn);
  $('btnClear').addEventListener('click', clearRound);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.stealArmed) { state.stealArmed = false; persist(); render(); }
  });

  CB.registerSw();
  render();
  window.__cbHand = { get state() { return state; }, render: render };
})();
