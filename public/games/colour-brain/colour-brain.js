/* Colour Brain: host (lobby + deck/scoreboard). Purely client-side; the phone page is separate (hand.html).
   localStorage keys (all namespaced):  colourBrain:players  colourBrain:session  colourBrain:hostAddress */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  /* Slot labels: every slot shows "Player/Team N" as its placeholder until a name is typed in. */
  function defaultLabel(i) { return 'Player/Team ' + (i + 1); }
  function isDefaultLabel(v) { return /^Player(\/Team)? [1-4]$/.test(String(v || '').trim()); }
  var MAX_SCORE = 999;
  var WIN_TARGET = 10; // an active player reaching this score pops the winner banner
  var FALLBACK_HOST = '192.168.0.242:3000'; // same LAN fallback the other games use

  /* ---------- Host sound cues ----------
     The host screen plays its own feedback: a points ding on any + / - score tap and a card riffle on
     the Reveal Answer / Next Question buttons. The files live in public/sounds/, reached from this page
     as ../../sounds/ (a relative path so hosting from a subpath, e.g. GitHub Pages, keeps working). A
     small pool of Audio players per sound lets quick repeated taps overlap cleanly; each play rewinds
     its own player first and any rejected play() promise (autoplay rules, interrupted playback) is
     swallowed, so audio can never throw or stall the game. */
  var SOUND_FILES = { points: '../../sounds/points-ding.mp3', shuffle: '../../sounds/shuffle.mp3' };
  var SOUND_VOLUME = { points: 0.6, shuffle: 0.55 };
  var SOUND_POOL_SIZE = 4;
  var soundPools = {};

  function playSound(name) {
    try {
      var src = SOUND_FILES[name];
      if (!src) return;
      var pool = soundPools[name];
      if (!pool) {
        pool = { players: [], next: 0 };
        for (var i = 0; i < SOUND_POOL_SIZE; i++) {
          var audio = new Audio(src);
          audio.preload = 'auto';
          pool.players.push(audio);
        }
        soundPools[name] = pool;
      }
      var player = pool.players[pool.next];
      pool.next = (pool.next + 1) % pool.players.length;
      player.volume = SOUND_VOLUME[name] !== undefined ? SOUND_VOLUME[name] : 0.6;
      /* If this pooled player previously failed to load (e.g. a service-worker hiccup mid-tap), reload it
         so a later tap is not silently dropped - an errored <audio> never retries its own fetch. */
      if (player.error) { try { player.load(); } catch (e) { /* ignore */ } }
      try { player.currentTime = 0; } catch (e) { /* not seekable yet - ignore */ }
      var played = player.play();
      if (played && typeof played.catch === 'function') played.catch(function () { /* blocked or interrupted - ignore */ });
    } catch (e) { /* audio must never break the game */ }
  }

  var cards = [];
  var cardsReady = false; // true once cards.json has loaded (Start also waits for 2 named players)

  /* Clean slate each visit: arriving from the Games Hub (or any new navigation) clears the saved players
     and session, so the lobby never carries over old names/scores or offers to "Resume Game". Only a page
     refresh (F5) keeps an in-progress game. */
  function isPageReload() {
    try {
      var nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
      return !!nav && nav.type === 'reload';
    } catch (e) { return false; }
  }
  if (!isPageReload()) { CB.remove('players'); CB.remove('session'); }

  var players = loadPlayers();
  /* session: { started, scores[4], order[], pos, revealed }  (order = shuffled card ids, no repeats until used up) */
  var session = loadSession();

  function loadPlayers() {
    var saved = CB.load('players', null);
    var hasSaved = Array.isArray(saved) && saved.length === 4;
    var out = [];
    for (var i = 0; i < 4; i++) {
      var s = hasSaved && saved[i] ? saved[i] : {};
      /* Only the name is stored; whether a slot is playing is derived from whether that name is blank. */
      out.push({
        name: typeof s.name === 'string' && s.name.trim() ? s.name.slice(0, 16) : ''
      });
    }
    return out;
  }
  function savePlayers() { CB.save('players', players); }

  function loadSession() {
    var s = CB.load('session', null);
    var d = { started: false, scores: [0, 0, 0, 0], order: [], pos: -1, revealed: false, keepPlaying: false };
    if (!s || typeof s !== 'object' || !s.started) return d;
    d.started = true;
    d.scores = [0, 1, 2, 3].map(function (i) { var n = Number(s.scores && s.scores[i]); return isFinite(n) ? Math.max(0, Math.min(MAX_SCORE, Math.floor(n))) : 0; });
    d.order = Array.isArray(s.order) ? s.order.filter(function (n) { return typeof n === 'number'; }) : [];
    d.pos = typeof s.pos === 'number' ? s.pos : -1;
    d.revealed = !!s.revealed;
    /* keepPlaying = true once "Keep Playing" has dismissed the winner banner for this game, so the banner
       does not pop up again (even at 11, 12, ...) until a New Game resets the flag. */
    d.keepPlaying = !!s.keepPlaying;
    return d;
  }
  function saveSession() { CB.save('session', session); }

  /* ---------- Who is playing ----------
     Participation is driven entirely by the name field: a slot is "playing" (active) when its trimmed name
     is non-empty and "sitting out" (inactive) when the name is blank. Untouched slots (still showing the
     "Player/Team N" placeholder) are ignored, so naming two teams gives a two-team game screen with no
     leftover PLAYER 3 / PLAYER 4 panels. */
  function slotNamed(i) { var n = players[i] && players[i].name; return !!(n && String(n).trim()); }
  function inPlay() { var out = []; for (var i = 0; i < players.length; i++) { if (slotNamed(i)) out.push(i); } return out; }
  /* Name shown for a slot: the typed name, or the "Player/Team N" fallback when it is blank. */
  function displayName(i) { var n = players[i] && players[i].name; return n && String(n).trim() ? String(n).trim() : defaultLabel(i); }
  function refreshStartButton() { $('btnStart').disabled = !cardsReady || inPlay().length < 2; }
  function updateHint() {
    var hint = $('slotHint');
    if (!hint) return;
    var n = inPlay().length;
    hint.textContent = n >= 2 ? n + ' players/teams ready' : 'Type a name in at least 2 slots to start (' + n + ' ready)';
    hint.classList.toggle('warn', n < 2);
  }
  /* As a name is typed or cleared the card's active look updates in place (no re-render, so the caret never jumps). */
  function syncSlotActive(input) {
    var card = input.closest ? input.closest('.lslot') : null;
    if (card) card.classList.toggle('off', !slotNamed(+input.dataset.i));
  }

  /* ---------- Lobby ---------- */
  function renderLobby() {
    $('slots').innerHTML = players.map(function (p, i) {
      /* No manual Playing / Sitting out pill: a slot is active simply when it has a name. */
      var active = slotNamed(i);
      return '<div class="lslot' + (active ? '' : ' off') + '">' +
        '<span class="lbadge">' + CB.playerBadge(i) + '</span>' +
        '<input type="text" maxlength="16" value="' + escapeAttr(p.name) + '" placeholder="' + defaultLabel(i) + '" data-i="' + i + '" aria-label="Name for ' + defaultLabel(i) + '" autocomplete="off">' +
        '</div>';
    }).join('');
    var note = $('resumeNote');
    if (session.started) {
      note.hidden = false;
      note.innerHTML = 'A game is in progress. ';
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'cb-btn sun'; b.textContent = 'Resume Game'; b.style.marginLeft = '0.5rem';
      b.addEventListener('click', function () { showDeck(); });
      note.appendChild(b);
    } else { note.hidden = true; note.innerHTML = ''; }
    refreshStartButton();
    updateHint();
  }
  function escapeAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
  function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  $('slots').addEventListener('input', function (e) {
    var i = e.target.dataset && e.target.dataset.i;
    if (i == null || e.target.tagName !== 'INPUT') return;
    players[+i].name = e.target.value.slice(0, 16);
    savePlayers();
    syncSlotActive(e.target);
    refreshStartButton();
    updateHint();
  });
  /* Blank means "no name yet": leave the field empty so the Player/Team N placeholder shows as the fallback
     instead of storing a fake default name. */
  $('slots').addEventListener('change', function (e) {
    if (e.target.tagName !== 'INPUT') return;
    var i = +e.target.dataset.i, v = e.target.value.slice(0, 16);
    players[i].name = v.trim() ? v : '';
    e.target.value = players[i].name;
    savePlayers();
    syncSlotActive(e.target);
    refreshStartButton();
    updateHint();
  });
  /* Tapping a slot that still holds a default "Player/Team N" label selects it, so a new name can be typed
     straight in without backspacing first. (Fresh slots use a placeholder, which typing already replaces.)
     The select is deferred a tick because focusing an input places its caret after the focusin event. */
  $('slots').addEventListener('focusin', function (e) {
    if (e.target.tagName !== 'INPUT' || !isDefaultLabel(e.target.value)) return;
    var inp = e.target;
    setTimeout(function () { try { inp.select(); } catch (err) { /* ignore */ } }, 0);
  });
  /* ---------- Deck helpers ---------- */
  function shuffleIds(lastId) {
    var ids = cards.map(function (c) { return c.id; });
    for (var i = ids.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = ids[i]; ids[i] = ids[j]; ids[j] = t; }
    if (lastId != null && ids.length > 1 && ids[0] === lastId) { var k = ids[0]; ids[0] = ids[1]; ids[1] = k; }
    return ids;
  }
  function cardById(id) { for (var i = 0; i < cards.length; i++) if (cards[i].id === id) return cards[i]; return null; }
  function currentCard() { return session.pos >= 0 && session.pos < session.order.length ? cardById(session.order[session.pos]) : null; }

  function startGame() {
    if (!cards.length) { CB.toast('Questions are still loading'); return; }
    if (inPlay().length < 2) { CB.toast('Type a name for at least 2 players/teams to start'); return; }
    /* New game: a fresh Fisher-Yates shuffle of the whole deck every time (and never the previous game's
       opening card), so the order does not repeat the last game. Within a session each card is dealt once
       before any repeat, then the deck is reshuffled. */
    var prevFirst = session.order.length ? session.order[0] : null;
    session = { started: true, scores: [0, 0, 0, 0], order: shuffleIds(prevFirst), pos: -1, revealed: false, keepPlaying: false };
    saveSession();
    showDeck();
  }

  function nextQuestion() {
    if (!cards.length) return;
    var last = session.pos >= 0 ? session.order[session.pos] : null;
    session.pos++;
    if (session.pos >= session.order.length) { session.order = shuffleIds(last); session.pos = 0; } // deck used up: reshuffle
    session.revealed = false;
    saveSession();
    renderDeck();
  }

  function revealAnswer() {
    if (!currentCard() || session.revealed) return;
    session.revealed = true;
    saveSession();
    renderDeck();
  }

  function changeScore(i, delta) {
    if (!slotNamed(i)) return;
    var before = session.scores[i];
    session.scores[i] = Math.max(0, Math.min(MAX_SCORE, before + delta));
    if (session.scores[i] === before) return;
    saveSession();
    playSound('points');
    renderScores(i);
  }

  /* ---------- Deck screen ---------- */
  function buildSlots() {
    var stage = $('stage');
    Array.prototype.slice.call(stage.querySelectorAll('.pslot')).forEach(function (n) { n.remove(); });
    /* Only the active, named slots come onto the game screen (minimum 2 is enforced before starting).
       The count-2/3/4 + posN classes let the CSS lay 2, 3 or 4 player panels out cleanly around the deck. */
    var ids = inPlay();
    stage.classList.remove('count-2', 'count-3', 'count-4');
    if (ids.length >= 2 && ids.length <= 4) stage.classList.add('count-' + ids.length);
    ids.forEach(function (i, pos) {
      var name = displayName(i);
      var el = document.createElement('div');
      el.className = 'pslot pos' + pos;
      el.dataset.i = i;
      el.innerHTML =
        '<span class="sbadge">' + CB.playerBadge(i) + '</span>' +
        '<span class="sname">' + escapeHtml(name) + '</span>' +
        '<span class="sscore" aria-live="polite">' + session.scores[i] + '</span>' +
        '<span class="sbtns">' +
        '<button type="button" class="cb-btn pink" data-d="-1" aria-label="Minus one for ' + escapeAttr(name) + '">&minus;</button>' +
        '<button type="button" class="cb-btn go" data-d="1" aria-label="Plus one for ' + escapeAttr(name) + '">+</button></span>';
      stage.appendChild(el);
    });
    renderLeaders();
    updateWinnerBanner();
  }

  /* ---------- Leader highlight ----------
     The score panel box(es) of the current leader glow with a gold ring (see .pslot.is-leader in the CSS).
     A player only counts as a leader once the top score is above 0, so a fresh 0-0 game lights nobody.
     When one player is out in front only their box lights; when two or more are tied on the top score
     every tied box lights, until someone takes an outright lead. Only players on the screen are counted. */
  function leaderSlots() {
    var ids = inPlay();
    var best = 0;
    ids.forEach(function (i) { if (session.scores[i] > best) best = session.scores[i]; });
    if (best <= 0) return [];
    return ids.filter(function (i) { return session.scores[i] === best; });
  }
  function renderLeaders() {
    var leaders = leaderSlots();
    Array.prototype.forEach.call(document.querySelectorAll('.pslot'), function (el) {
      el.classList.toggle('is-leader', leaders.indexOf(+el.dataset.i) > -1);
    });
  }

  /* ---------- Winner banner ----------
     When an active player's score reaches the win target (10) the celebratory banner pops up, listing
     EVERY tied winner at the top score. "Keep Playing" sets session.keepPlaying = true, which dismisses
     the banner for the rest of this game: it never pops up again on later score changes (11, 12, ...)
     until a New Game clears the flag. "New Game" resets scores and deals a fresh deck, and a new game
     always starts with keepPlaying = false so the 10-point banner works normally again. */
  function topScore() {
    var ids = inPlay(), best = 0;
    ids.forEach(function (i) { if (session.scores[i] > best) best = session.scores[i]; });
    return best;
  }
  function winnerSlots() {
    var best = topScore();
    if (best < WIN_TARGET) return [];
    return inPlay().filter(function (i) { return session.scores[i] === best; });
  }
  function updateWinnerBanner() {
    var el = $('winnerBanner');
    if (!el) return;
    var winners = winnerSlots();
    if (!winners.length || session.keepPlaying) { el.hidden = true; return; }
    $('winnerTitle').textContent = winners.length > 1 ? 'Tied Winners!' : 'Winner!';
    $('winnerSub').textContent = 'Reached ' + topScore() + ' points';
    $('winnerList').innerHTML = winners.map(function (i) {
      return '<div class="winner-row">' +
        '<span class="wbadge">' + CB.playerBadge(i) + '</span>' +
        '<span class="wname">' + escapeHtml(displayName(i)) + '</span>' +
        '<span class="wscore">' + session.scores[i] + '</span></div>';
    }).join('');
    el.hidden = false;
  }
  function keepPlaying() {
    session.keepPlaying = true;
    saveSession();
    updateWinnerBanner();
  }

  function renderScores(bumped) {
    Array.prototype.forEach.call(document.querySelectorAll('.pslot'), function (el) {
      var i = +el.dataset.i;
      el.querySelector('.sscore').textContent = session.scores[i];
      if (i === bumped) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
    });
    renderLeaders();
    updateWinnerBanner();
  }

  function swatchHtml(c) {
    return c.swatches.map(function (col, n) {
      var r = ((n % 2 ? 1 : -1) * (3 + (n * 2) % 5));
      return '<i style="--n:' + n + ';--r:' + r + 'deg;background-color:' + CB.HEX[col] + ';background-image:' + CB.PATTERNS[col] + ';" title="' + col + '"></i>';
    }).join('');
  }

  function renderDeck() {
    var c = currentCard();
    $('deckNum').textContent = c ? c.swatches.length : '?';
    $('slipNum').textContent = c ? c.swatches.length : '?';
    $('deckWrap').classList.toggle('revealed', !!(c && session.revealed));
    $('answerSlip').setAttribute('aria-hidden', !(c && session.revealed));
    if (!c) {
      $('deckQ').innerHTML = '<span class="empty">Tap Next Question</span>';
      $('deckAns').innerHTML = '';
    } else {
      $('deckQ').innerHTML = '<span>' + escapeHtml(c.question) + '</span>';
      $('deckAns').innerHTML =
        '<div class="sw">' + swatchHtml(c) + '</div>' +
        '<div class="txt">' + escapeHtml(c.answerText) + '</div>' +
        (c.note ? '<div class="note">' + escapeHtml(c.note) + '</div>' : '');
      fitQuestion();
      fitAnswer();
    }
    $('btnReveal').disabled = !c || session.revealed;
    $('btnReveal').textContent = c && session.revealed ? 'Answer Shown' : 'Reveal Answer';
    /* Next Question is gated: with a question on the table it stays disabled until that answer is revealed
       (Reveal Answer, a tap, or an upward drag). Before the first question is drawn it is enabled, so the
       first "First Question" draw still works. */
    $('btnNext').disabled = !!(c && !session.revealed);
    $('btnNext').textContent = c ? 'Next Question' : 'First Question';
    var left = session.order.length - Math.max(0, session.pos + 1);
    $('deckCount').textContent = c ? 'Question ' + (session.pos + 1) + ' of ' + session.order.length + ' \u00b7 ' + left + ' left' : cards.length + ' questions ready';
  }

  /* Shrink long questions so they stay inside the window (container query units are the starting size). */
  function fitQuestion() {
    var q = $('deckQ');
    if (!q.firstElementChild) return;
    var size = 8, guard = 0;
    q.style.fontSize = size + 'cqw';
    while ((q.scrollHeight > q.clientHeight + 1 || q.scrollWidth > q.clientWidth + 1) && size > 3 && guard++ < 30) { size -= 0.4; q.style.fontSize = size + 'cqw'; }
  }

  /* Keep the answer inside the visible part of the pulled-out card: the top slot only shows --slide of the slip,
     so the swatches/answer/notes shrink only when a busy card (several swatches + a long answer + a note) would
     overrun that window. Common cards keep the full, big starting size. */
  function fitAnswer() {
    var ans = $('deckAns');
    var txt = ans.querySelector('.txt');
    if (!txt) return;
    var note = ans.querySelector('.note');
    var slip = $('answerSlip');
    var notch = slip.querySelector('.aslip-notch');
    var slide = parseFloat(getComputedStyle(slip).getPropertyValue('--slide')) / 100;
    if (!isFinite(slide) || slide <= 0) slide = 0.48;
    var visible = slip.offsetHeight * slide - (notch ? notch.offsetHeight : 0);
    var t = 9, n = 5, guard = 0;
    txt.style.fontSize = t + 'cqw';
    if (note) note.style.fontSize = n + 'cqw';
    while (ansContentHeight(ans) > visible - 2 && t > 3.4 && guard++ < 40) {
      t -= 0.3; n = Math.max(2.8, n - 0.18);
      txt.style.fontSize = t + 'cqw';
      if (note) note.style.fontSize = n + 'cqw';
    }
  }
  /* Laid-out height of the answer contents (offsetHeight ignores the swatches' scale-in animation). */
  function ansContentHeight(ans) {
    var cs = getComputedStyle(ans);
    var gap = parseFloat(cs.rowGap) || 0;
    var h = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    var kids = ans.children;
    for (var i = 0; i < kids.length; i++) h += kids[i].offsetHeight;
    if (kids.length > 1) h += gap * (kids.length - 1);
    return h;
  }

  function showDeck() {
    $('lobby').hidden = true; $('deck-screen').hidden = false;
    buildSlots(); renderDeck();
    requestAnimationFrame(function () { fitQuestion(); fitAnswer(); });
  }
  function showLobby() {
    $('deck-screen').hidden = true; $('lobby').hidden = false;
    $('winnerBanner').hidden = true;
    renderLobby();
  }

  $('stage').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-d]');
    if (!b || b.disabled) return;
    changeScore(+b.closest('.pslot').dataset.i, +b.dataset.d);
  });
  $('btnStart').addEventListener('click', startGame);
  $('btnLobby').addEventListener('click', showLobby);
  /* Both deck buttons are disabled unless the action is valid (Reveal Answer once the answer is shown,
     Next Question while a question is still face down), so a click here is always a real action. */
  $('btnNext').addEventListener('click', function () { playSound('shuffle'); nextQuestion(); });
  $('btnReveal').addEventListener('click', function () { playSound('shuffle'); revealAnswer(); });
  /* Winner banner: Keep Playing dismisses it for the rest of the game; New Game resets scores and re-deals. */
  $('btnKeepPlaying').addEventListener('click', keepPlaying);
  $('btnNewGame').addEventListener('click', function () { $('winnerBanner').hidden = true; startGame(); });

  /* Tap or drag upward on the deck / top slot to reveal the answer (touchscreen friendly). */
  var slipDrag = null;
  $('deckWrap').addEventListener('pointerdown', function (e) {
    if ($('deckWrap').classList.contains('revealed')) return;
    slipDrag = { y: e.clientY, id: e.pointerId };
  });
  $('deckWrap').addEventListener('pointerup', function (e) {
    if (!slipDrag) return;
    var up = slipDrag.y - e.clientY; // positive means dragged upward
    slipDrag = null;
    if (up > -14) revealAnswer(); // a tap or an upward drag reveals; a clear downward drag cancels
  });
  $('deckWrap').addEventListener('pointercancel', function () { slipDrag = null; });

  window.addEventListener('resize', function () { if (!$('deck-screen').hidden) { fitQuestion(); fitAnswer(); } });

  /* ---------- QR modal ---------- */
  function isLocalHostName(h) { return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1'; }

  /* hand.html resolved against THIS page, so it works on a LAN IP or a GitHub Pages subpath. */
  function handUrl() {
    var u = new URL('hand.html', window.location.href);
    if (isLocalHostName(u.hostname)) {
      var addr = ($('qrHost').value || '').trim();
      if (addr) {
        var clean = addr.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
        try { u = new URL(u.pathname + u.search, window.location.protocol + '//' + clean); } catch (err) { /* keep localhost link */ }
      }
    }
    return u.href;
  }

  function renderQr() {
    $('qrWarn').hidden = !isLocalHostName(window.location.hostname);
    var url = handUrl();
    $('qrUrl').textContent = url;
    var svg = window.CBQR ? window.CBQR.svg(url) : '';
    $('qrBox').innerHTML = svg && svg.indexOf('<svg') === 0 ? svg : '<p style="margin:1rem;font-weight:800">Link too long for a QR code. Use Copy link instead.</p>';
  }

  function openQr() { $('qrHost').value = CB.load('hostAddress', FALLBACK_HOST); $('qrModal').hidden = false; renderQr(); $('qrClose').focus(); }
  function closeQr() { $('qrModal').hidden = true; }

  $('btnQr').addEventListener('click', openQr);
  $('btnQr2').addEventListener('click', openQr);
  $('qrClose').addEventListener('click', closeQr);
  $('qrModal').addEventListener('click', function (e) { if (e.target === $('qrModal')) closeQr(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('qrModal').hidden) closeQr(); });
  $('qrHost').addEventListener('input', function () { CB.save('hostAddress', $('qrHost').value.trim()); renderQr(); });
  $('qrCopy').addEventListener('click', function () {
    var url = $('qrUrl').textContent;
    function fallback() {
      var r = document.createRange(); r.selectNodeContents($('qrUrl'));
      var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      var ok = false; try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      CB.toast(ok ? 'Link copied' : 'Press and hold the link to copy');
    }
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(url).then(function () { CB.toast('Link copied'); }, fallback);
    else fallback();
  });

  /* ---------- Rules modal (host game screen only) ----------
     The RULES pill lives on the deck screen's top bar (never the lobby). Opening or closing this modal only
     toggles a hidden attribute, so scores, the current card, the revealed state and the winner banner are
     never touched. It closes from the x button, the Close button, a backdrop tap or Escape. */
  function openRules() { $('rulesModal').hidden = false; $('rulesCloseX').focus(); }
  function closeRules() { $('rulesModal').hidden = true; $('btnRules').focus(); }

  $('btnRules').addEventListener('click', openRules);
  $('rulesCloseX').addEventListener('click', closeRules);
  $('rulesClose').addEventListener('click', closeRules);
  $('rulesModal').addEventListener('click', function (e) { if (e.target === $('rulesModal')) closeRules(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('rulesModal').hidden) closeRules(); });

  /* ---------- Start-up ---------- */
  $('lobbyLogo').innerHTML = CB.logoHtml(5.6);
  $('deckLogo').innerHTML = CB.logoHtml(1);
  $('btnStart').disabled = true;
  renderLobby();

  fetch('./cards.json', { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (data) {
      cards = (data.cards || []).filter(function (c) { return c && typeof c.id === 'number' && c.question && Array.isArray(c.swatches) && c.swatches.length; });
      if (!cards.length) throw new Error('empty');
      // Drop saved ids that no longer exist so an old session can never point at a missing card.
      if (session.started) {
        session.order = session.order.filter(function (id) { return !!cardById(id); });
        if (!session.order.length) session = { started: false, scores: [0, 0, 0, 0], order: [], pos: -1, revealed: false, keepPlaying: false };
        else if (session.pos >= session.order.length) session.pos = session.order.length - 1;
        saveSession();
      }
      cardsReady = true;
      renderLobby();
    })
    .catch(function () { CB.toast('Could not load cards.json'); });

  CB.registerSw();
  window.__cbHost = { get session() { return session; }, get cards() { return cards; }, get players() { return players; } };
})();
