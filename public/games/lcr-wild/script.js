const SVG_NS = 'http://www.w3.org/2000/svg';

// Custom vector icons, one per wedge (24x24 viewBox, drawn around 0,0).
const ICONS = {
  'dud': '<circle cx="12" cy="12" r="8"/><path d="M6.4 6.4l11.2 11.2"/>',
  'steal': '<circle cx="14.5" cy="12" r="4.7"/><circle cx="14.5" cy="12" r="1.4"/><path d="M3 12h5.6M5.6 9.4L3 12l2.6 2.6"/>',
  'pickpocket': '<circle cx="12" cy="12" r="3.4"/><path d="M2.6 12H6M4 9.6L1.5 12 4 14.4"/><path d="M21.4 12H18M20 9.6L22.5 12 20 14.4"/>',
  'skim': '<circle cx="12" cy="6.2" r="2.7"/><path d="M9.4 6.6l2.6-2.4 2.6 2.4"/><path d="M4.6 13.6h14.8v3.4a2.6 2.6 0 0 1-2.6 2.6H7.2a2.6 2.6 0 0 1-2.6-2.6z"/><path d="M3.6 13.6h16.8"/>',
  'bounty': '<circle cx="12" cy="14" r="4.4"/><circle cx="12" cy="14" r="1.3"/><path d="M12 3.2l1.35 2.75 3.03.44-2.19 2.14.52 3.02L12 10.12 9.29 11.55l.52-3.02-2.19-2.14 3.03-.44z"/>',
  'target': '<circle cx="12" cy="12" r="3.5"/><circle cx="12" cy="12" r="7.8"/><path d="M12 1.6v3.4M12 19v3.4M1.6 12H5M19 12h3.4"/>',
  'allpass': '<path d="M5.2 9.6A7 7 0 0 1 18.4 10.2"/><path d="M18.6 6.6l-.4 3.8-3.8-.4"/><path d="M18.8 14.4A7 7 0 0 1 5.6 13.8"/><path d="M5.4 17.4l.4-3.8 3.8.4"/>',
  'robinhood': '<path d="M4 20A11 11 0 0 1 20 4"/><path d="M4 20L20 4"/><path d="M20 4h-4.4M20 4v4.4"/>',
  'pottax': '<path d="M4.6 13.4h14.8v3.4a2.6 2.6 0 0 1-2.6 2.6H7.2a2.6 2.6 0 0 1-2.6-2.6z"/><path d="M3.6 13.4h16.8"/><path d="M12 2.6v6.2M9.7 6.2L12 8.8l2.3-2.6"/>'
};

// The 9 wedges. Colours are the tin's palette (lime / emerald / red / blue /
// gold / purple / magenta plus slate + teal); neighbouring wedges never match.
const segments = [
  { label: 'DUD SPIN',             color: '#6b7568', icon: 'dud',        iconColor: '#ffffff', rule: 'No reward and no penalty - play simply carries on.', ruleX2: 'still nothing happens.' },
  { label: 'STEAL 1 CHIP',         color: '#175fd6', icon: 'steal',      iconColor: '#ffffff', rule: 'Take 1 chip from any single player.', ruleX2: 'take 2 chips from one player, or 1 chip each from two different players.' },
  { label: 'NEIGHBOUR PICKPOCKET', color: '#8ccf0b', icon: 'pickpocket', iconColor: '#14210c', rule: 'Take 1 chip from the player on your Left and 1 chip from the player on your Right.', ruleX2: 'up to 2 chips from your Left and up to 2 chips from your Right.' },
  { label: 'POT SKIM',             color: '#7a2ff2', icon: 'skim',       iconColor: '#ffffff', rule: 'Take 1 chip from the Centre pot.', ruleX2: 'take 2 chips from the Centre pot.' },
  { label: 'BOUNTY',               color: '#e63329', icon: 'bounty',     iconColor: '#ffffff', rule: 'Steal 1 chip from the player with the most chips. If that is you, pick any other player.', ruleX2: 'steal 2 chips from that player.' },
  { label: 'TARGET',               color: '#d81c8a', icon: 'target',     iconColor: '#ffffff', rule: 'Choose an opponent - they put 1 chip into the Centre pot.', ruleX2: 'they put 2 chips into the Centre pot.' },
  { label: 'ALL-PLAY PASS',        color: '#f7b500', icon: 'allpass',    iconColor: '#14210c', rule: 'Choose Left or Right: every player passes 1 chip in that direction.', ruleX2: 'every player passes 2 chips, or all they have.' },
  { label: 'ROBIN HOOD',           color: '#1faa59', icon: 'robinhood',  iconColor: '#ffffff', rule: 'The player with the most chips gives 1 chip to the player with the fewest. If tied, the spinner chooses.', ruleX2: 'the richest gives 2 to the poorest, or 1 chip each to two tied poorest players.' },
  { label: 'POT TAX',              color: '#109a9a', icon: 'pottax',     iconColor: '#ffffff', rule: 'Every player - including you - puts 1 chip into the Centre pot.', ruleX2: 'every player puts 2 chips into the Centre pot.' }
];

const numSegments = segments.length;
const sliceAngle = 360 / numSegments;
const radius = 195;
const iconRadius = radius * 0.64;
const ICON_SIZE = 44;

let currentRotation = 0;
let isSpinning = false;
let activeIndex = null;
let spinFallback = null;
const wedgeGroups = [];

const wheelSvg = document.getElementById('wheel-svg');
const spinBtn = document.getElementById('spin-btn');
const resultBox = document.getElementById('result-box');

const resultModal = document.getElementById('result-modal');
const resultCard = document.querySelector('#result-modal .lcr-modal-card');
const resultIcon = document.getElementById('result-icon');
const resultTitle = document.getElementById('result-title');
const resultText = document.getElementById('result-text');
const resultX2 = document.getElementById('result-x2');
const resultClose = document.getElementById('result-close');
const resultDone = document.getElementById('result-done');

const rulesBtn = document.getElementById('rules-btn');
const rulesModal = document.getElementById('rules-modal');
const rulesClose = document.getElementById('rules-close');
const rulesDone = document.getElementById('rules-done');
const rulesBody = document.querySelector('#rules-modal .rules-modal-body');
const wedgeList = document.getElementById('wedge-list');

const spinAudio = new Audio('./spin.mp3');
spinAudio.preload = 'auto';

// Parse icon markup into SVG nodes (no innerHTML-on-SVG reliance).
function setSvgInner(svgEl, markup) {
  const doc = new DOMParser().parseFromString('<svg xmlns="' + SVG_NS + '">' + markup + '</svg>', 'image/svg+xml');
  const src = doc.documentElement;
  if (!src) return;
  // importNode() copies the node, so the source must be consumed each pass or
  // firstChild never changes and this loop would never end (which froze the page).
  while (src.firstChild) {
    const node = src.firstChild;
    src.removeChild(node);
    svgEl.appendChild(document.importNode(node, true));
  }
}

function iconMarkup(name) { return ICONS[name] || ''; }

function makeIconSvg(name, stroke) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', stroke);
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  setSvgInner(svg, iconMarkup(name));
  return svg;
}

function buildWheel() {
  segments.forEach(function (seg, index) {
    const startAngle = index * sliceAngle;
    const endAngle = startAngle + sliceAngle;
    const startRad = (startAngle - 90) * (Math.PI / 180);
    const endRad = (endAngle - 90) * (Math.PI / 180);
    const x1 = radius * Math.cos(startRad);
    const y1 = radius * Math.sin(startRad);
    const x2 = radius * Math.cos(endRad);
    const y2 = radius * Math.sin(endRad);
    const largeArcFlag = sliceAngle > 180 ? 1 : 0;
    const d = 'M 0 0 L ' + x1 + ' ' + y1 + ' A ' + radius + ' ' + radius + ' 0 ' + largeArcFlag + ' 1 ' + x2 + ' ' + y2 + ' Z';

    const group = document.createElementNS(SVG_NS, 'g');
    group.classList.add('wedge-group');

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', seg.color);
    path.classList.add('wedge-path');
    group.appendChild(path);

    wheelSvg.appendChild(group);
    wedgeGroups.push(group);
  });
}

function placeIcons() {
  segments.forEach(function (seg, index) {
    if (!iconMarkup(seg.icon)) return;

    const midAngle = index * sliceAngle + sliceAngle / 2;
    const midRad = (midAngle - 90) * (Math.PI / 180);
    const ix = iconRadius * Math.cos(midRad);
    const iy = iconRadius * Math.sin(midRad);
    const half = ICON_SIZE / 2;

    const icon = makeIconSvg(seg.icon, seg.iconColor);
    icon.setAttribute('x', -half);
    icon.setAttribute('y', -half);
    icon.setAttribute('width', ICON_SIZE);
    icon.setAttribute('height', ICON_SIZE);
    icon.setAttribute('transform', 'translate(' + ix + ' ' + iy + ') rotate(' + midAngle + ')');
    icon.classList.add('wedge-icon');
    wedgeGroups[index].appendChild(icon);
  });
}

// Build the wedge legend in the rules modal from the single source of truth.
function buildWedgeList() {
  if (!wedgeList) return;
  segments.forEach(function (seg) {
    const li = document.createElement('li');

    const icon = document.createElement('span');
    icon.className = 'wedge-legend-icon';
    icon.style.background = seg.color;
    icon.appendChild(makeIconSvg(seg.icon, seg.iconColor));

    const body = document.createElement('span');
    body.className = 'wedge-legend';

    const name = document.createElement('span');
    name.className = 'wedge-legend-name';
    name.textContent = seg.label;

    const rule = document.createElement('span');
    rule.textContent = seg.rule;

    const x2 = document.createElement('span');
    x2.className = 'wedge-legend-x2';
    x2.textContent = '\u00d72 (two coloured dots): ' + seg.ruleX2;

    body.appendChild(name);
    body.appendChild(rule);
    body.appendChild(x2);
    li.appendChild(icon);
    li.appendChild(body);
    wedgeList.appendChild(li);
  });
}

function spinWheel() {
  if (isSpinning) return;
  isSpinning = true;
  spinBtn.disabled = true;
  activeIndex = null;
  resultBox.textContent = 'Spinning...';
  resultBox.style.borderColor = '';
  wheelSvg.classList.remove('wheel-has-winner');
  wedgeGroups.forEach(function (g) { g.classList.remove('winner'); });

  // Pick the wedge first, then rotate so its centre lands under the pointer.
  const targetIndex = Math.floor(Math.random() * numSegments);
  const mid = targetIndex * sliceAngle + sliceAngle / 2;
  const jitter = (Math.random() - 0.5) * sliceAngle * 0.5;
  const base = (((360 - (mid + jitter)) % 360) + 360) % 360;
  const currentMod = ((currentRotation % 360) + 360) % 360;
  const delta = (((base - currentMod) % 360) + 360) % 360;
  currentRotation += 360 * 5 + delta;

  wheelSvg.style.transform = 'rotate(' + currentRotation + 'deg)';
  try { spinAudio.currentTime = 0; } catch (err) { /* not seekable yet */ }
  try { spinAudio.play().catch(function () {}); } catch (err) { /* blocked by autoplay policy */ }

  if (spinFallback) clearTimeout(spinFallback);
  spinFallback = setTimeout(finishSpin, 5200);
}

function finishSpin() {
  if (!isSpinning) return;
  isSpinning = false;
  if (spinFallback) { clearTimeout(spinFallback); spinFallback = null; }
  try { spinAudio.pause(); spinAudio.currentTime = 0; } catch (err) { /* ignore */ }

  spinBtn.disabled = false;

  const normalized = ((currentRotation % 360) + 360) % 360;
  const pointerAngle = (360 - normalized) % 360;
  const winningIndex = Math.max(0, Math.min(numSegments - 1, Math.floor(pointerAngle / sliceAngle)));
  activeIndex = winningIndex;

  wheelSvg.classList.add('wheel-has-winner');
  wedgeGroups[winningIndex].classList.add('winner');

  const winner = segments[winningIndex];
  resultBox.textContent = winner.label;
  resultBox.style.borderColor = winner.color;
}

function openModal(el) {
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
}

function closeModal(el) {
  if (!el.classList.contains('open')) return false;
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
  return true;
}

function openResultModal() {
  if (activeIndex === null) return;
  const seg = segments[activeIndex];
  resultTitle.textContent = seg.label;
  resultText.textContent = seg.rule;
  resultX2.textContent = '\u00d72 (two coloured dots): ' + seg.ruleX2;
  resultIcon.innerHTML = '';
  resultIcon.appendChild(makeIconSvg(seg.icon, '#14210c'));
  resultCard.style.setProperty('--cat', seg.color);
  openModal(resultModal);
  resultClose.focus();
}

function closeResultModal() {
  if (closeModal(resultModal)) resultBox.focus();
}

function openRulesModal() {
  openModal(rulesModal);
  rulesBtn.setAttribute('aria-expanded', 'true');
  if (rulesBody) rulesBody.scrollTop = 0;
  rulesClose.focus();
}

function closeRulesModal() {
  if (!rulesModal.classList.contains('open')) return;
  closeModal(rulesModal);
  rulesBtn.setAttribute('aria-expanded', 'false');
  rulesBtn.focus();
}

wheelSvg.addEventListener('transitionend', function (event) {
  if (event.propertyName !== 'transform') return;
  finishSpin();
});

spinBtn.addEventListener('click', spinWheel);
resultBox.addEventListener('click', openResultModal);
resultClose.addEventListener('click', closeResultModal);
resultDone.addEventListener('click', closeResultModal);
resultModal.querySelector('.lcr-modal-backdrop').addEventListener('click', closeResultModal);

rulesBtn.addEventListener('click', openRulesModal);
rulesClose.addEventListener('click', closeRulesModal);
rulesDone.addEventListener('click', closeRulesModal);
rulesModal.querySelector('.lcr-modal-backdrop').addEventListener('click', closeRulesModal);

document.addEventListener('keydown', function (event) {
  if (event.key !== 'Escape') return;
  if (rulesModal.classList.contains('open')) { closeRulesModal(); return; }
  if (resultModal.classList.contains('open')) { closeResultModal(); }
});

buildWheel();
placeIcons();
buildWedgeList();
