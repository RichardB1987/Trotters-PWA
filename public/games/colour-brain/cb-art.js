/* Colour Brain artwork helpers: the 4 player badges and the wordmark. Extends window.CB (load after cb-common.js). */
(function () {
  'use strict';

  /* Badge ring colours, in the order of the box's 1-4 scoring sheet. */
  var PLAYER_COLOURS = ['#f06ab0', '#1e96e0', '#3fb54a', '#f58a1f'];
  var PLAYER_NAMES = ['Paintbrush', 'Paint Roller', 'Spray Can', 'Rainbow'];

  /* 1 Paintbrush, 2 Paint roller, 3 Spray can, 4 Rainbow (68x68 art boxes). */
  var PLAYER_ICONS = [
    '<g stroke="#1b1630" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">' +
    '<path d="M44 12c10-6 22 2 14 12L40 42l-10-10z" fill="#e5232b"/>' +
    '<path d="M30 32l10 10-8 8c-6 6-18 8-22 4 6-2 6-10 10-14z" fill="#f7d417"/></g>',
    '<g stroke="#1b1630" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">' +
    '<rect x="10" y="10" width="44" height="18" rx="6" fill="#1e96e0"/>' +
    '<path d="M54 19h6v14H34v8" fill="none"/>' +
    '<rect x="29" y="41" width="10" height="17" rx="3" fill="#f7d417"/></g>' +
    '<path d="M16 15v8" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity="0.7"/>',
    '<g stroke="#1b1630" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">' +
    '<rect x="20" y="26" width="24" height="34" rx="5" fill="#3fb54a"/>' +
    '<path d="M24 26v-6h16v6" fill="#d9dde3"/><rect x="29" y="11" width="7" height="9" rx="2" fill="#e5232b"/>' +
    '<rect x="24" y="36" width="16" height="10" rx="2" fill="#fff"/>' +
    '<path d="M48 14l8-4M50 20h9M48 26l8 4" fill="none" stroke-width="2.5"/></g>',
    '<g fill="none" stroke-width="6.5" stroke-linecap="round">' +
    '<path d="M10 54a24 24 0 0 1 48 0" stroke="#e5232b"/><path d="M17 54a17 17 0 0 1 34 0" stroke="#f7d417"/>' +
    '<path d="M24 54a10 10 0 0 1 20 0" stroke="#1e96e0"/></g>' +
    '<g fill="#fff" stroke="#1b1630" stroke-width="2.5"><circle cx="12" cy="56" r="5"/><circle cx="56" cy="56" r="5"/></g>'
  ];

  function playerIcon(i) {
    return '<svg viewBox="0 0 68 68" aria-hidden="true" focusable="false">' + PLAYER_ICONS[i] + '</svg>';
  }
  /* Round badge: ink rim, colour ring, white face, icon. */
  function playerBadge(i) {
    return '<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">' +
      '<circle cx="50" cy="50" r="48" fill="#1b1630"/><circle cx="50" cy="50" r="44" fill="' + PLAYER_COLOURS[i] + '"/>' +
      '<circle cx="50" cy="50" r="35" fill="#fff"/>' +
      '<g transform="translate(17 17) scale(0.97)">' + PLAYER_ICONS[i] + '</g></svg>';
  }

  /* Rainbow wordmark with paint drips under the letters. sizeRem scales everything. */
  function logoHtml(sizeRem) {
    var s = sizeRem || 4;
    var drips = [
      ['6%', '#e5232b', 0.42], ['21%', '#f58a1f', 0.7], ['38%', '#f7d417', 0.5], ['55%', '#3fb54a', 0.78],
      ['71%', '#1e96e0', 0.46], ['87%', '#7b3fa0', 0.62]
    ].map(function (d, n) {
      return '<span class="drip" style="left:' + d[0] + ';bottom:-' + (d[2] * s * 0.3).toFixed(2) + 'rem;height:' + (d[2] * s * 0.5).toFixed(2) +
        'rem;background:' + d[1] + ';animation-delay:-' + (n * 0.7).toFixed(1) + 's"></span>';
    }).join('');
    return '<span class="cb-logo" role="img" aria-label="Colour Brain" style="font-size:' + s + 'rem">' +
      '<span class="w" aria-hidden="true">Colour</span><span class="w" aria-hidden="true" style="font-size:1.12em">Brain</span>' + drips + '</span>';
  }

  window.CB.PLAYER_COLOURS = PLAYER_COLOURS;
  window.CB.PLAYER_NAMES = PLAYER_NAMES;
  window.CB.playerIcon = playerIcon;
  window.CB.playerBadge = playerBadge;
  window.CB.logoHtml = logoHtml;
})();
