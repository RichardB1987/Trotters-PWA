/* Blank Slate: tiny offline QR encoder (byte mode, EC level M, versions 1-6, max ~106 bytes).
   Copied from the Colour Brain / Dumb Dumber Dumbest page so Blank Slate needs no third-party CDN
   (Edge/browser Tracking Prevention can block cdnjs and log warnings). Exposes window.BSQR. */
(function () {
/* ---------- Tiny offline QR encoder (byte mode, EC level M, versions 1-6) ---------- */
var QR_VER = [null,
    { dc: 16, ec: 10, bl: 1 }, { dc: 28, ec: 16, bl: 1 }, { dc: 44, ec: 26, bl: 1 },
    { dc: 64, ec: 18, bl: 2 }, { dc: 86, ec: 24, bl: 2 }, { dc: 108, ec: 16, bl: 4 }];
var QR_ALIGN = [0, 0, 18, 22, 26, 30, 34];
var EXP = [], LOG = [];
(function () { var x = 1, i; for (i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
function gmul(a, b) { return (a && b) ? EXP[LOG[a] + LOG[b]] : 0; }
function rsRemainder(data, deg) {
    var gen = [1], i, j, res, f, next;
    for (i = 0; i < deg; i++) {
        next = [];
        for (j = 0; j <= gen.length; j++) next[j] = (j < gen.length ? gen[j] : 0) ^ (j > 0 ? gmul(gen[j - 1], EXP[i]) : 0);
        gen = next;
    }
    res = []; for (i = 0; i < deg; i++) res.push(0);
    for (i = 0; i < data.length; i++) {
        f = data[i] ^ res.shift(); res.push(0);
        for (j = 0; j < deg; j++) res[j] ^= gmul(gen[j + 1], f);
    }
    return res;
}
function qrEncode(text) {
    var bytes = unescape(encodeURIComponent(text)).split('').map(function (c) { return c.charCodeAt(0); });
    var ver = 0, v, info, bits = [], i, j, size, mod = [], fn = [];
    for (v = 1; v <= 6; v++) if (bytes.length + 2 <= QR_VER[v].dc) { ver = v; break; }
    if (!ver) return null;
    info = QR_VER[ver]; size = 17 + 4 * ver;
    function put(val, n) { for (var k = n - 1; k >= 0; k--) bits.push((val >>> k) & 1); }
    put(4, 4); put(bytes.length, 8); bytes.forEach(function (b) { put(b, 8); });
    for (i = 0; i < 4 && bits.length < info.dc * 8; i++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    for (i = 0; bits.length < info.dc * 8; i++) put(i % 2 ? 0x11 : 0xEC, 8);
    var data = []; for (i = 0; i < bits.length; i += 8) { var by = 0; for (j = 0; j < 8; j++) by = by * 2 + bits[i + j]; data.push(by); }
    var per = info.dc / info.bl, blocks = [], ecs = [];
    for (i = 0; i < info.bl; i++) { blocks.push(data.slice(i * per, (i + 1) * per)); ecs.push(rsRemainder(blocks[i], info.ec)); }
    var all = [];
    for (i = 0; i < per; i++) for (j = 0; j < info.bl; j++) all.push(blocks[j][i]);
    for (i = 0; i < info.ec; i++) for (j = 0; j < info.bl; j++) all.push(ecs[j][i]);
    for (i = 0; i < size; i++) { mod.push([]); fn.push([]); for (j = 0; j < size; j++) { mod[i].push(false); fn[i].push(false); } }
    function setF(x, y, d) { if (x >= 0 && y >= 0 && x < size && y < size) { mod[y][x] = d; fn[y][x] = true; } }
    for (i = 0; i < size; i++) { setF(6, i, i % 2 === 0); setF(i, 6, i % 2 === 0); }
    function finder(cx, cy) { for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) { var d = Math.max(Math.abs(dx), Math.abs(dy)); setF(cx + dx, cy + dy, d !== 2 && d !== 4); } }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    if (ver > 1) { var ap = QR_ALIGN[ver]; for (var ay = -2; ay <= 2; ay++) for (var ax = -2; ax <= 2; ax++) setF(ap + ax, ap + ay, Math.max(Math.abs(ax), Math.abs(ay)) !== 1); }
    function fmt(mask) {
        var rem = mask, b, a;
        for (a = 0; a < 10; a++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        b = ((mask << 10) | rem) ^ 0x5412;
        function bt(n) { return ((b >>> n) & 1) !== 0; }
        for (a = 0; a <= 5; a++) setF(8, a, bt(a));
        setF(8, 7, bt(6)); setF(8, 8, bt(7)); setF(7, 8, bt(8));
        for (a = 9; a < 15; a++) setF(14 - a, 8, bt(a));
        for (a = 0; a < 8; a++) setF(size - 1 - a, 8, bt(a));
        for (a = 8; a < 15; a++) setF(8, size - 15 + a, bt(a));
        setF(8, size - 8, true);
    }
    fmt(0);
    var n = 0, right, vert, x, y, up;
    for (right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (vert = 0; vert < size; vert++) for (j = 0; j < 2; j++) {
            x = right - j; up = ((right + 1) & 2) === 0; y = up ? size - 1 - vert : vert;
            if (!fn[y][x] && n < all.length * 8) { mod[y][x] = ((all[n >> 3] >>> (7 - (n & 7))) & 1) !== 0; n++; }
        }
    }
    function maskFn(m, x, y) {
        switch (m) {
            case 0: return (x + y) % 2 === 0;
            case 1: return y % 2 === 0;
            case 2: return x % 3 === 0;
            case 3: return (x + y) % 3 === 0;
            case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
            case 5: return x * y % 2 + x * y % 3 === 0;
            case 6: return (x * y % 2 + x * y % 3) % 2 === 0;
            default: return ((x + y) % 2 + x * y % 3) % 2 === 0;
        }
    }
    function applyMask(m) { for (var yy = 0; yy < size; yy++) for (var xx = 0; xx < size; xx++) if (!fn[yy][xx] && maskFn(m, xx, yy)) mod[yy][xx] = !mod[yy][xx]; }
    function penalty() {
        var p = 0, a, b, run, dark = 0, ln, dir, cur, prev, mt;
        for (a = 0; a < size; a++) for (dir = 0; dir < 2; dir++) {
            run = 1; ln = '';
            for (b = 0; b < size; b++) {
                cur = dir ? mod[b][a] : mod[a][b];
                ln += cur ? '1' : '0';
                if (b > 0) {
                    prev = dir ? mod[b - 1][a] : mod[a][b - 1];
                    if (cur === prev) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
                }
            }
            mt = ln.match(/(?=(00001011101|10111010000))/g); if (mt) p += 40 * mt.length;
        }
        for (a = 0; a < size - 1; a++) for (b = 0; b < size - 1; b++) { cur = mod[a][b]; if (cur === mod[a][b + 1] && cur === mod[a + 1][b] && cur === mod[a + 1][b + 1]) p += 3; }
        for (a = 0; a < size; a++) for (b = 0; b < size; b++) if (mod[a][b]) dark++;
        return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    }
    var best = 0, bestP = Infinity, m, pp;
    for (m = 0; m < 8; m++) { applyMask(m); fmt(m); pp = penalty(); if (pp < bestP) { bestP = pp; best = m; } applyMask(m); }
    applyMask(best); fmt(best);
    return mod;
}
function qrSvg(text) {
    var m = qrEncode(text), q = 4, s, d = '', x, y;
    if (!m) return '<p>URL too long for QR</p>';
    s = m.length + q * 2;
    for (y = 0; y < m.length; y++) for (x = 0; x < m.length; x++) if (m[y][x]) d += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z';
    return '<svg viewBox="0 0 ' + s + ' ' + s + '" shape-rendering="crispEdges"><rect width="' + s + '" height="' + s + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
}
window.BSQR = { encode: qrEncode, svg: qrSvg, maxBytes: 106 };
})();
