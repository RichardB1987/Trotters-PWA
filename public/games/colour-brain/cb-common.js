/* Colour Brain shared helpers (host + phone). Exposes window.CB. No dependencies.
   All localStorage keys are namespaced "colourBrain:". Load this BEFORE cb-art.js. */
(function () {
  'use strict';

  var COLOURS = ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Pink', 'Brown', 'Black', 'White', 'Grey'];

  /* Card face colour + the tonal pattern drawn over it (like the physical cards). */
  var HEX = {
    Red: '#e5232b', Orange: '#f58a1f', Yellow: '#f7d417', Green: '#3fb54a', Blue: '#1e96e0',
    Purple: '#7b3fa0', Pink: '#f06ab0', Brown: '#8a5a34', Black: '#1a1a1f', White: '#fbfbfb', Grey: '#8d9199'
  };
  /* The two light cards get dark labels so the text stays crisp. */
  var LABEL_ON_LIGHT = { Yellow: 1, White: 1 };

  function svgUri(inner, size) {
    var s = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">' + inner + '</svg>';
    // Single quotes on purpose: faceStyle() is dropped into double-quoted style="..." attributes.
    return "url('data:image/svg+xml," + encodeURIComponent(s).replace(/'/g, '%27') + "')";
  }
  var T = 'fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"';
  var D = 'fill="none" stroke="rgba(0,0,0,0.14)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"';
  var PATTERNS = {
    Red: svgUri('<path ' + T + ' d="M6 20l14-14 14 14-14 14zM46 20l14-14 14 14-14 14z"/><path ' + T + ' d="M26 60l14-14 14 14-14 14z"/>', 80),
    Orange: svgUri('<circle ' + T + ' cx="20" cy="20" r="11"/><circle ' + T + ' cx="60" cy="60" r="11"/><circle ' + T + ' cx="60" cy="20" r="4"/><circle ' + T + ' cx="20" cy="60" r="4"/>', 80),
    Yellow: svgUri('<path ' + D + ' d="M10 24q8-10 16 0t16 0"/><path ' + D + ' d="M40 64q8-10 16 0t16 0"/><circle ' + D + ' cx="60" cy="22" r="4"/>', 80),
    Green: svgUri('<path ' + T + ' d="M0 14l14 14 14-14 14 14 14-14 14 14M0 54l14 14 14-14 14 14 14-14 14 14"/>', 80),
    Blue: svgUri('<path ' + T + ' d="M0 20q10-12 20 0t20 0 20 0 20 0M0 60q10-12 20 0t20 0 20 0 20 0"/>', 80),
    Purple: svgUri('<path ' + T + ' d="M20 8l4 10 10 1-8 7 3 10-9-6-9 6 3-10-8-7 10-1z"/><circle ' + T + ' cx="62" cy="58" r="6"/>', 80),
    Pink: svgUri('<path ' + T + ' d="M20 32c-14-10-6-24 0-16 6-8 14 6 0 16zM62 74c-14-10-6-24 0-16 6-8 14 6 0 16z"/>', 80),
    Brown: svgUri('<path ' + T + ' d="M0 20h80M0 60h80M20 0v80M60 0v80"/>', 80),
    Black: svgUri('<circle cx="14" cy="14" r="2.5" fill="rgba(255,255,255,0.35)"/><circle cx="58" cy="30" r="2" fill="rgba(255,255,255,0.3)"/><circle cx="30" cy="62" r="3" fill="rgba(255,255,255,0.3)"/><circle cx="70" cy="70" r="2" fill="rgba(255,255,255,0.35)"/>', 80),
    White: svgUri('<path ' + D + ' d="M10 10l10 10m0-10L10 20M50 50l10 10m0-10L50 60"/><circle ' + D + ' cx="60" cy="20" r="5"/>', 80),
    Grey: svgUri('<path fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="2.5" d="M0 40h80M0 0l80 80M0 80L80 0"/>', 80)
  };

  /* Inline-style string for a colour card face (fill + pattern + label colour). */
  function faceStyle(colour) {
    return 'background-color:' + HEX[colour] + ';background-image:' + PATTERNS[colour] + ';' +
      'color:' + (LABEL_ON_LIGHT[colour] ? '#1b1630' : '#fff') + ';';
  }

  /* ---------- Storage (best effort: a blocked store just means no persistence) ---------- */
  var PREFIX = 'colourBrain:';
  function load(key, fallback) {
    try { var v = localStorage.getItem(PREFIX + key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function save(key, value) { try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (e) { /* ignore */ } }
  function remove(key) { try { localStorage.removeItem(PREFIX + key); } catch (e) { /* ignore */ } }

  /* ---------- Toast ---------- */
  var toastTimer = 0;
  function toast(msg) {
    var el = document.getElementById('cbToast');
    if (!el) { el = document.createElement('div'); el.id = 'cbToast'; el.className = 'cb-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ---------- Service worker (own scope: this folder only, relative path for subpath hosting) ---------- */
  function registerSw() {
    if ('serviceWorker' in navigator) { navigator.serviceWorker.register('./sw.js').catch(function () { /* ignore */ }); }
  }

  window.CB = {
    COLOURS: COLOURS, HEX: HEX, PATTERNS: PATTERNS, faceStyle: faceStyle,
    load: load, save: save, remove: remove, toast: toast, registerSw: registerSw
  };
})();
