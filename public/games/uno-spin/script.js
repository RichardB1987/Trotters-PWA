const segments = [
  { label: 'DRAW 2',         color: '#ed1c24', icon: 'draw-2' },
  { label: 'TRADE HANDS',    color: '#0072bc', icon: 'trade-hands' },
  { label: 'DISCARD COLOUR', color: '#00a651', icon: 'discard-colour' },
  { label: 'UNO WAR',        color: '#ffde00', icon: 'uno-war' },
  { label: 'ALMOST UNO',     color: '#ed1c24', icon: 'almost-uno' },
  { label: 'SHOW HAND',      color: '#0072bc', icon: 'show-hand' },
  { label: 'DISCARD NUMBER', color: '#00a651', icon: 'discard-number' },
  { label: 'DRAW RED',       color: '#ffde00', icon: 'draw-red' }
];

// Part 3 rule reminders, keyed by the wheel's segment labels.
const CATEGORY_RULES = {
  'SHOW HAND': 'Show all of your cards to everyone at the table.',
  'TRADE HANDS': 'Everyone passes their entire hand to the player on their left. (If your new hand has 1 card, yell "UNO!" right away or draw 2.)',
  'DISCARD NUMBER': 'Pick one number in your hand and discard all cards of that number.',
  'DISCARD COLOUR': 'Pick one colour in your hand and discard all cards of that colour.',
  'DRAW RED': 'Draw cards from the deck until you pull a Red card or a Wild card. Keep everything you draw.',
  'DRAW 2': 'Draw 2 cards from the deck.',
  'UNO WAR': 'Everyone reveals their highest number card at the same time. The highest number discards their card (everyone else puts theirs back). Ties face off with their next-highest card.',
  'ALMOST UNO': 'Pick any 2 cards to keep in your hand and discard all the rest.'
};


// 'uno-icons.png' is a 4-column by 2-row sprite sheet:
//   Row 1: Show Hand | Trade Hands | Discard Number | Discard Colour
//   Row 2: Draw Red  | Draw 2      | UNO War        | Almost UNO
// Each cell's printed caption sits in the bottom fifth of the cell, so only
// the top ICON_CELL_CROP of the cell is sliced, the white background is
// knocked out (border flood fill) and the icon is squared up before it is
// dropped onto its coloured wedge.
const ICON_SRC = './uno-icons.png';
const ICON_CELL_CROP = 0.8;
const ICON_PX = 256;
const ICON_SIZE = 68;
const SPRITE_CELLS = {
  'show-hand':      [0, 0],
  'trade-hands':    [1, 0],
  'discard-number': [2, 0],
  'discard-colour': [3, 0],
  'draw-red':       [0, 1],
  'draw-2':         [1, 1],
  'uno-war':        [2, 1],
  'almost-uno':     [3, 1]
};

const spinAudio = new Audio('./wheel-spin-uno.mp3');
spinAudio.preload = 'auto';



const wheelSvg = document.getElementById('wheel-svg');
const spinBtn = document.getElementById('spin-btn');
const resultBox = document.getElementById('result-box');

const catModal = document.getElementById('cat-modal');
const catModalCard = document.querySelector('.cat-modal-card');
const catModalIcon = document.getElementById('cat-modal-icon');
const catModalTitle = document.getElementById('cat-modal-title');
const catModalText = document.getElementById('cat-modal-text');
const catModalClose = document.getElementById('cat-modal-close');
const catModalDone = document.getElementById('cat-modal-done');

const rulesBtn = document.getElementById('rules-btn');
const rulesModal = document.getElementById('rules-modal');
const rulesModalClose = document.getElementById('rules-modal-close');
const rulesModalDone = document.getElementById('rules-modal-done');
const rulesModalBody = document.querySelector('.rules-modal-body');

let activeIndex = null;
const iconDataUrls = {};


const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

const numSegments = segments.length;
const sliceAngle = 360 / numSegments;
const radius = 195;
const iconRadius = radius * 0.63;

let currentRotation = 0;
let isSpinning = false;
const wedgeGroups = [];

function buildWheel() {
  segments.forEach(function(seg, index) {
    const startAngle = index * sliceAngle;
    const endAngle = startAngle + sliceAngle;
    const startRad = (startAngle - 90) * (Math.PI / 180);
    const endRad = (endAngle - 90) * (Math.PI / 180);

    const x1 = radius * Math.cos(startRad);
    const y1 = radius * Math.sin(startRad);
    const x2 = radius * Math.cos(endRad);
    const y2 = radius * Math.sin(endRad);
    const largeArcFlag = sliceAngle > 180 ? 1 : 0;

    const pathData = 'M 0 0 L ' + x1 + ' ' + y1 + ' A ' + radius + ' ' + radius + ' 0 ' + largeArcFlag + ' 1 ' + x2 + ' ' + y2 + ' Z';

    const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.classList.add('wedge-group');

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathData);
    path.setAttribute('fill', seg.color);
    path.classList.add('wedge-path');

    group.appendChild(path);
    wheelSvg.appendChild(group);
    wedgeGroups.push(group);
  });
}

function sliceIcon(sprite, col, row) {
  const cellW = sprite.naturalWidth / 4;
  const cellH = sprite.naturalHeight / 2;
  const sx = Math.round(col * cellW);
  const sy = Math.round(row * cellH);
  const sw = Math.round(cellW);
  const sh = Math.round(cellH * ICON_CELL_CROP);

  const work = document.createElement('canvas');
  work.width = sw;
  work.height = sh;
  const ctx = work.getContext('2d');
  ctx.drawImage(sprite, sx, sy, sw, sh, 0, 0, sw, sh);

  const imageData = ctx.getImageData(0, 0, sw, sh);
  const pixels = imageData.data;

  function isBackground(i) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const lightness = (r + g + b) / 3;
    const saturation = Math.max(r, g, b) - Math.min(r, g, b);
    return lightness >= 230 && saturation <= 28;
  }

  // Knock out only the white reachable from the cell border, so the whites
  // printed inside the artwork (card faces, sword blades) are kept.
  const visited = new Uint8Array(sw * sh);
  const stack = [];
  for (let x = 0; x < sw; x++) {
    stack.push(x);
    stack.push((sh - 1) * sw + x);
  }
  for (let y = 0; y < sh; y++) {
    stack.push(y * sw);
    stack.push(y * sw + (sw - 1));
  }
  while (stack.length) {
    const index = stack.pop();
    if (visited[index]) continue;
    visited[index] = 1;
    const pixelIndex = index * 4;
    if (!isBackground(pixelIndex)) continue;
    pixels[pixelIndex + 3] = 0;
    const x = index % sw;
    const y = (index - x) / sw;
    if (x > 0) stack.push(index - 1);
    if (x < sw - 1) stack.push(index + 1);
    if (y > 0) stack.push(index - sw);
    if (y < sh - 1) stack.push(index + sw);
  }

  // Tighten the icon to its visible pixels.
  let minX = sw;
  let minY = sh;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (pixels[(y * sw + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  ctx.putImageData(imageData, 0, 0);
  if (maxX < minX || maxY < minY) return null;

  const trimW = maxX - minX + 1;
  const trimH = maxY - minY + 1;

  const out = document.createElement('canvas');
  out.width = ICON_PX;
  out.height = ICON_PX;
  const outCtx = out.getContext('2d');
  outCtx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in outCtx) outCtx.imageSmoothingQuality = 'high';
  const padding = ICON_PX * 0.05;
  const available = ICON_PX - padding * 2;
  const scale = Math.min(available / trimW, available / trimH);
  const drawW = trimW * scale;
  const drawH = trimH * scale;
  outCtx.drawImage(work, minX, minY, trimW, trimH,
    (ICON_PX - drawW) / 2, (ICON_PX - drawH) / 2, drawW, drawH);
  return out.toDataURL('image/png');
}

function placeIcons(sprite) {
  segments.forEach(function(seg, index) {
    const cell = SPRITE_CELLS[seg.icon];
    if (!cell) return;

    let dataUrl = null;
    try {
      dataUrl = sliceIcon(sprite, cell[0], cell[1]);
    } catch (err) {
      dataUrl = null;
    }
    if (!dataUrl) return;
    iconDataUrls[seg.icon] = dataUrl;

    const midAngle = index * sliceAngle + sliceAngle / 2;
    const midRad = (midAngle - 90) * (Math.PI / 180);
    const iconX = iconRadius * Math.cos(midRad);
    const iconY = iconRadius * Math.sin(midRad);
    const half = ICON_SIZE / 2;

    const icon = document.createElementNS(SVG_NS, 'image');
    icon.setAttribute('x', -half);
    icon.setAttribute('y', -half);
    icon.setAttribute('width', ICON_SIZE);
    icon.setAttribute('height', ICON_SIZE);
    icon.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    icon.setAttribute('transform', 'translate(' + iconX + ' ' + iconY + ') rotate(' + midAngle + ')');
    icon.setAttribute('href', dataUrl);
    icon.setAttributeNS(XLINK_NS, 'xlink:href', dataUrl);
    icon.classList.add('wedge-icon');
    wedgeGroups[index].appendChild(icon);
  });
}

function loadIcons() {
  const sprite = new Image();
  sprite.onload = function() { placeIcons(sprite); };
  sprite.onerror = function() { /* the wheel still spins without icons */ };
  sprite.src = ICON_SRC;
}

function spinWheel() {
  if (isSpinning) return;
  activeIndex = null;
  isSpinning = true;
  spinBtn.disabled = true;
  resultBox.textContent = 'Spinning...';

  wheelSvg.classList.remove('wheel-has-winner');
  wedgeGroups.forEach(function(g) { g.classList.remove('winner'); });

  const extraDegrees = Math.floor(Math.random() * 360);
  const totalSpin = 1800 + extraDegrees;
  currentRotation += totalSpin;

  wheelSvg.style.transform = 'rotate(' + currentRotation + 'deg)';
  spinAudio.currentTime = 0;
  spinAudio.play().catch(() => {});
}

wheelSvg.addEventListener('transitionend', function(event) {
  if (event.propertyName !== 'transform') return;
  spinAudio.pause();
  spinAudio.currentTime = 0;
  isSpinning = false;
  spinBtn.disabled = false;

  const normalizedAngle = currentRotation % 360;
  const pointerAngle = (360 - normalizedAngle) % 360;
  const winningIndex = Math.floor(pointerAngle / sliceAngle);
  activeIndex = winningIndex;

  wheelSvg.classList.add('wheel-has-winner');
  wedgeGroups[winningIndex].classList.add('winner');

  const winner = segments[winningIndex];
  resultBox.textContent = winner.label;
  resultBox.style.borderColor = winner.color;
});

spinBtn.addEventListener('click', spinWheel);
buildWheel();
loadIcons();

function openCategoryModal() {
  if (activeIndex === null) return;
  const seg = segments[activeIndex];
  const rule = CATEGORY_RULES[seg.label];
  if (!rule) return;

  catModalTitle.textContent = seg.label;
  catModalText.textContent = rule;

  const iconSrc = iconDataUrls[seg.icon];
  if (iconSrc) {
    catModalIcon.src = iconSrc;
    catModalIcon.alt = seg.label + ' icon';
    catModalIcon.hidden = false;
  } else {
    catModalIcon.removeAttribute('src');
    catModalIcon.alt = '';
    catModalIcon.hidden = true;
  }

  catModalCard.style.setProperty('--cat', seg.color);
  catModal.classList.add('open');
  catModal.setAttribute('aria-hidden', 'false');
  catModalClose.focus();
}

function closeCategoryModal() {
  if (!catModal.classList.contains('open')) return;
  catModal.classList.remove('open');
  catModal.setAttribute('aria-hidden', 'true');
  resultBox.focus();
}

function openRulesModal() {
  rulesModal.classList.add('open');
  rulesModal.setAttribute('aria-hidden', 'false');
  rulesBtn.setAttribute('aria-expanded', 'true');
  rulesModalBody.scrollTop = 0;
  rulesModalClose.focus();
}

function closeRulesModal() {
  if (!rulesModal.classList.contains('open')) return;
  rulesModal.classList.remove('open');
  rulesModal.setAttribute('aria-hidden', 'true');
  rulesBtn.setAttribute('aria-expanded', 'false');
  rulesBtn.focus();
}

resultBox.addEventListener('click', openCategoryModal);
catModalClose.addEventListener('click', closeCategoryModal);
catModalDone.addEventListener('click', closeCategoryModal);
catModal.querySelector('.cat-modal-backdrop').addEventListener('click', closeCategoryModal);

rulesBtn.addEventListener('click', openRulesModal);
rulesModalClose.addEventListener('click', closeRulesModal);
rulesModalDone.addEventListener('click', closeRulesModal);
rulesModal.querySelector('.rules-modal-backdrop').addEventListener('click', closeRulesModal);

document.addEventListener('keydown', function(event) {
  if (event.key !== 'Escape') return;
  if (rulesModal.classList.contains('open')) {
    closeRulesModal();
    return;
  }
  if (catModal.classList.contains('open')) {
    closeCategoryModal();
  }
});

