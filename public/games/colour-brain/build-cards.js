#!/usr/bin/env node
/*
  Colour Brain: question bank builder.

  Usage (from the repo root):
    node public/games/colour-brain/build-cards.js
    node public/games/colour-brain/build-cards.js "C:\path\to\Colour Brain Questions Answers.txt"

  Reads  source/colour-brain-questions.txt  (or the path you pass in)
  Writes cards.json (next to this script).

  Each non-empty line is "Question - Answer", split on the LAST " - ".
  The answer is a comma-separated list of colours, each optionally followed by a
  note, e.g.  Yellow (Gold)   Black 'Blackadder'   Blue (Blue Meanies), Yellow (Yellow Submarine)
  Commas inside brackets (the Cluedo line) do not split the answer.

  Swatches are normalised to the 11 game colours. "Gold" -> Yellow and "Silver" -> Grey, and the
  original word is kept in `labels` / `answerText` so the host can show "Yellow (Gold)".
  Duplicate / near-duplicate questions are deliberately KEPT (they are question variations).
  Node built-ins only, no dependencies.
*/
'use strict';

const fs = require('fs');
const path = require('path');

const COLOURS = ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Pink', 'Brown', 'Black', 'White', 'Grey'];
const COLOUR_LOOKUP = {};
COLOURS.forEach((c) => { COLOUR_LOOKUP[c.toLowerCase()] = c; });
COLOUR_LOOKUP.gray = 'Grey'; // American spelling

// Words that stand in for a game colour. The original word is preserved as the label.
const ALIASES = { gold: { colour: 'Yellow', label: 'Gold' }, silver: { colour: 'Grey', label: 'Silver' } };

const sourcePath = process.argv[2] || path.join(__dirname, 'source', 'colour-brain-questions.txt');
const outPath = path.join(__dirname, 'cards.json');

function fail(lineNo, message, line) {
  console.error('ERROR line ' + lineNo + ': ' + message);
  if (line) console.error('  > ' + line);
  process.exit(1);
}

/* Split on commas that are not inside (...) or '...' */
function splitAnswer(text) {
  const parts = [];
  let depth = 0;
  let quote = false;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === "'" && depth === 0) {
      // A quote opens a note only after a space; apostrophes inside words stay words.
      const prev = text[i - 1];
      if (quote) quote = false;
      else if (prev === undefined || prev === ' ') quote = true;
    }
    if (ch === ',' && depth === 0 && !quote) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/* "Yellow (Gold)" -> { colour:'Yellow', label:'Gold', note:'' } */
function parseToken(token, lineNo, line) {
  const m = token.match(/^([A-Za-z]+)\s*(.*)$/);
  if (!m) fail(lineNo, 'cannot read colour in "' + token + '"', line);
  const word = m[1].toLowerCase();
  let rest = m[2].trim();
  if (rest.startsWith('(') && rest.endsWith(')')) rest = rest.slice(1, -1).trim();
  else if (rest.startsWith("'") && rest.endsWith("'") && rest.length > 1) rest = rest.slice(1, -1).trim();
  else if (rest) fail(lineNo, 'unexpected text after colour "' + token + '"', line);

  let colour = COLOUR_LOOKUP[word];
  let label = '';
  let note = '';
  if (!colour && ALIASES[word]) { colour = ALIASES[word].colour; label = ALIASES[word].label; }
  if (!colour) fail(lineNo, 'unknown colour "' + m[1] + '" (not one of the 11 game colours)', line);

  if (rest) {
    const alias = ALIASES[rest.toLowerCase()];
    if (alias && alias.colour === colour) label = alias.label; // "Yellow (Gold)", "Grey (Silver)"
    else note = rest;
  }
  return { colour, label, note };
}


const raw = fs.readFileSync(sourcePath, 'utf8').replace(/^\uFEFF/, '');
const lines = raw.split(/\r?\n/);
const cards = [];
const seenQuestions = {};
const repeats = [];

lines.forEach((original, index) => {
  const lineNo = index + 1;
  const line = original.trim();
  if (!line) return; // skip blank lines

  const cut = line.lastIndexOf(' - ');
  if (cut <= 0) fail(lineNo, 'no " - " separator between question and answer', line);
  const question = line.slice(0, cut).trim();
  const answerRaw = line.slice(cut + 3).trim();
  if (!question) fail(lineNo, 'empty question', line);
  if (!answerRaw) fail(lineNo, 'empty answer', line);

  const swatches = [];
  const labels = {};
  const notes = [];
  const display = [];

  splitAnswer(answerRaw).forEach((token) => {
    const t = parseToken(token, lineNo, line);
    if (swatches.indexOf(t.colour) === -1) swatches.push(t.colour);
    if (t.label) labels[t.colour] = t.label;
    if (t.note) notes.push(t.note);
    display.push(t.colour + (t.label ? ' (' + t.label + ')' : ''));
  });
  if (!swatches.length) fail(lineNo, 'no colours found in answer', line);

  // answerText is what the host prints: the colour names, with "(Gold)" / "(Silver)" kept.
  const answerText = display.filter((d, i) => display.indexOf(d) === i).join(', ');

  const key = question.toLowerCase();
  if (seenQuestions[key]) repeats.push('"' + question + '" (lines ' + seenQuestions[key] + ' and ' + lineNo + ')');
  else seenQuestions[key] = lineNo;

  cards.push({
    id: cards.length + 1,
    question,
    answerText,
    swatches,
    labels,
    note: notes.join('; ')
  });
});

// One card per line, so the file is easy to read and diff. Pure CRLF to match the repo's JSON files.
const body = cards.map((c) => '    ' + JSON.stringify(c)).join(',\r\n');
const json =
  '{\r\n' +
  '  "colours": ' + JSON.stringify(COLOURS) + ',\r\n' +
  '  "count": ' + cards.length + ',\r\n' +
  '  "cards": [\r\n' + body + '\r\n  ]\r\n}';
fs.writeFileSync(outPath, json, 'utf8');

const histogram = {};
cards.forEach((c) => { histogram[c.swatches.length] = (histogram[c.swatches.length] || 0) + 1; });

console.log('Read   : ' + sourcePath);
console.log('Wrote  : ' + outPath);
console.log('Cards  : ' + cards.length);
console.log('By number of colours: ' + Object.keys(histogram).sort((a, b) => a - b).map((k) => k + ' x' + histogram[k]).join(', '));
console.log('Gold/Silver kept as labels: ' + cards.filter((c) => Object.keys(c.labels).length).length);
console.log('Repeated questions kept (by design): ' + repeats.length);
repeats.forEach((r) => console.log('  - ' + r));
