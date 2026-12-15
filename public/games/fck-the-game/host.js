/* F*CK: THE GAME - host display engine.
   The host owns the whole game (hands, centre pile, turn order, the Stroop deck);
   server.js only holds the live lobby roster and relays messages over the 'fck'
   Socket.IO room, so there is no duplicate server and nothing else in the app is touched. */
(function () {
  'use strict';

  var socket = io();

  /* ================= card colours (never black as a background) ================= */
  var COLOURS = [
    { name: 'RED',    hex: '#E53935' },
    { name: 'BLUE',   hex: '#1E88E5' },
    { name: 'GREEN',  hex: '#43A047' },
    { name: 'YELLOW', hex: '#FDD835' },
    { name: 'ORANGE', hex: '#FB8C00' },
    { name: 'PINK',   hex: '#EC407A' },
    { name: 'PURPLE', hex: '#8E24AA' },
    { name: 'BROWN',  hex: '#6D4C41' }
  ];
  var BLACK = { name: 'BLACK', hex: '#111111' };

  /* Shout words. Pub Mode is uncensored, Family Mode is clean. */
  var PUB_WORDS = ['SHIT', 'COCK', 'ARSEHOLE', 'TWAT', 'BITCH', 'DICK', 'ASS', 'ASSY'];
  var FAM_WORDS = ['BLOODY', 'BLIMEY', 'CRIKEY', 'PANCAKE', 'BOGEY', 'PANTS', 'BUM'];
  var PUB_TRAP = 'F*CK';
  var FAM_TRAP = 'NOPE!';

  /* Category weights: black-text 35%, coloured-text 35%, shout 20%, trap 10%. */
  var W_BLACK = 0.35;
  var W_COLOUR = 0.70;
  var W_SHOUT = 0.90;

  /* Never deal a low-contrast pair: the ink can never match the background, the pair must
     clear MIN_RATIO, and the two named bad pairs are blocked outright. The luminance check
     drops yellow-on-orange and purple-on-brown on its own as well. */
  var MIN_RATIO = 1.8;
  var BLOCKED = ['YELLOW|ORANGE', 'ORANGE|YELLOW', 'PURPLE|BROWN', 'BROWN|PURPLE'];

  function channel(c) { c = c / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function luminance(hex) {
    var n = parseInt(hex.slice(1), 16);
    return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  }
  function ratio(a, b) {
    var la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function isBlocked(inkName, bgName) { return BLOCKED.indexOf(inkName + '|' + bgName) !== -1; }
  function validInks(bg) {
    return COLOURS.filter(function (c) {
      return c.name !== bg.name && !isBlocked(c.name, bg.name) && ratio(c.hex, bg.hex) >= MIN_RATIO;
    });
  }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function pickOther(arr, not) {
    return pick(arr.filter(function (x) { return x.name !== not.name; }));
  }

  /* Shout / trap cards use black or a contrasting coloured ink. */
  function pickShoutInk(bg) {
    if (Math.random() < 0.6) return BLACK;
    var inks = validInks(bg);
    return inks.length ? pick(inks) : BLACK;
  }

  /* One weighted Stroop card.
     Answer: black ink -> background colour | coloured ink -> ink colour |
             shout word -> the word itself | trap -> the normal colour rule. */
  function makeCard(mode) {
    var bg = pick(COLOURS);
    var r = Math.random();
    if (r < W_BLACK) {
      var w1 = pickOther(COLOURS, bg);
      return { type: 'black', label: 'BLACK TEXT', bg: bg, ink: BLACK, word: w1.name, answer: bg.name, answerLabel: 'Background colour' };
    }
    if (r < W_COLOUR) {
      var inks = validInks(bg);
      var ink = inks.length ? pick(inks) : BLACK;
      var w2 = pick(COLOURS.filter(function (c) { return c.name !== bg.name && c.name !== ink.name; }));
      return { type: 'colour', label: 'COLOURED TEXT', bg: bg, ink: ink, word: w2.name, answer: ink.name, answerLabel: 'Ink colour' };
    }
    if (r < W_SHOUT) {
      var inkS = pickShoutInk(bg);
      var w3 = pick(mode === 'family' ? FAM_WORDS : PUB_WORDS);
      return { type: 'shout', label: 'SHOUT IT', bg: bg, ink: inkS, word: w3, answer: w3, answerLabel: 'Say the word' };
    }
    var inkT = pickShoutInk(bg);
    return {
      type: 'trap', label: 'TRAP CARD', bg: bg, ink: inkT,
      word: mode === 'family' ? FAM_TRAP : PUB_TRAP,
      answer: inkT.name === 'BLACK' ? bg.name : inkT.name,
      answerLabel: 'Colour rule'
    };
  }
  function cardSig(c) { return c.type + '|' + c.bg.name + '|' + c.word + '|' + c.ink.name; }
  /* Deal a fresh card, never the exact same one twice in a row. */
  function dealCard(mode, previous) {
    var c = makeCard(mode);
    for (var i = 0; i < 6 && previous && cardSig(c) === cardSig(previous); i++) c = makeCard(mode);
    return c;
  }
  /* ================= Web Audio card snap / buzz (no audio files) ================= */
  var actx = null;
  function audioCtx() {
    if (actx) return actx;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { actx = new Ctx(); } catch (e) { actx = null; }
    return actx;
  }
  function unlockAudio() {
    var ctx = audioCtx();
    if (ctx && ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* ignore */ } }
  }
  function noiseBuffer(ctx, seconds, curve) {
    var len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, curve);
    return buf;
  }
  /* Crisp card snap: a band-passed noise clack plus a low thock. */
  function playSnap() {
    var ctx = audioCtx();
    if (!ctx) return;
    unlockAudio();
    try {
      var t = ctx.currentTime;
      var src = ctx.createBufferSource();
      src.buffer = noiseBuffer(ctx, 0.09, 2.2);
      var bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2600;
      bp.Q.value = 0.9;
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.5, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      src.connect(bp); bp.connect(g); g.connect(ctx.destination);
      src.start(t); src.stop(t + 0.1);

      var osc = ctx.createOscillator();
      var og = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(190, t);
      osc.frequency.exponentialRampToValueAtTime(110, t + 0.09);
      og.gain.setValueAtTime(0.22, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(og); og.connect(ctx.destination);
      osc.start(t); osc.stop(t + 0.13);
    } catch (e) { /* audio must never break the game */ }
  }
  /* Mistake buzzer: a short two-tone square honk. */
  function playBuzz() {
    var ctx = audioCtx();
    if (!ctx) return;
    unlockAudio();
    try {
      var t = ctx.currentTime;
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(220, t);
      osc.frequency.setValueAtTime(150, t + 0.13);
      g.gain.setValueAtTime(0.16, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(t); osc.stop(t + 0.31);
    } catch (e) { /* ignore */ }
  }

  /* ================= tiny safe-storage helpers ================= */
  function safeGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function safeSet(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* ignore */ } }

  /* ================= game state (host-authoritative) ================= */
  var WIN_BEAT_MS = 3500;
  var state = {
    phase: 'lobby',        // 'lobby' | 'play' | 'mistake' | 'over'
    players: [],           // { id, name, source, hand }
    centre: 0,
    turn: 0,
    mode: 'pub',
    handSize: 15,
    prompts: true,         // show the category badge pill on dealt cards
    card: null,
    lastCard: null,
    pendingWin: null,      // index of a player who just flipped their last card
    winTimer: null
  };
  var slapWinner = null;   // index picked in resolve step 1
  var resolveBackup = null; // the board exactly as it was when a mistake was called
  var roster = [];         // live lobby list straight from the server
  var customHandActive = false;   // the Custom hand-size box is the active choice

  /* ================= DOM refs ================= */
  function $(id) { return document.getElementById(id); }
  var elLobby = $('lobby');
  var elBoard = $('board');
  var elQrBox = $('qrBox');
  var elQrUrl = $('qrUrl');
  var elIpRow = $('ipRow');
  var elHostIp = $('hostIp');
  var elRoster = $('roster');
  var elRosterEmpty = $('rosterEmpty');
  var elConnStatus = $('connStatus');
  var elPlayerCount = $('playerCount');
  var elAddForm = $('addForm');
  var elAddName = $('addName');
  var elModeSeg = $('modeSeg');
  var elPromptSeg = $('promptSeg');
  var elHandSeg = $('handSeg');
  var elCustomHand = $('customHand');
  var elStartBtn = $('startBtn');
  var elStartHint = $('startHint');
  var elModeChip = $('modeChip');
  var elHandChip = $('handChip');
  var elTurnLine = $('turnLine');
  var elPlayersRow = $('playersRow');
  var elCard = $('fckCard');
  var elCardWord = $('cardWord');
  var elCardBadge = $('cardBadge');
  var elPileCount = $('pileCount');
  var elAnswerLine = $('answerLine');
  var elFlipBtn = $('flipBtn');
  var elMistakeBtn = $('mistakeBtn');
  var elResolveModal = $('resolveModal');
  var elStep1 = $('step1');
  var elStep2 = $('step2');
  var elSlapPicks = $('slapPicks');
  var elGiveSub = $('giveSub');
  var elGivePicks = $('givePicks');
  var elSkipSlapBtn = $('skipSlapBtn');
  var elMistakePicks = $('mistakePicks');
  var elCancelResolveBtn = $('cancelResolveBtn');
  var elResolveCloseBtn = $('resolveCloseBtn');
  var elRulesModal = $('rulesModal');
  var elWinnerModal = $('winnerModal');
  var elWinnerName = $('winnerName');
  var elWinnerSub = $('winnerSub');

  function showScreen(name) {
    elLobby.hidden = name !== 'lobby';
    elBoard.hidden = name !== 'board';
  }
  function openModal(el) { el.hidden = false; }
  function closeModal(el) { el.hidden = true; }
  /* Rules card: a pure show/hide toggle - it never reads or writes any game state. */
  function openRules() { openModal(elRulesModal); }
  function closeRules() { closeModal(elRulesModal); }
  /* ================= lobby ================= */
  var SLOT_COLOURS = ['#E53935', '#1E88E5', '#43A047', '#FDD835', '#FB8C00', '#EC407A', '#8E24AA', '#6D4C41'];

  function renderRoster() {
    elPlayerCount.textContent = String(roster.length);
    elRosterEmpty.hidden = roster.length > 0;
    elRoster.innerHTML = '';
    roster.forEach(function (p, i) {
      var li = document.createElement('li');
      var dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = SLOT_COLOURS[i % SLOT_COLOURS.length];
      var who = document.createElement('span');
      who.className = 'who';
      who.textContent = p.name;
      var src = document.createElement('span');
      src.className = 'src';
      src.textContent = p.source === 'phone' ? 'phone' : 'screen';
      var x = document.createElement('button');
      x.type = 'button';
      x.className = 'x';
      x.textContent = '\u00d7';
      x.title = 'Remove ' + p.name;
      x.setAttribute('aria-label', 'Remove ' + p.name);
      x.addEventListener('click', function () { removePlayer(p.id); });
      li.appendChild(dot);
      li.appendChild(who);
      li.appendChild(src);
      li.appendChild(x);
      elRoster.appendChild(li);
    });
    var ready = roster.length >= 2;
    elStartBtn.disabled = !ready;
    elStartHint.textContent = ready ? 'Ready when you are.' : 'Add at least 2 players to start.';
  }

  /* Clear feedback for the Add box: a missing name or a server that is not up yet both
     explain themselves, instead of the button silently doing nothing. */
  var connMsgTimer = null;
  var everConnected = false;
  function renderConnStatus() {
    if (!elConnStatus || connMsgTimer) return;   // no status line, or a temporary message is showing
    if (socket.connected) {
      everConnected = true;
      elConnStatus.textContent = 'Connected to the game server \u2014 scan the QR, or add a player below.';
      elConnStatus.className = 'conn-status is-ok';
    } else if (!everConnected) {
      elConnStatus.textContent = 'Connecting to the game server\u2026';
      elConnStatus.className = 'conn-status';
    } else {
      elConnStatus.textContent = 'Not connected \u2014 start the server (npm start); this page reconnects on its own.';
      elConnStatus.className = 'conn-status is-bad';
    }
  }
  function showConnMsg(msg, bad) {
    if (!elConnStatus) return;
    if (connMsgTimer) clearTimeout(connMsgTimer);
    elConnStatus.textContent = msg;
    elConnStatus.className = 'conn-status ' + (bad ? 'is-bad' : 'is-ok');
    connMsgTimer = setTimeout(function () { connMsgTimer = null; renderConnStatus(); }, 3500);
  }

  /* Add a player on the host screen. The entry is shown at once (so the list, the PLAYERS
     counter and the Start Game button update immediately), then the server's authoritative
     fck:roster broadcast replaces the whole list a moment later. If the server never answers
     (e.g. it was started before this game was added to server.js) the on-screen player still
     counts, and the status line tells you to restart the server. */
  var addReplyTimer = null;
  function addPlayer(name) {
    var nm = String(name || '').trim().slice(0, 20);
    if (!nm) { showConnMsg('Type a name first.', true); return; }
    if (!socket.connected) { showConnMsg('Not connected to the server yet \u2014 try again in a moment.', true); return; }
    roster.push({ id: 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), name: nm, source: 'host' });
    renderRoster();
    socket.emit('fck:add', nm);
    showConnMsg('Added ' + nm + ' to the lobby.', false);
    if (addReplyTimer) clearTimeout(addReplyTimer);
    addReplyTimer = setTimeout(function () {
      addReplyTimer = null;
      showConnMsg('No reply from the game server \u2014 restart it with "npm start", then reload this page.', true);
    }, 1500);
  }
  function removePlayer(id) {
    roster = roster.filter(function (p) { return p.id !== id; });
    renderRoster();
    socket.emit('fck:remove', id);
  }

  /* ---------------- QR code for the phone controller ---------------- */
  function buildPhoneUrl() {
    var path = location.pathname.replace(/[^/]*$/, '') + 'phone.html';
    var port = location.port ? ':' + location.port : '';
    var host = location.hostname;
    var isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '';
    if (isLocal) {
      elIpRow.hidden = false;
      host = String(elHostIp.value || safeGet('trotters_host_ip') || '192.168.0.242').trim();
    } else {
      elIpRow.hidden = true;
    }
    return 'http://' + host + port + path;
  }
  function renderQr() {
    var url = buildPhoneUrl();
    elQrUrl.textContent = url;
    var markup = '';
    if (window.FTQ) markup = FTQ.svg(url);
    if (markup.indexOf('<svg') === 0) {
      elQrBox.innerHTML = markup;
    } else {
      elQrBox.innerHTML = '<span class="qr-fallback">' + url + '</span>';
    }
  }

  /* ---------------- pre-game settings ---------------- */
  function setMode(mode) {
    state.mode = mode === 'family' ? 'family' : 'pub';
    Array.prototype.forEach.call(elModeSeg.querySelectorAll('.seg-btn'), function (b) {
      var on = b.getAttribute('data-mode') === state.mode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  /* Card prompts: when Off the category badge pill is hidden on the table screen (the
     Stroop word stays centred); the setting works in both Pub and Family mode. */
  function setPrompts(on) {
    state.prompts = !!on;
    Array.prototype.forEach.call(elPromptSeg.querySelectorAll('.seg-btn'), function (b) {
      var isOn = (b.getAttribute('data-prompt') === 'on') === state.prompts;
      b.classList.toggle('is-on', isOn);
      b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    });
    document.body.classList.toggle('prompts-off', !state.prompts);
  }
  function clampHand(n) {
    n = parseInt(n, 10);
    if (isNaN(n)) n = 15;
    return Math.max(1, Math.min(99, n));
  }
  function setHand(n) {
    state.handSize = clampHand(n);
    Array.prototype.forEach.call(elHandSeg.querySelectorAll('.seg-btn'), function (b) {
      var val = b.getAttribute('data-hand');
      var on = (val === 'custom') ? customHandActive : (!customHandActive && parseInt(val, 10) === state.handSize);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  /* ================= start / restart ================= */
  function clearWinTimer() {
    if (state.winTimer) { clearTimeout(state.winTimer); state.winTimer = null; }
  }

  function startGame(keepPlayers) {
    if (keepPlayers) {
      state.players.forEach(function (p) { p.hand = state.handSize; });
    } else {
      if (roster.length < 2) return;
      state.players = roster.map(function (p) {
        return { id: p.id, name: p.name, source: p.source, hand: state.handSize };
      });
    }
    state.turn = 0;
    state.centre = 0;
    state.card = null;
    state.lastCard = null;
    state.pendingWin = null;
    state.phase = 'play';
    slapWinner = null;
    resolveBackup = null;
    clearWinTimer();
    closeModal(elWinnerModal);
    closeModal(elResolveModal);
    closeModal(elRulesModal);
    elModeChip.textContent = state.mode === 'family' ? 'FAMILY MODE' : 'PUB MODE';
    elHandChip.textContent = 'HAND ' + state.handSize;
    elAnswerLine.hidden = true;
    showScreen('board');
    renderBoard();
    pushState();
    socket.emit('fck:started', { mode: state.mode, handSize: state.handSize });
  }
  /* ================= board ================= */
  /* The Stroop word must always stay on ONE line. The stylesheet sets its natural
     size; if a long word (ARSEHOLE, PRESS FLIP) is wider than the landscape card,
     this shrinks the font until it fits - it never wraps and never breaks mid-word. */
  function fitCardWord() {
    elCardWord.style.fontSize = '';                 // back to the stylesheet size
    var cardCs = window.getComputedStyle(elCard);
    var avail = elCard.clientWidth - parseFloat(cardCs.paddingLeft || 0) - parseFloat(cardCs.paddingRight || 0);
    var size = parseFloat(window.getComputedStyle(elCardWord).fontSize);
    if (!(avail > 0) || !(size > 0)) return;        // the board is hidden (lobby)
    var range = document.createRange();
    for (var guard = 0; guard < 12 && size > 14; guard++) {
      range.selectNodeContents(elCardWord);
      var wide = range.getBoundingClientRect().width;
      if (!(wide > avail)) break;
      size = Math.max(14, size * (avail / wide) * 0.98);
      elCardWord.style.fontSize = size + 'px';
    }
  }

  function scheduleFit() {
    fitCardWord();                                  // immediate: no wrong-size flash
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(fitCardWord);
  }

  function renderCard() {
    var card = state.card;
    if (!card) {
      elCard.style.setProperty('--card-bg', '#2a3040');
      elCardWord.textContent = 'PRESS FLIP';
      elCardWord.style.setProperty('--word-colour', '#8b93a7');
      elCardWord.style.setProperty('--word-outline', 'rgba(0, 0, 0, 0)');
      elCardWord.style.setProperty('--word-shadow', 'rgba(0, 0, 0, 0)');
      elCardBadge.textContent = 'READY';
      scheduleFit();
      return;
    }
    elCard.style.setProperty('--card-bg', card.bg.hex);
    elCardWord.textContent = card.word;
    var lightInk = luminance(card.ink.hex) > 0.42;   // light ink needs a dark outline, dark ink a light one
    elCardWord.style.setProperty('--word-colour', card.ink.hex);
    elCardWord.style.setProperty('--word-outline', lightInk ? 'rgba(0, 0, 0, 0.42)' : 'rgba(255, 255, 255, 0.62)');
    elCardWord.style.setProperty('--word-shadow', lightInk ? 'rgba(0, 0, 0, 0.32)' : 'rgba(255, 255, 255, 0.45)');
    /* A trap card never announces itself - its badge shows the colour rule you must follow. */
    var label = card.label;
    if (card.type === 'trap') label = card.ink.name === 'BLACK' ? 'BLACK TEXT' : 'COLOURED TEXT';
    elCardBadge.textContent = label;
    scheduleFit();
  }

  function renderBoard() {
    renderCard();
    elPileCount.textContent = String(state.centre);

    var onLast = state.pendingWin !== null ? state.players[state.pendingWin] : null;
    if (state.phase === 'over') {
      elTurnLine.textContent = 'Game over';
    } else if (onLast) {
      elTurnLine.textContent = onLast.name + ' is on their LAST CARD - call a mistake, or flip to confirm!';
    } else {
      var p = state.players[state.turn];
      elTurnLine.textContent = p ? p.name + "'s turn - flip the card!" : '\u00a0';
    }

    elPlayersRow.innerHTML = '';
    state.players.forEach(function (pl, i) {
      var b = document.createElement('div');
      b.className = 'pbadge';
      if (i === state.turn && state.phase !== 'over') b.classList.add('is-turn');
      if (state.pendingWin === i) b.classList.add('is-out');
      var dot = document.createElement('span');
      dot.className = 'pdot';
      dot.style.background = SLOT_COLOURS[i % SLOT_COLOURS.length];
      var nm = document.createElement('span');
      nm.className = 'pname';
      nm.textContent = pl.name;
      var hd = document.createElement('span');
      hd.className = 'phand';
      hd.textContent = String(pl.hand);
      b.appendChild(dot);
      b.appendChild(nm);
      b.appendChild(hd);
      elPlayersRow.appendChild(b);
    });

    var playing = state.phase === 'play';
    elFlipBtn.disabled = !playing;
    elMistakeBtn.disabled = !playing;
  }

  function showAnswer() {
    if (!state.card) return;
    elAnswerLine.hidden = false;
    elAnswerLine.textContent = 'ANSWER: ' + state.card.answer + '  \u2022  ' + state.card.answerLabel;
  }
  function hideAnswer() {
    elAnswerLine.hidden = true;
    elAnswerLine.textContent = '';
  }

  function animateFlip() {
    elCard.classList.remove('is-flipping');
    void elCard.offsetWidth;             // force a reflow so the animation restarts
    elCard.classList.add('is-flipping');
    setTimeout(function () { elCard.classList.remove('is-flipping'); }, 200);
  }

  /* ================= the turn loop ================= */
  function flipCard() {
    if (state.phase !== 'play') return;
    if (state.pendingWin !== null) { confirmWin(); return; }   // the next flip confirms the win
    var p = state.players[state.turn];
    if (!p) return;

    state.lastCard = state.card;
    state.card = dealCard(state.mode, state.card);
    p.hand -= 1;
    state.centre += 1;
    hideAnswer();
    playSnap();
    animateFlip();

    if (p.hand <= 0) {
      state.pendingWin = state.turn;      // the turn stays on them until the beat is confirmed
      state.winTimer = setTimeout(function () {
        state.winTimer = null;
        confirmWin();
      }, WIN_BEAT_MS);
    } else {
      state.turn = (state.turn + 1) % state.players.length;
    }
    renderBoard();
    pushState();
  }

  /* Everything that resolving a slap may move: the Centre Pile, every hand, the turn and a
     last-card win that was waiting on its 3.5s beat. Cancel restores this untouched. */
  function snapshotBoard() {
    return {
      centre: state.centre,
      turn: state.turn,
      pendingWin: state.pendingWin,
      hands: state.players.map(function (p) { return p.hand; })
    };
  }

  function callMistake() {
    if (state.phase !== 'play') return;
    resolveBackup = snapshotBoard();     // so Cancel can put the board back exactly as it was
    clearWinTimer();
    state.pendingWin = null;
    state.phase = 'mistake';
    playBuzz();
    showAnswer();
    openResolve();
    renderBoard();
    pushState();
  }
  /* ================= two-step slap resolution ================= */
  function buildPicks(container, onPick) {
    container.innerHTML = '';
    state.players.forEach(function (p, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'pick';
      b.textContent = p.name + ' (' + p.hand + ')';
      b.addEventListener('click', function () { onPick(i, b); });
      container.appendChild(b);
    });
  }
  function goStep2() {
    elStep1.hidden = true;
    elStep2.hidden = false;
  }
  function openResolve() {
    slapWinner = null;
    elGiveSub.hidden = true;
    elGivePicks.hidden = true;
    buildPicks(elSlapPicks, chooseSlapWinner);
    buildPicks(elGivePicks, giveCentreTo);
    buildPicks(elMistakePicks, applyPenalty);
    if (state.centre >= 2) {
      elStep1.hidden = false;
      elStep2.hidden = true;
    } else {
      goStep2();
    }
    openModal(elResolveModal);
  }
  function chooseSlapWinner(i, btn) {
    slapWinner = i;
    Array.prototype.forEach.call(elSlapPicks.querySelectorAll('.pick'), function (b) { b.classList.remove('is-armed'); });
    if (btn) btn.classList.add('is-armed');
    elGiveSub.hidden = false;
    elGivePicks.hidden = false;
  }
  function giveCentreTo(i) {
    var give = Math.min(2, state.centre);
    state.centre -= give;
    state.players[i].hand += give;
    goStep2();
    renderBoard();
  }
  function applyPenalty(i) {
    state.players[i].hand += state.centre;   // all remaining centre cards
    state.centre = 0;
    state.turn = i;                          // play resumes from the player who erred
    state.phase = 'play';
    slapWinner = null;
    resolveBackup = null;
    closeModal(elResolveModal);
    renderBoard();
    pushState();
  }
  /* Cancel / close the slap modal: put the board back exactly as the mistake found it.
     Nothing is awarded, the Centre Pile and every hand stay put, the turn does not move,
     and play carries on - so an accidental Mistake / Slap (or a change of mind after picking
     a slap winner) can always be undone. pushState() unlocks the phone pad again. */
  function cancelResolve() {
    if (state.phase !== 'mistake') return;   // only the live slap modal can be cancelled
    var restore = resolveBackup;
    resolveBackup = null;
    closeModal(elResolveModal);
    slapWinner = null;
    hideAnswer();
    state.phase = 'play';
    if (restore) {
      state.centre = restore.centre;
      state.turn = restore.turn;
      state.pendingWin = restore.pendingWin;
      state.players.forEach(function (p, i) {
        if (typeof restore.hands[i] === 'number') p.hand = restore.hands[i];
      });
    }
    /* If the mistake interrupted a last-card win beat, restart it so the win still confirms. */
    if (state.pendingWin !== null) {
      clearWinTimer();
      state.winTimer = setTimeout(function () {
        state.winTimer = null;
        confirmWin();
      }, WIN_BEAT_MS);
    }
    renderBoard();
    pushState();
  }

  /* ================= win ================= */
  function confirmWin() {
    if (state.pendingWin === null) return;
    var winner = state.players[state.pendingWin];
    clearWinTimer();
    state.phase = 'over';
    state.pendingWin = null;
    slapWinner = null;
    resolveBackup = null;
    elWinnerName.textContent = winner ? winner.name : 'Player';
    elWinnerSub.textContent = 'flipped their last card cleanly';
    closeModal(elResolveModal);
    openModal(elWinnerModal);
    renderBoard();
    pushState();
  }

  /* ================= clean lobby reset ================= */
  function resetLobby(goHub) {
    socket.emit('fck:reset');            // wipe the server roster too
    clearWinTimer();
    state.players = [];
    state.centre = 0;
    state.turn = 0;
    state.card = null;
    state.lastCard = null;
    state.pendingWin = null;
    state.phase = 'lobby';
    slapWinner = null;
    resolveBackup = null;
    roster = [];
    closeModal(elWinnerModal);
    closeModal(elResolveModal);
    closeModal(elRulesModal);
    hideAnswer();
    renderRoster();
    renderBoard();
    showScreen('lobby');
    pushState();
    if (goHub) window.location.href = '../../game-hub.html';
  }

  /* Tell the phones what is going on (server relays host -> phones). */
  function pushState() {
    var p = state.players[state.turn];
    socket.emit('fck:state', {
      phase: state.phase,
      turnName: p ? p.name : '',
      centre: state.centre,
      locked: state.phase !== 'play',
      mode: state.mode
    });
  }
  /* ================= events ================= */
  elStartBtn.addEventListener('click', function () { unlockAudio(); startGame(false); });
  elAddForm.addEventListener('submit', function (e) {
    e.preventDefault();
    addPlayer(elAddName.value);
    elAddName.value = '';
    elAddName.focus();
  });
  elModeSeg.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.seg-btn') : null;
    if (b) setMode(b.getAttribute('data-mode'));
  });
  elPromptSeg.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.seg-btn') : null;
    if (b) setPrompts(b.getAttribute('data-prompt') === 'on');
  });
  elHandSeg.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.seg-btn') : null;
    if (!b) return;
    var val = b.getAttribute('data-hand');
    if (val === 'custom') {
      customHandActive = true;
      elCustomHand.hidden = false;
      var v = parseInt(elCustomHand.value, 10);
      if (v >= 1 && v <= 99) state.handSize = v;
      setHand(state.handSize);
      elCustomHand.focus();
      try { elCustomHand.select(); } catch (err) { /* ignore */ }
    } else {
      customHandActive = false;
      elCustomHand.hidden = true;
      setHand(parseInt(val, 10));
    }
  });
  elCustomHand.addEventListener('input', function () {
    var v = parseInt(elCustomHand.value, 10);
    if (v >= 1 && v <= 99) state.handSize = v;
  });
  elCustomHand.addEventListener('change', function () {
    var v = clampHand(elCustomHand.value);
    elCustomHand.value = String(v);
    state.handSize = v;
  });
  elHostIp.addEventListener('change', function () {
    safeSet('trotters_host_ip', elHostIp.value.trim());
    renderQr();
  });
  elFlipBtn.addEventListener('click', function () { unlockAudio(); flipCard(); });
  elMistakeBtn.addEventListener('click', callMistake);
  elSkipSlapBtn.addEventListener('click', goStep2);
  elCancelResolveBtn.addEventListener('click', cancelResolve);
  elResolveCloseBtn.addEventListener('click', cancelResolve);
  $('lobbyRulesBtn').addEventListener('click', openRules);
  $('boardRulesBtn').addEventListener('click', openRules);
  $('rulesCloseBtn').addEventListener('click', closeRules);
  $('rulesGotItBtn').addEventListener('click', closeRules);
  elRulesModal.addEventListener('click', function (e) { if (e.target === elRulesModal) closeRules(); });
  /* Escape is the same as Cancel while the slap modal is open - and does nothing otherwise. */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' && e.key !== 'Esc') return;
    if (!elRulesModal.hidden) { closeRules(); return; }   // Escape closes the Rules card
    if (state.phase === 'mistake' && !elResolveModal.hidden) cancelResolve();
  });
  $('backLobbyBtn').addEventListener('click', function () { resetLobby(false); });
  $('exitClearBtn').addEventListener('click', function () { resetLobby(false); });
  $('playAgainBtn').addEventListener('click', function () { startGame(true); });
  $('winExitBtn').addEventListener('click', function () { resetLobby(false); });
  $('lobbyHubLink').addEventListener('click', function () { socket.emit('fck:reset'); });
  window.addEventListener('resize', function () { renderQr(); scheduleFit(); });
  /* A bfcache restore must never resurrect an old lobby. */
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    socket.emit('fck:reset');
    roster = [];
    state.players = [];
    state.phase = 'lobby';
    renderRoster();
    renderBoard();
    showScreen('lobby');
  });

  /* ================= socket ================= */
  /* Register with the 'fck' room as soon as the socket is live - and again on every
     reconnect - so the server always has a registered host to push the live roster to. */
  function registerHost() { socket.emit('fck:host'); }
  socket.on('connect', function () {
    registerHost();
    renderConnStatus();
    if (state.phase !== 'lobby') pushState();
  });
  socket.on('disconnect', function () { renderConnStatus(); });
  socket.on('fck:roster', function (list) {
    roster = Array.isArray(list) ? list : [];
    if (addReplyTimer) { clearTimeout(addReplyTimer); addReplyTimer = null; }   // the server answered
    if (state.phase === 'lobby') renderRoster();
  });
  socket.on('fck:action', function (msg) {
    if (!msg || msg.to !== 'host') return;
    if (msg.action === 'flip') { unlockAudio(); flipCard(); }
    else if (msg.action === 'mistake') callMistake();
    else if (msg.action === 'sync') pushState();   // a phone just opened; re-send the live state
  });

  /* ================= init ================= */
  elHostIp.value = safeGet('trotters_host_ip') || '192.168.0.242';
  setMode('pub');
  setPrompts(true);
  setHand(15);
  if (socket.connected) registerHost();   // the socket can already be live by the time this file runs
  renderConnStatus();
  renderRoster();
  renderBoard();
  renderQr();
  showScreen('lobby');
})();
