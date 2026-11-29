/* CartoKob — Transports d'Île-de-France en mouvement
   Horaires prévus (GTFS IDFM) interpolés le long des tracés. Aucun CDN : Leaflet est local. */
(function () {
'use strict';

var BUS_MIN_Z = 11, B = 600, T_START = 14400, T_END = 100800, W_M = 40075016.686;
var KX = 111320 * Math.cos(48.85 * Math.PI / 180), KY = 110574;
var KINDS = ['bus', 'tram', 'metro', 'train', 'rer'];
var KLAB = { bus: 'Bus', tram: 'Tramway', metro: 'Métro', train: 'Train', rer: 'RER' };
var DAYS = { semaine: ['Jour de semaine', 'lundi 30 novembre 2026'], samedi: ['Samedi', '28 novembre 2026'], dimanche: ['Dimanche', '29 novembre 2026'] };
var DPR = Math.min(window.devicePixelRatio || 1, 2);

var S = { day: null, t: 8 * 3600, speed: 30, playing: true, f: { bus: 1, tram: 1, metro: 1, train: 1, rer: 1 },
          theme: 'jour', sel: null, follow: false };
var FOND = null, fondOn = false, tilesOk = false, tileErr = 0;
var chunks = {}, pending = {}, manifest = null, gares = [], epoch = 0, LINES = [], lsCache = null;

/* ---------- registre appelé par les fichiers de données ---------- */
window.TC = {
  manifest: function (m) { if (m.date === (S.day && S.day.date)) { manifest = m; onManifest(); } },
  reg: function (d) { buildChunk(d); },
  gares: function (g) { buildGares(g); },
  fond: function (f) { buildFond(f); },
  lignes: function (l) { LINES = l.map(function (a) { return { rid: a[0], s: a[1], l: a[2], c: a[3], t: a[4], k: a[5], ch: a[6], bb: a[7] }; }); LINES.sort(lineCmp); }
};

function lonU(lo) { return (lo + 180) / 360; }
function latU(la) { return 0.5 - Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360)) / (2 * Math.PI); }
function $(id) { return document.getElementById(id); }
function fmt(t) { t = Math.floor(t) % 86400; var h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60); return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m; }
function loadScript(src, ok, ko) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = ko || function () {}; document.head.appendChild(s); }

/* ---------- carte ---------- */
var map = L.map('map', { zoomControl: true, zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false, minZoom: 8, maxZoom: 18,
  center: [48.86, 2.35], zoom: 11, attributionControl: true, preferCanvas: true });
var IGN = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
var lPlan = L.tileLayer(IGN + '&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&FORMAT=image/png', { maxNativeZoom: 18, maxZoom: 18, attribution: 'Fond © IGN' });
var lPhoto = L.tileLayer(IGN + '&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&FORMAT=image/jpeg', { maxNativeZoom: 18, maxZoom: 18, attribution: 'Fond © IGN' });
lPlan.addTo(map);
[lPlan, lPhoto].forEach(function (l) {
  l.on('tileload', function () { tilesOk = true; if (fondOn) { fondOn = false; staticKey = ''; } });
  l.on('tileerror', function () { tileErr++; if (!tilesOk && tileErr >= 3 && !fondOn) { fondOn = true; staticKey = ''; try { map.attributionControl.removeAttribution('Fond © IGN'); map.attributionControl.addAttribution('Limites communales simplifiées'); } catch (e) {} if (!FOND) loadScript('donnees/fond.js'); } });
});
map.attributionControl.setPrefix('<a href="https://cartokob.com" target="_blank" rel="noopener">CartoKob</a> · Horaires prévus © Île-de-France Mobilités');
map.fitBounds([[48.55, 1.9], [49.1, 2.9]]);

var cS = document.createElement('canvas'), cV = document.createElement('canvas');
cS.className = cV.className = 'cv'; cS.style.zIndex = 450; cV.style.zIndex = 460;
map.getContainer().appendChild(cS); map.getContainer().appendChild(cV);
var gS = cS.getContext('2d'), gV = cV.getContext('2d');
var VW = 0, VH = 0;
function resize() {
  var s = map.getSize(); VW = s.x; VH = s.y;
  [cS, cV].forEach(function (c) { c.width = VW * DPR; c.height = VH * DPR; c.style.width = VW + 'px'; c.style.height = VH + 'px'; });
  staticKey = '';
  var h = $('hud').offsetHeight; document.querySelector('.leaflet-bottom.leaflet-right').style.bottom = (h + 12) + 'px'; $('card').style.bottom = 'calc(' + (h + 18) + 'px + env(safe-area-inset-bottom))';
}
map.on('resize', resize); window.addEventListener('resize', resize); resize();

function view() {
  var z = map.getZoom(), sc = 256 * Math.pow(2, z), cp = map.project(map.getCenter(), z);
  return { z: z, sc: sc, ox: cp.x - VW / 2, oy: cp.y - VH / 2 };
}

/* ---------- construction des paquets de données ---------- */
function buildChunk(d) {
  if (!S.day || d.date !== S.day.date) return;
  var c = { id: d.id, routes: d.routes, stops: d.stops, paths: d.paths };
  var bb = [9, 9, -9, -9];
  c.sh = d.shapes.map(function (a) {
    var n = a.length / 2, mx = new Float64Array(n), my = new Float64Array(n), cum = new Float64Array(n);
    var x = 0, y = 0, lo, la, plo = 0, pla = 0;
    for (var i = 0; i < n; i++) {
      if (i === 0) { x = a[0]; y = a[1]; } else { x += a[2 * i]; y += a[2 * i + 1]; }
      lo = x / 1e5; la = y / 1e5; mx[i] = lonU(lo); my[i] = latU(la);
      if (i) cum[i] = cum[i - 1] + Math.hypot((lo - plo) * KX, (la - pla) * KY);
      plo = lo; pla = la;
    }
    var L = cum[n - 1] || 1; for (i = 0; i < n; i++) cum[i] /= L;
    var s = { mx: mx, my: my, cum: cum, n: n, route: 0, p2d: null,
      x0: Math.min.apply(null, [mx[0], mx[n - 1]]), bb: [1, 1, 0, 0] };
    var b0 = 9, b1 = 9, b2 = -9, b3 = -9;
    for (i = 0; i < n; i++) { if (mx[i] < b0) b0 = mx[i]; if (my[i] < b1) b1 = my[i]; if (mx[i] > b2) b2 = mx[i]; if (my[i] > b3) b3 = my[i]; }
    s.bb = [b0, b1, b2, b3];
    bb = [Math.min(bb[0], b0), Math.min(bb[1], b1), Math.max(bb[2], b2), Math.max(bb[3], b3)];
    return s;
  });
  c.bb = bb;
  c.pathF = d.paths.map(function (p, i) {
    c.sh[p[1]].route = p[0];
    var r = p[4], f = new Float64Array(r.length), acc = 0;
    for (var j = 0; j < r.length; j++) { acc += r[j]; f[j] = acc / 1e5; }
    return f;
  });
  var np = d.pats.length;
  c.pRid = new Array(np); c.rids = {}; lsCache = null; c.pArr = new Array(np); c.pDw = new Array(np); c.pPath = new Int32Array(np); c.dur = new Int32Array(np); c.pKind = new Uint8Array(np);
  for (var k = 0; k < np; k++) {
    var p = d.pats[k], r = p[1], arr = new Int32Array(r.length), acc = 0;
    for (var j = 0; j < r.length; j++) { acc += r[j]; arr[j] = acc; }
    c.pArr[k] = arr; c.pDw[k] = p[2] ? Int32Array.from(p[2]) : null; c.pPath[k] = p[0];
    c.dur[k] = arr[arr.length - 1] + (c.pDw[k] ? c.pDw[k][arr.length - 1] : 0);
    c.pKind[k] = KINDS.indexOf(d.routes[d.paths[p[0]][0]][4]); c.pRid[k] = d.routes[d.paths[p[0]][0]][5]; c.rids[c.pRid[k]] = 1;
  }
  var nt = d.trips.length / 2; c.nt = nt; c.tS = new Int32Array(nt); c.tP = new Int32Array(nt);
  var nb = Math.ceil(T_END / B) + 2, cnt = new Int32Array(nb);
  for (var i = 0; i < nt; i++) {
    c.tS[i] = d.trips[2 * i]; c.tP[i] = d.trips[2 * i + 1];
    var b0 = Math.floor(c.tS[i] / B), b1 = Math.floor((c.tS[i] + c.dur[c.tP[i]]) / B);
    for (var b = b0; b <= b1 && b < nb; b++) cnt[b]++;
  }
  c.bk = new Array(nb); for (b = 0; b < nb; b++) c.bk[b] = new Int32Array(cnt[b]);
  cnt.fill(0);
  for (i = 0; i < nt; i++) {
    b0 = Math.floor(c.tS[i] / B); b1 = Math.floor((c.tS[i] + c.dur[c.tP[i]]) / B);
    for (b = b0; b <= b1 && b < nb; b++) c.bk[b][cnt[b]++] = i;
  }
  chunks[d.id] = c; delete pending[d.id]; staticKey = ''; ui();
}

function buildGares(g) {
  gares = g.map(function (a) { return { n: a[0], x: lonU(a[1]), y: latU(a[2]), k: a[3], l: a[4] }; });
  staticKey = '';
}

/* ---------- chargement ---------- */
function base() { return 'donnees/' + S.day.id + '/'; }
function setDay(id) {
  epoch++; chunks = {}; pending = {}; manifest = null; gares = []; LINES = []; S.line = null; lsCache = null; pillUpdate(); S.sel = null; $('card').hidden = true;
  S.day = { id: id, date: { semaine: '20261130', samedi: '20261128', dimanche: '20261129' }[id] };
  var b = document.querySelectorAll('#days button'); for (var i = 0; i < b.length; i++) b[i].classList.toggle('on', b[i].dataset.d === id);
  $('dayName').textContent = DAYS[id][0]; $('dayNote').textContent = DAYS[id][1] + ' · horaires prévus';
  notice('Chargement du réseau…');
  loadScript(base() + 'index.js', null, function () { notice('Données introuvables'); });
}
function onManifest() { loadScript(base() + 'gares.js'); loadScript(base() + 'lignes.js'); loadFer(); wantChunks(); }
function loadFer() { var m = manifest.chunks.filter(function (c) { return c.id === 'fer'; })[0]; if (m) fetchChunk(m); }
function fetchChunk(m) {
  if (chunks[m.id] || pending[m.id]) return; pending[m.id] = 1; var e = epoch;
  loadScript(base() + m.file, function () { if (e === epoch) ui(); }, function () { delete pending[m.id]; });
}
function wantChunks() {
  if (!manifest) return; var z = map.getZoom(); if (z < BUS_MIN_Z || !S.f.bus) return;
  var b = map.getBounds().pad(0.25), w = b.getWest(), e = b.getEast(), s = b.getSouth(), n = b.getNorth();
  manifest.chunks.forEach(function (m) {
    if (m.id === 'fer') return; var q = m.bbox;
    if (q[0] <= e && q[2] >= w && q[1] <= n && q[3] >= s) fetchChunk(m);
  });
}
map.on('moveend zoomend', function () { wantChunks(); ui(); });
var noticeT;
function notice(t, ms) { var n = $('notice'); n.textContent = t; n.style.display = t ? 'block' : 'none'; clearTimeout(noticeT); if (ms) noticeT = setTimeout(function () { n.style.display = 'none'; }, ms); }
function ui() {
  var np = Object.keys(pending).length;
  if (np) notice('Chargement du réseau… (' + np + ')'); else if ($('notice').textContent.indexOf('Chargement') === 0) notice('');
  else if (map.getZoom() < BUS_MIN_Z && S.f.bus && !np) notice('Zoomez pour voir les bus', 0);
  if (map.getZoom() >= BUS_MIN_Z && $('notice').textContent.indexOf('Zoomez') === 0) notice('');
}

/* ---------- sprites ---------- */
var sprites = {}, nSprites = 0;
function rr(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function circ(g, x, y, r, f) { g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fillStyle = f; g.fill(); }
function shade(g, f) { g.save(); g.clip(); g.fillStyle = f; g.fillRect(0, 0, 100, 56); g.restore(); }
var GLASS = '#e4f4ff', DARK = '#232b31';
function drawVeh(g, kind, col) {
  g.save();
  g.fillStyle = 'rgba(0,0,0,.18)'; g.beginPath(); g.ellipse(50, 51, 45, 3.6, 0, 0, 6.2832); g.fill();
  var i, j;
  if (kind === 'bus') {
    rr(g, 3, 8, 94, 36, 9); g.fillStyle = col; g.fill();
    g.save(); rr(g, 3, 8, 94, 36, 9); g.clip(); g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(0, 8, 100, 6); g.fillStyle = 'rgba(0,0,0,.2)'; g.fillRect(0, 36, 100, 8); g.restore();
    g.fillStyle = GLASS; for (i = 0; i < 4; i++) { rr(g, 9 + i * 14.5, 15, 11, 12.5, 2.5); g.fill(); }
    rr(g, 62, 15, 9, 24, 2); g.fillStyle = '#cbe7fa'; g.fill();
    g.beginPath(); g.moveTo(77, 15); g.lineTo(90, 15); g.quadraticCurveTo(95, 15, 95.5, 21); g.lineTo(96, 30); g.lineTo(77, 30); g.closePath(); g.fillStyle = '#cfeaff'; g.fill();
    circ(g, 94.5, 37, 2.6, '#ffe27a'); circ(g, 5.5, 37, 2, '#ff5a52');
    [22, 74].forEach(function (x) { circ(g, x, 44, 8, DARK); circ(g, x, 44, 3.3, '#b7c3cb'); });
  } else if (kind === 'train') {
    rr(g, 2, 13, 96, 29, 8); g.fillStyle = col; g.fill();
    g.save(); rr(g, 2, 13, 96, 29, 8); g.clip(); g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(0, 13, 100, 5); g.fillStyle = 'rgba(0,0,0,.24)'; g.fillRect(0, 34, 100, 8); g.restore();
    g.fillStyle = GLASS; for (i = 0; i < 3; i++) for (j = 0; j < 3; j++) { rr(g, 6 + i * 31 + j * 9, 18.5, 7, 9, 1.6); g.fill(); }
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(33, 13, 1.3, 29); g.fillRect(65.5, 13, 1.3, 29);
    g.beginPath(); g.moveTo(88, 17.5); g.lineTo(95, 19); g.quadraticCurveTo(97.5, 21, 97.5, 28); g.lineTo(88, 28); g.closePath(); g.fillStyle = '#cdeaff'; g.fill();
    g.strokeStyle = '#4d5c66'; g.lineWidth = 1.6; g.lineCap = 'round'; g.beginPath(); g.moveTo(43, 13); g.lineTo(50, 5); g.lineTo(57, 13); g.moveTo(45, 5); g.lineTo(55, 5); g.stroke();
    circ(g, 97, 36, 2.2, '#ffe27a');
    [11, 23, 42, 57, 76, 89].forEach(function (x) { circ(g, x, 43, 3.6, DARK); });
  } else if (kind === 'rer') {
    rr(g, 2, 7, 96, 37, 7); g.fillStyle = col; g.fill();
    g.save(); rr(g, 2, 7, 96, 37, 7); g.clip(); g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(0, 7, 100, 4); g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, 37, 100, 7); g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(0, 21.4, 100, 2.2); g.restore();
    g.fillStyle = GLASS; for (i = 0; i < 3; i++) for (j = 0; j < 4; j++) { rr(g, 5 + i * 31 + j * 7.2, 11.5, 5.4, 7.5, 1.2); g.fill(); rr(g, 5 + i * 31 + j * 7.2, 25.5, 5.4, 8.5, 1.2); g.fill(); }
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(33, 7, 1.3, 37); g.fillRect(65.5, 7, 1.3, 37);
    g.beginPath(); g.moveTo(88, 12); g.lineTo(94.5, 13.5); g.quadraticCurveTo(97.5, 16, 97.5, 31); g.lineTo(88, 31); g.closePath(); g.fillStyle = '#cdeaff'; g.fill();
    g.strokeStyle = '#4d5c66'; g.lineWidth = 1.6; g.lineCap = 'round'; g.beginPath(); g.moveTo(43, 7); g.lineTo(50, 0.5); g.lineTo(57, 7); g.moveTo(45, 0.5); g.lineTo(55, 0.5); g.stroke();
    circ(g, 96.5, 38.5, 2.2, '#ffe27a');
    [11, 23, 42, 57, 76, 89].forEach(function (x) { circ(g, x, 45, 3.8, DARK); });
  } else if (kind === 'metro') {
    rr(g, 3, 11, 94, 31, 8); g.fillStyle = col; g.fill();
    g.save(); rr(g, 3, 11, 94, 31, 8); g.clip(); g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(0, 11, 100, 5); g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(0, 35, 100, 7); g.restore();
    g.fillStyle = GLASS; for (i = 0; i < 5; i++) { rr(g, 8 + i * 16, 16.5, 12, 12.5, 2); g.fill(); }
    g.fillStyle = 'rgba(255,255,255,.45)'; [30, 62].forEach(function (x) { g.fillRect(x, 11, 1.4, 24); });
    rr(g, 88.5, 16, 6.5, 13.5, 2); g.fillStyle = '#cdeaff'; g.fill();
    circ(g, 95.5, 37, 2.2, '#fff3b0');
    [13, 31, 69, 87].forEach(function (x) { circ(g, x, 43, 3.4, DARK); });
  } else { /* tram */
    [[2, 44], [54, 44]].forEach(function (s) { rr(g, s[0], 17, s[1], 25, 7); g.fillStyle = col; g.fill(); });
    g.save(); rr(g, 2, 17, 44, 25, 7); g.clip(); g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(0, 17, 100, 4); g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(0, 36, 100, 6); g.restore();
    g.save(); rr(g, 54, 17, 44, 25, 7); g.clip(); g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(0, 17, 100, 4); g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(0, 36, 100, 6); g.restore();
    g.fillStyle = '#39464f'; rr(g, 44, 21, 12, 17, 2); g.fill(); g.strokeStyle = '#6b7b86'; g.lineWidth = 1; for (i = 0; i < 4; i++) { g.beginPath(); g.moveTo(46 + i * 3, 21); g.lineTo(46 + i * 3, 38); g.stroke(); }
    g.fillStyle = GLASS; rr(g, 6, 21.5, 14, 11, 2.5); g.fill(); rr(g, 22, 21.5, 14, 11, 2.5); g.fill(); rr(g, 58, 21.5, 14, 11, 2.5); g.fill(); rr(g, 74, 21.5, 12, 11, 2.5); g.fill();
    g.beginPath(); g.moveTo(88, 21); g.lineTo(94, 21.5); g.quadraticCurveTo(97, 23, 97, 31); g.lineTo(88, 31); g.closePath(); g.fillStyle = '#cdeaff'; g.fill();
    g.strokeStyle = '#4d5c66'; g.lineWidth = 1.5; g.lineCap = 'round'; g.beginPath(); g.moveTo(14, 17); g.lineTo(23, 8); g.lineTo(32, 17); g.moveTo(17, 8); g.lineTo(29, 8); g.stroke();
    circ(g, 96.5, 37, 2.1, '#ffe27a');
    [12, 36, 64, 87].forEach(function (x) { circ(g, x, 43, 3.3, DARK); });
  }
  g.restore();
}
function sprite(kind, col, dir, W) {
  var key = kind + col + dir + W, s = sprites[key]; if (s) return s;
  if (nSprites > 1800) { sprites = {}; nSprites = 0; }
  var H = Math.round(W * 0.56), cv = document.createElement('canvas'); cv.width = Math.ceil(W * DPR); cv.height = Math.ceil(H * DPR);
  var g = cv.getContext('2d'); g.scale(cv.width / 100, cv.height / 56);
  if (dir < 0) { g.translate(100, 0); g.scale(-1, 1); }
  drawVeh(g, kind, col); s = sprites[key] = { cv: cv, W: W, H: H }; nSprites++; return s;
}
function badge(txt, bg, fg, fs) {
  var key = 'b' + txt + bg + fs, s = sprites[key]; if (s) return s;
  var cv = document.createElement('canvas'), g = cv.getContext('2d'); g.font = '800 ' + fs * DPR + 'px ' + getComputedStyle(document.body).fontFamily;
  var w = Math.ceil(g.measureText(txt).width + fs * 1.1 * DPR), h = Math.ceil(fs * 1.55 * DPR); cv.width = w + 4; cv.height = h + 4;
  g = cv.getContext('2d'); g.font = '800 ' + fs * DPR + 'px ' + getComputedStyle(document.body).fontFamily; g.textAlign = 'center'; g.textBaseline = 'middle';
  rr(g, 2, 2, w, h, h * .32); g.fillStyle = bg; g.fill(); g.lineWidth = 1.6 * DPR; g.strokeStyle = '#fff'; g.stroke();
  g.fillStyle = fg; g.fillText(txt, 2 + w / 2, 2 + h / 2 + DPR * .4);
  s = sprites[key] = { cv: cv, W: (w + 4) / DPR, H: (h + 4) / DPR }; nSprites++; return s;
}
function iconW(kind, z) {
  z -= kind === 'train' || kind === 'rer' ? 2 : 3; /* ronds jusqu'à un zoom plus avancé, véhicules ensuite */
  if (kind === 'bus') return z < 13 ? 0 : z === 13 ? 22 : z === 14 ? 30 : z === 15 ? 40 : z === 16 ? 54 : 68;
  if (kind === 'metro') return z < 12 ? 0 : z === 12 ? 15 : z === 13 ? 24 : z === 14 ? 34 : z === 15 ? 48 : z === 16 ? 64 : 80;
  if (kind === 'tram') return z < 12 ? 0 : z === 12 ? 15 : z === 13 ? 24 : z === 14 ? 34 : z === 15 ? 48 : z === 16 ? 64 : 80;
  return z < 10 ? 0 : z === 10 ? 14 : z === 11 ? 20 : z === 12 ? 28 : z === 13 ? 38 : z === 14 ? 50 : z === 15 ? 64 : z === 16 ? 80 : 100; /* train, rer */
}
function badgeMin(kind) { return kind === 'bus' ? 18 : kind === 'tram' ? 17 : kind === 'metro' ? 16 : 14; }

/* ---------- fond de carte vectoriel (repli si les tuiles IGN ne chargent pas) ---------- */
function buildFond(f) {
  var o = { ox0: lonU(2.35), oy0: latU(48.85) }; o.path = new Path2D(); o.dep = new Path2D(); o.lab = [];
  function ring(P, a) {
    var x = 0, y = 0;
    for (var i = 0; i < a.length; i += 2) {
      if (i === 0) { x = a[0]; y = a[1]; } else { x += a[i]; y += a[i + 1]; }
      var X = (lonU(x / 1e4) - o.ox0) * W_M, Y = (latU(y / 1e4) - o.oy0) * W_M;
      if (i === 0) P.moveTo(X, Y); else P.lineTo(X, Y);
    }
    P.closePath();
  }
  f.com.forEach(function (c) { c[4].forEach(function (r) { ring(o.path, r); }); o.lab.push({ n: c[0], a: c[1], x: lonU(c[2]), y: latU(c[3]) }); });
  f.dep.forEach(function (d) { d[2].forEach(function (r) { ring(o.dep, r); }); });
  FOND = o; staticKey = '';
}
function drawFond(g, v, u0, v0, u1, v1, nuit) {
  var k = v.sc / W_M, z = v.z;
  g.setTransform(DPR * k, 0, 0, DPR * k, DPR * (FOND.ox0 * v.sc - v.ox), DPR * (FOND.oy0 * v.sc - v.oy));
  g.fillStyle = nuit ? '#1b2a39' : '#f4f5f0'; g.fill(FOND.path, 'evenodd');
  g.lineJoin = 'round'; g.strokeStyle = nuit ? '#2c4054' : '#d3d9d1'; g.lineWidth = (z >= 12 ? 1.1 : .7) / k; g.stroke(FOND.path);
  g.strokeStyle = nuit ? '#52697f' : '#a9b4ad'; g.lineWidth = 1.8 / k; g.stroke(FOND.dep);
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  var amin = z < 9 ? 1e9 : z === 9 ? 60 : z === 10 ? 30 : z === 11 ? 12 : z === 12 ? 4 : z === 13 ? 1.2 : 0;
  if (amin > 1e8) return;
  g.font = '600 ' + (z >= 13 ? 12 : 11) + 'px ' + getComputedStyle(document.body).fontFamily; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  var occ = {};
  for (var i = 0; i < FOND.lab.length; i++) {
    var l = FOND.lab[i]; if (l.a < amin) break; if (l.x < u0 || l.x > u1 || l.y < v0 || l.y > v1) continue;
    var x = l.x * v.sc - v.ox, y = l.y * v.sc - v.oy, kk = Math.floor(x / 95) + ',' + Math.floor(y / 17); if (occ[kk]) continue; occ[kk] = 1;
    g.lineWidth = 3; g.strokeStyle = nuit ? 'rgba(27,42,57,.9)' : 'rgba(244,245,240,.92)'; g.strokeText(l.n, x, y);
    g.fillStyle = nuit ? '#8fa4b6' : '#7c8a84'; g.fillText(l.n, x, y);
  }
  g.textAlign = 'start';
}

/* ---------- tracés et gares (couche statique) ---------- */
var staticKey = '';
function shapePath(sh) {
  if (sh.p2d) return sh.p2d;
  var p = new Path2D(), x0 = sh.mx[0], y0 = sh.my[0]; sh.ox = x0; sh.oy = y0;
  for (var i = 0; i < sh.n; i++) { var x = (sh.mx[i] - x0) * W_M, y = (sh.my[i] - y0) * W_M; if (i) p.lineTo(x, y); else p.moveTo(x, y); }
  return (sh.p2d = p);
}
function inView(bb, u0, v0, u1, v1) { return bb[0] <= u1 && bb[2] >= u0 && bb[1] <= v1 && bb[3] >= v0; }
var LW = { bus: [0, 0, 1.1, 1.4, 1.8, 2.4], tram: 2.4, metro: 2.6, train: 3, rer: 3.6 };
function drawStatic(v) {
  var g = gS, nuit = S.theme !== 'jour';
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cS.width, cS.height);
  var u0 = v.ox / v.sc, v0 = v.oy / v.sc, u1 = (v.ox + VW) / v.sc, v1 = (v.oy + VH) / v.sc, k = v.sc / W_M, z = v.z;
  if (fondOn && FOND) drawFond(g, v, u0, v0, u1, v1, nuit);
  g.lineJoin = 'round'; g.lineCap = 'round';
  KINDS.forEach(function (kind) {
    if (!S.f[kind]) return; if (kind === 'bus' && z < 12) return;
    var lw = kind === 'bus' ? (z >= 17 ? 2.6 : z >= 15 ? 2 : z >= 13 ? 1.4 : 1) : LW[kind];
    if (kind !== 'bus' && z < 9) lw *= .7;
    for (var id in chunks) {
      var c = chunks[id]; if (!inView(c.bb, u0, v0, u1, v1)) continue;
      for (var i = 0; i < c.sh.length; i++) {
        var sh = c.sh[i], r = c.routes[sh.route]; if (r[4] !== kind) continue; if (!inView(sh.bb, u0, v0, u1, v1)) continue;
        var p = shapePath(sh);
        g.setTransform(DPR * k, 0, 0, DPR * k, DPR * (sh.ox * v.sc - v.ox), DPR * (sh.oy * v.sc - v.oy));
        var dm = S.line ? .35 : 1;
        if (kind !== 'bus') { g.strokeStyle = nuit ? 'rgba(10,18,26,.85)' : 'rgba(255,255,255,.92)'; g.globalAlpha = dm; g.lineWidth = (lw + 2.4) / k; g.stroke(p); }
        g.strokeStyle = r[2]; g.globalAlpha = dm * (kind === 'bus' ? (z >= 14 ? .55 : .38) : .95); g.lineWidth = lw / k; g.stroke(p); g.globalAlpha = 1;
      }
    }
  });
  if (S.line) {
    var lw2 = z < 10 ? 4 : 5.5, rid = S.line.rid;
    for (var id2 in chunks) {
      var c2 = chunks[id2]; if (!c2.rids[rid] || !inView(c2.bb, u0, v0, u1, v1)) continue;
      for (var i2 = 0; i2 < c2.sh.length; i2++) {
        var sh2 = c2.sh[i2], r2 = c2.routes[sh2.route]; if (r2[5] !== rid || !inView(sh2.bb, u0, v0, u1, v1)) continue;
        var p2 = shapePath(sh2); g.setTransform(DPR * k, 0, 0, DPR * k, DPR * (sh2.ox * v.sc - v.ox), DPR * (sh2.oy * v.sc - v.oy));
        g.strokeStyle = 'rgba(255,255,255,.96)'; g.lineWidth = (lw2 + 3) / k; g.stroke(p2); g.strokeStyle = r2[2]; g.lineWidth = lw2 / k; g.stroke(p2);
      }
    }
  }
  /* gares */
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (z >= 10 && gares.length) {
    var rad = z < 12 ? 2.4 : z < 14 ? 3.6 : 5, occ = {}, lab = z >= 13 && !S.line;
    g.font = '700 ' + (z >= 15 ? 12.5 : 11) + 'px ' + getComputedStyle(document.body).fontFamily; g.textBaseline = 'middle'; g.lineJoin = 'round';
    for (var i = 0; i < gares.length; i++) {
      var s = gares[i]; if (s.x < u0 || s.x > u1 || s.y < v0 || s.y > v1) continue;
      var ok = false; for (var q = 0; q < s.k.length; q++) if (S.f[s.k[q]]) ok = true; if (!ok) continue;
      var x = s.x * v.sc - v.ox, y = s.y * v.sc - v.oy;
      g.beginPath(); g.arc(x, y, rad, 0, 6.2832); g.fillStyle = nuit ? '#10202c' : '#fff'; g.fill(); g.lineWidth = 1.4; g.strokeStyle = nuit ? '#e7f3fa' : '#1c2f3d'; g.stroke();
      if (lab) {
        var cx = Math.floor(x / 80), cy = Math.floor(y / 15), kk = cx + ',' + cy; if (occ[kk]) continue; occ[kk] = 1;
        g.lineWidth = 3.4; g.strokeStyle = nuit ? 'rgba(10,20,30,.9)' : 'rgba(255,255,255,.92)'; g.strokeText(s.n, x + rad + 3, y); g.fillStyle = nuit ? '#e7f3fa' : '#16303f'; g.fillText(s.n, x + rad + 3, y);
      }
    }
  }
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (S.line) drawLineStops(g, v, u0, v0, u1, v1, nuit);
}

function lineStops() {
  var key = Object.keys(chunks).length + '|' + S.line.rid; if (lsCache && lsCache.key === key) return lsCache.list;
  var seen = {}, list = [];
  for (var id in chunks) {
    var c = chunks[id]; if (!c.rids[S.line.rid]) continue;
    c.paths.forEach(function (p) {
      if (c.routes[p[0]][5] !== S.line.rid) return;
      p[3].forEach(function (si) { var st = c.stops[si], k = st[0] + Math.round(st[1] * 300) + Math.round(st[2] * 300); if (seen[k]) return; seen[k] = 1; list.push({ n: st[0], x: lonU(st[1]), y: latU(st[2]) }); });
    });
  }
  lsCache = { key: key, list: list }; return list;
}
function drawLineStops(g, v, u0, v0, u1, v1, nuit) {
  var z = v.z, rad = z < 11 ? 3 : z < 13 ? 4 : 5.5, lab = z >= 12, occ = {}, col = S.line.c;
  g.font = '700 ' + (z >= 15 ? 12.5 : 11.5) + 'px ' + getComputedStyle(document.body).fontFamily; g.textBaseline = 'middle'; g.lineJoin = 'round';
  lineStops().forEach(function (s) {
    if (s.x < u0 || s.x > u1 || s.y < v0 || s.y > v1) return;
    var x = s.x * v.sc - v.ox, y = s.y * v.sc - v.oy;
    g.beginPath(); g.arc(x, y, rad, 0, 6.2832); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 2.2; g.strokeStyle = col; g.stroke(); g.lineWidth = .8; g.strokeStyle = '#10222f'; g.stroke();
    if (lab) {
      var kk = Math.floor(x / 70) + ',' + Math.floor(y / 14); if (occ[kk]) return; occ[kk] = 1;
      g.lineWidth = 3.4; g.strokeStyle = nuit ? 'rgba(10,20,30,.9)' : 'rgba(255,255,255,.93)'; g.strokeText(s.n, x + rad + 3, y); g.fillStyle = nuit ? '#e7f3fa' : '#16303f'; g.fillText(s.n, x + rad + 3, y);
    }
  });
}

/* ---------- boucle d'animation ---------- */
var drawn = { n: 0, x: new Float32Array(20000), y: new Float32Array(20000), c: new Array(20000), t: new Int32Array(20000), d: new Int8Array(20000), k: new Uint8Array(20000), m: new Uint8Array(20000) };
var counts = { bus: 0, tram: 0, metro: 0, train: 0, rer: 0 };
var last = performance.now(), lastUi = 0, fps = 60;

function posOf(c, ti, t, out) {
  var k = c.tP[ti], rel = t - c.tS[ti], arr = c.pArr[k], lo = 0, hi = arr.length - 1;
  while (lo < hi) { var m = (lo + hi + 1) >> 1; if (arr[m] <= rel) lo = m; else hi = m - 1; }
  var i = lo, dw = c.pDw[k], f = c.pathF[c.pPath[k]], dwell = dw ? dw[i] : 0, fr;
  if (i === arr.length - 1 || rel < arr[i] + dwell) { fr = f[i]; out.i = i; out.u = 0; }
  else {
    var t0 = arr[i] + dwell, t1 = arr[i + 1], u = (rel - t0) / (t1 - t0 || 1);
    out.i = i; out.u = u;
    if (c.pKind[k] > 1) u = u * u * (3 - 2 * u) * .75 + u * .25;
    fr = f[i] + (f[i + 1] - f[i]) * u;
  }
  var sh = c.sh[c.paths[c.pPath[k]][1]], cum = sh.cum, a = 0, b = sh.n - 1;
  while (a < b - 1) { var mm = (a + b) >> 1; if (cum[mm] <= fr) a = mm; else b = mm; }
  var d = cum[b] - cum[a], w = d > 1e-12 ? (fr - cum[a]) / d : 0; if (w < 0) w = 0; else if (w > 1) w = 1;
  out.mx = sh.mx[a] + (sh.mx[b] - sh.mx[a]) * w; out.my = sh.my[a] + (sh.my[b] - sh.my[a]) * w; out.dx = sh.mx[b] - sh.mx[a];
  return out;
}
var P = { mx: 0, my: 0, dx: 1, i: 0, u: 0 };

function frame(now) {
  var dt = Math.min((now - last) / 1000, .25); last = now; fps = fps * .95 + (1 / Math.max(dt, .001)) * .05;
  if (S.playing) { S.t += dt * S.speed; if (S.t >= T_END) S.t = T_START + (S.t - T_END); }
  var v = view(), key = [v.ox.toFixed(1), v.oy.toFixed(1), v.z, S.theme, S.line ? S.line.rid : '', fondOn && FOND ? 1 : 0, Object.keys(chunks).length, gares.length, KINDS.map(function (k) { return S.f[k]; }).join('')].join('|');
  if (key !== staticKey) { staticKey = key; drawStatic(v); }
  var g = gV; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cV.width, cV.height); g.setTransform(DPR, 0, 0, DPR, 0, 0);
  var t = S.t, bi = Math.floor(t / B), n = 0, z = v.z, sc = v.sc, selOK = false, lineN = 0;
  counts.bus = counts.tram = counts.metro = counts.train = counts.rer = 0;
  var u0 = v.ox / sc, v0 = v.oy / sc, u1 = (v.ox + VW) / sc, v1 = (v.oy + VH) / sc;
  for (var id in chunks) {
    var c = chunks[id], lst = c.bk[bi]; if (!lst) continue; var seen = inView(c.bb, u0, v0, u1, v1);
    for (var q = 0; q < lst.length; q++) {
      var ti = lst[q], s = c.tS[ti], kp = c.tP[ti]; if (s > t || s + c.dur[kp] <= t) continue;
      var kd = c.pKind[kp], isL = S.line && c.pRid[kp] === S.line.rid; counts[KINDS[kd]]++; if (isL) lineN++;
      if (!seen || (!isL && !S.f[KINDS[kd]])) continue;
      posOf(c, ti, t, P);
      var x = P.mx * sc - v.ox, y = P.my * sc - v.oy, isSel = S.sel && S.sel.c === c && S.sel.ti === ti;
      if (isSel) { selOK = true; S.sel.x = P.mx; S.sel.y = P.my; S.sel.i = P.i; S.sel.u = P.u; }
      if (x < -60 || x > VW + 60 || y < -60 || y > VH + 60) continue;
      if (n < 20000) { drawn.x[n] = x; drawn.y[n] = y; drawn.c[n] = c; drawn.t[n] = ti; drawn.d[n] = P.dx >= 0 ? 1 : -1; drawn.k[n] = kd; drawn.m[n] = isL ? 1 : 0; n++; }
    }
  }
  drawn.n = n; S.lineN = lineN;
  if (S.sel && !selOK) { S.sel = null; S.follow = false; $('card').hidden = true; }
  /* tri de profondeur léger */
  var order = new Array(n); for (var i = 0; i < n; i++) order[i] = i; if (n < 5000) order.sort(function (a, b) { return drawn.y[a] - drawn.y[b]; });
  for (var pass = 0; pass < (S.line ? 2 : 1); pass++) {
    g.globalAlpha = S.line && pass === 0 ? .4 : 1;
    for (i = 0; i < n; i++) {
      var j = order[i]; if (S.line && drawn.m[j] !== pass) continue;
      var c2 = drawn.c[j], kp2 = c2.tP[drawn.t[j]], kd2 = drawn.k[j], kind = KINDS[kd2], r = c2.routes[c2.paths[c2.pPath[kp2]][0]], isLine = S.line && pass === 1,
        W = iconW(kind, isLine ? z + 1 : z), x2 = drawn.x[j], y2 = drawn.y[j];
      if (!W) {
        var rd = (kind === 'bus' ? (z >= 12 ? 3.2 : 2.2) : 3.4) + (isLine ? 1.6 : 0); g.beginPath(); g.arc(x2, y2, rd, 0, 6.2832); g.fillStyle = r[2]; g.fill(); g.lineWidth = isLine ? 1.6 : 1; g.strokeStyle = '#fff'; g.stroke(); continue;
      }
      var sp = sprite(kind, r[2], drawn.d[j], W); g.drawImage(sp.cv, x2 - sp.W / 2, y2 - sp.H / 2 - sp.H * .08, sp.W, sp.H);
      if (r[0] && (isLine ? z >= 12 : (!S.line && z >= badgeMin(kind)))) { var fs = z >= 16 ? 13 : 11, bd = badge(r[0], r[2], r[3], fs); g.drawImage(bd.cv, x2 - bd.W / 2, y2 - sp.H / 2 - bd.H - 1, bd.W, bd.H); }
    }
  }
  g.globalAlpha = 1;
  if (S.sel && selOK) {
    var sx = S.sel.x * sc - v.ox, sy = S.sel.y * sc - v.oy, pr = 16 + 3 * Math.sin(now / 160);
    g.beginPath(); g.arc(sx, sy, pr, 0, 6.2832); g.lineWidth = 3; g.strokeStyle = '#ffc83d'; g.stroke(); g.lineWidth = 1.2; g.strokeStyle = '#0e2a47'; g.stroke();
    if (S.follow) { map.setView(map.unproject([S.sel.x * sc, S.sel.y * sc], z), z, { animate: false }); }
  }
  if (now - lastUi > 300) { lastUi = now; hud(); }
  requestAnimationFrame(frame);
}

/* ---------- interface ---------- */
function hud() {
  $('clock').textContent = fmt(S.t); if (document.activeElement !== $('slider')) $('slider').value = Math.floor(S.t);
  var z = map.getZoom();
  KINDS.forEach(function (k) { $('n-' + k).textContent = (k === 'bus' && !Object.keys(chunks).some(function (i) { return i !== 'fer'; })) ? '–' : counts[k].toLocaleString('fr-FR'); });
  if (S.line) { var pl = $('pickBtn').querySelector('.pl'); if (pl) { var tx = (S.line.l && S.line.l !== S.line.s ? S.line.l : KLAB[S.line.k] + ' ' + S.line.s) + ' · ' + (S.lineN || 0) + ' en circulation'; if (pl.textContent !== tx) pl.textContent = tx; } }
  if (S.sel) cardUpdate();
}
function cardUpdate() {
  var s = S.sel, c = s.c, kp = c.tP[s.ti], p = c.paths[c.pPath[kp]], r = c.routes[p[0]], stops = p[3], arr = c.pArr[kp];
  var i = Math.min(s.i, stops.length - 1), ni = Math.min(i + 1, stops.length - 1), dw = c.pDw[kp];
  var atStop = s.u === 0 && (dw ? true : true) && (S.t - c.tS[s.ti]) <= arr[i] + (dw ? dw[i] : 0);
  var tgt = atStop ? i : ni, name = c.stops[stops[tgt]][0], tt = c.tS[s.ti] + arr[tgt];
  $('cNext').innerHTML = (atStop ? 'À l’arrêt · ' : 'Prochain arrêt · ') + '<b>' + esc(name) + '</b> à ' + fmt(tt);
  $('cProg').style.width = Math.max(0, Math.min(100, (S.t - c.tS[s.ti]) / c.dur[kp] * 100)) + '%';
}
function esc(s) { return String(s).replace(/[&<>"]/g, function (m) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]; }); }
function select(c, ti) {
  S.sel = { c: c, ti: ti, x: 0, y: 0, i: 0, u: 0 }; S.follow = false; $('cFollow').classList.remove('on'); $('cFollow').textContent = 'Suivre';
  var kp = c.tP[ti], p = c.paths[c.pPath[kp]], r = c.routes[p[0]], b = $('cBadge');
  b.textContent = r[0] || '•'; b.style.background = r[2]; b.style.color = r[3];
  $('cKind').textContent = KLAB[r[4]] + (r[1] && r[1] !== r[0] ? ' · ' + r[1] : '');
  var last = c.stops[p[3][p[3].length - 1]][0];
  $('cDest').textContent = '→ ' + (p[2] || last);
  $('cOp').textContent = 'Départ ' + fmt(c.tS[ti]) + ' · arrivée ' + fmt(c.tS[ti] + c.dur[kp]);
  $('cLine').style.display = S.line ? 'none' : ''; $('card').hidden = false; resize(); cardUpdate();
}
map.on('click', function (e) {
  var best = -1, bd = 24 * 24, v = view(), px = e.containerPoint;
  for (var i = 0; i < drawn.n; i++) { var dx = drawn.x[i] - px.x, dy = drawn.y[i] - px.y, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } }
  if (best >= 0) select(drawn.c[best], drawn.t[best]); else { S.sel = null; S.follow = false; $('card').hidden = true; }
});
$('cClose').onclick = function () { S.sel = null; S.follow = false; $('card').hidden = true; };
$('cFollow').onclick = function () { S.follow = !S.follow; this.classList.toggle('on', S.follow); this.textContent = S.follow ? 'Suivi actif' : 'Suivre'; if (S.follow && map.getZoom() < 14) map.setZoom(14, { animate: false }); };
map.on('dragstart', function () { if (S.follow) { S.follow = false; $('cFollow').classList.remove('on'); $('cFollow').textContent = 'Suivre'; } });

$('play').onclick = function () { S.playing = !S.playing; this.textContent = S.playing ? '❚❚' : '▶'; };
document.addEventListener('keydown', function (e) { if (e.code === 'Space' && e.target.tagName !== 'BUTTON') { e.preventDefault(); $('play').click(); } });
$('slider').addEventListener('input', function () { S.t = +this.value; });
Array.prototype.forEach.call(document.querySelectorAll('#speeds button'), function (b) {
  b.onclick = function () { S.speed = +b.dataset.s; Array.prototype.forEach.call(document.querySelectorAll('#speeds button'), function (x) { x.classList.toggle('on', x === b); }); };
});
Array.prototype.forEach.call(document.querySelectorAll('#days button'), function (b) { b.onclick = function () { if (S.day.id !== b.dataset.d) setDay(b.dataset.d); }; });
Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (b) {
  b.onclick = function () { var k = b.dataset.k; S.f[k] = S.f[k] ? 0 : 1; b.classList.toggle('on', !!S.f[k]); staticKey = ''; if (k === 'bus') wantChunks(); };
});
Array.prototype.forEach.call(document.querySelectorAll('#tools button[data-theme]'), function (b) {
  b.onclick = function () {
    S.theme = b.dataset.theme; document.body.className = 'theme-' + S.theme;
    Array.prototype.forEach.call(document.querySelectorAll('#tools button[data-theme]'), function (x) { x.classList.toggle('on', x === b); });
    if (S.theme === 'photo') { map.removeLayer(lPlan); lPhoto.addTo(map); } else { map.removeLayer(lPhoto); lPlan.addTo(map); }
    staticKey = '';
  };
});
$('btnInfo').onclick = function () { $('about').hidden = false; };
$('aboutClose').onclick = function () { $('about').hidden = true; };
$('hudHandle').onclick = function () { $('hud').classList.toggle('min'); resize(); };
function nowParis() {
  var f = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short', hour12: false }).formatToParts(new Date()), o = {};
  f.forEach(function (p) { o[p.type] = p.value; });
  var t = (+o.hour % 24) * 3600 + (+o.minute) * 60 + (+o.second), wd = o.weekday.toLowerCase();
  return { t: t < 4 * 3600 ? t + 86400 : t, day: wd.indexOf('sam') === 0 ? 'samedi' : wd.indexOf('dim') === 0 ? 'dimanche' : 'semaine' };
}
$('live').onclick = function () {
  var n = nowParis(); S.t = n.t; S.speed = 1; S.playing = true; $('play').textContent = '❚❚';
  Array.prototype.forEach.call(document.querySelectorAll('#speeds button'), function (x) { x.classList.toggle('on', x.dataset.s === '1'); });
  if (S.day.id !== n.day) setDay(n.day);
};

/* ---------- choix d'une ligne ---------- */
var KORD = { rer: 0, train: 1, metro: 2, tram: 3, bus: 4 }, pTab = 'all';
function lineCmp(a, b) { return (KORD[a.k] - KORD[b.k]) || a.s.localeCompare(b.s, 'fr', { numeric: true }) || a.l.localeCompare(b.l, 'fr', { numeric: true }); }
function norm(x) { return String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
function pickRender() {
  var q = norm($('pSearch').value.trim()), out = [], n = 0, tot = 0, html = '';
  for (var i = 0; i < LINES.length; i++) {
    var l = LINES[i]; if (pTab !== 'all' && l.k !== pTab) continue;
    if (q && norm(l.s).indexOf(q) !== 0 && norm(l.l).indexOf(q) < 0 && norm(l.s).indexOf(q) < 0) continue;
    tot++; if (n < 200) { out.push(i); n++; }
  }
  out.forEach(function (i) {
    var l = LINES[i];
    html += '<button class="prow" data-i="' + i + '"><span class="badge" style="background:' + l.c + ';color:' + l.t + '">' + esc(l.s || '•') + '</span><span class="pt"><b>' + esc(l.l && l.l !== l.s ? l.l : KLAB[l.k] + ' ' + l.s) + '</b><small>' + KLAB[l.k] + '</small></span></button>';
  });
  if (!LINES.length) html = '<p class="pmsg">Chargement des lignes…</p>'; else if (!tot) html = '<p class="pmsg">Aucune ligne trouvée.</p>';
  else if (tot > n) html += '<p class="pmsg">' + (tot - n) + ' autres lignes : affinez la recherche.</p>';
  $('pList').innerHTML = html;
}
function pickOpen() { $('picker').hidden = false; pickRender(); setTimeout(function () { $('pSearch').focus(); }, 50); }
function pickClose() { $('picker').hidden = true; $('pSearch').blur(); }
function pillUpdate() {
  var l = S.line, b = $('pickBtn');
  b.innerHTML = l ? '<span class="badge" style="background:' + l.c + ';color:' + l.t + '">' + esc(l.s || '•') + '</span><span class="pl">' + esc(l.l && l.l !== l.s ? l.l : KLAB[l.k] + ' ' + l.s) + '</span>' : '<span class="ic">⌕</span><span class="pl">Choisir une ligne</span>';
  $('pickClear').style.display = l ? '' : 'none';
}
function selectLine(l) {
  S.line = l; S.sel = null; S.follow = false; $('card').hidden = true; lsCache = null; staticKey = ''; pillUpdate(); notice('');
  if (manifest) l.ch.forEach(function (id) { var m = manifest.chunks.filter(function (c) { return c.id === id; })[0]; if (m) fetchChunk(m); });
  map.fitBounds([[l.bb[1], l.bb[0]], [l.bb[3], l.bb[2]]], { paddingTopLeft: [24, 110], paddingBottomRight: [24, $('hud').offsetHeight + 30], maxZoom: 15, animate: false });
  ui();
}
function clearLine() { S.line = null; lsCache = null; staticKey = ''; pillUpdate(); wantChunks(); }
$('pickBtn').onclick = pickOpen; $('pickClear').onclick = function (e) { e.stopPropagation(); clearLine(); };
$('pClose').onclick = pickClose; $('pSearch').addEventListener('input', pickRender);
Array.prototype.forEach.call(document.querySelectorAll('#pTabs button'), function (b) {
  b.onclick = function () { pTab = b.dataset.k; Array.prototype.forEach.call(document.querySelectorAll('#pTabs button'), function (x) { x.classList.toggle('on', x === b); }); pickRender(); };
});
$('pList').addEventListener('click', function (e) { var r = e.target.closest('.prow'); if (!r) return; pickClose(); selectLine(LINES[+r.dataset.i]); });
$('cLine').onclick = function () { if (!S.sel) return; var rid = S.sel.c.routes[S.sel.c.paths[S.sel.c.pPath[S.sel.c.tP[S.sel.ti]]][0]][5]; var l = LINES.filter(function (x) { return x.rid === rid; })[0]; if (l) selectLine(l); };

/* ---------- démarrage ---------- */
(function init() {
  var n = nowParis(); S.t = Math.max(T_START, Math.min(T_END - 60, n.t));
  var q = location.search.match(/[?&]jour=(semaine|samedi|dimanche)/); var qt = location.search.match(/[?&]h=(\d+)/);
  if (qt) S.t = +qt[1] * 3600; var qz = location.search.match(/[?&]z=(\d+)/), qc = location.search.match(/[?&]c=([\d.]+),([\d.]+)/);
  if (qc) map.setView([+qc[1], +qc[2]], qz ? +qz[1] : 13, { animate: false });
  setDay(q ? q[1] : n.day);
  requestAnimationFrame(frame);
  window.__tc = { fond: function () { return FOND; }, selectLine: selectLine, lines: function () { return LINES; }, S: S, chunks: function () { return chunks; }, map: map, counts: counts, drawn: drawn, fps: function () { return fps; } };
})();
})();
