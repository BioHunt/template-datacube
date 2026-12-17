/* Datacube explorer - static viewer of the cubes written by `python -m datacube` (cubes/<id>/).
   One gzipped uint16 file per variable and time step, [z, lat, lon], quantised on M.levels steps
   between the variable's min and max (65535 = no data); everything is drawn on canvases.
   No build step: open through any static web server (python -m datacube serve). */
'use strict';

const NODATA = 65535;
const LAND = 0xff4a4744;                    // ABGR: no data
const C = { time: '#ff5cdc', path: '#ff5a4f', point: '#2fd3e0' };
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
// Text that goes into an HTML template must pass through esc(): URL parameters, data files and error messages are not trusted
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const evenly = (n, k) => [...new Set(Array.from({ length: Math.min(n, k) }, (_, i) => Math.round((i * (n - 1)) / Math.max(Math.min(n, k) - 1, 1))))];

let M;                 // meta.json
let BASE;              // cubes/<id>/
let V;                 // variables (meta.variables + lookup tables)
let CM = {};           // colormap name -> Uint32Array(256) of packed ABGR
let NT = 1, NZ = 1, NY = 1, NX = 1, PER = 1;      // sizes: times, levels, lat, lon; cells of one level
const files = new Map();     // file stem -> Uint16Array [z, lat, lon], most recently used last
const pending = new Map();   // file stem -> promise
const failed = new Set();
const BUDGET = 1.2e9;        // bytes of decoded data kept in memory
let held = 0;
let DATAV = 0;               // bumped at every file loaded: the views that wait for several files redraw
const S = {            // UI state
  shown: new Set(), active: null, levels: [0], mapSlot: 0, anomaly: false, vax: 'z',
  time: 0, pi: 0, pj: 0, follow: false,
  layers: { field: true, paths: true, position: true, point: true, domain: true, osm: true },
};

/* ------------------------------------------------------------------ data */
async function fetchBinary(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  let buf = await r.arrayBuffer();
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] === 0x1f && head[1] === 0x8b) {      // still gzipped (server did not decode it)
    buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  return buf;
}

function undoDelta(a, n) {          // cumulative sum along each row of n values (uint16 wraps around)
  for (let o = 0; o < a.length; o += n) for (let k = o + 1; k < o + n; k++) a[k] += a[k - 1];
  return a;
}

function showLoading() {
  const n = pending.size, l = $('#loading');
  if (!n && !failed.size) { l.hidden = true; return; }
  l.hidden = false;
  l.textContent = n ? (n > 1 ? `loading ${n} files…` : 'loading data…') : `${failed.size} file(s) failed to load`;
}

function load(stem) {
  if (files.has(stem) || pending.has(stem) || failed.has(stem)) return;
  const p = fetchBinary(`${BASE}${stem}.bin.gz`).then((buf) => {
    if (buf.byteLength !== PER * NZ * 2) throw new Error(`${stem}: ${buf.byteLength} bytes, expected ${PER * NZ * 2}`);
    const a = undoDelta(new Uint16Array(buf), NX);
    files.set(stem, a); held += a.byteLength; DATAV++;
    for (const [k, x] of files) {                      // least recently used first; the first time step is the anomaly reference
      if (held <= BUDGET) break;
      if (k.endsWith('_t0') || k === stem) continue;
      files.delete(k); held -= x.byteLength;
    }
  }).catch((e) => { console.error(e); failed.add(stem); })
    .finally(() => { pending.delete(stem); showLoading(); render(); });
  pending.set(stem, p);
  showLoading();
}
function get(stem) {
  const a = files.get(stem);
  if (a) { files.delete(stem); files.set(stem, a); return a; }
  load(stem);
  return undefined;
}
const vol = (key, t) => get(`${key}_t${t}`);                 // [z, lat, lon] of one time step
const level = () => S.levels[S.mapSlot];
const at = (z, j, i) => (z * NY + j) * NX + i;

/* The 3D cube and the two cross-sections pile a vertical axis over the map: the levels at the
   selected time step (vax 'z') or the time steps at the selected level (vax 'time').
   at(v, j, i) and ref(v, j, i) give the quantised value and its reference for anomalies. */
function slab(key) {
  if (S.vax === 'z') {
    const Q = vol(key, S.time), R = S.anomaly ? vol(key, 0) : Q;
    const ok = !!(Q && R);
    return { n: NZ, cur: level(), ready: ok, label: zLabel, short: zShort, set: setLevel,
      at: ok ? (v, j, i) => Q[at(v, j, i)] : null, ref: ok ? (v, j, i) => R[at(v, j, i)] : null };
  }
  const L = level(), arr = [];
  for (let t = 0; t < NT; t++) arr.push(vol(key, t));
  const R = arr[0];
  return { n: NT, cur: S.time, ready: arr.every(Boolean), label: tLabel, short: tShort, set: setTime,
    at: (v, j, i) => (arr[v] ? arr[v][at(L, j, i)] : NODATA), ref: (v, j, i) => (R ? R[at(L, j, i)] : NODATA) };
}

/* ------------------------------------------------------------------ colours */
function prepareColours() {
  for (const [name, hex] of Object.entries(M.colormaps)) {
    const u = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      const r = parseInt(hex.substr(i * 6, 2), 16), g = parseInt(hex.substr(i * 6 + 2, 2), 16), b = parseInt(hex.substr(i * 6 + 4, 2), 16);
      u[i] = (255 << 24) | (b << 16) | (g << 8) | r;
    }
    CM[name] = u;
  }
  V = M.variables;
  for (const v of Object.values(V)) {
    if (!CM[v.cmap]) v.cmap = 'balance';
    const n = M.levels + 1;
    v.dec = new Float32Array(n);            // quantised -> physical value
    v.lut = new Uint32Array(n);             // quantised -> colour
    const lo = v.log ? Math.log10(v.clim[0]) : v.clim[0], hi = v.log ? Math.log10(v.clim[1]) : v.clim[1];
    for (let q = 0; q < n; q++) {
      const x = v.min + (q / M.levels) * (v.max - v.min);
      v.dec[q] = v.log ? 10 ** x : x;
      v.lut[q] = CM[v.cmap][clamp(Math.round(((x - lo) / (hi - lo || 1)) * 255), 0, 255)];
    }
    v.digits = clamp(Math.ceil(-Math.log10(Math.abs(v.clim[1] - v.clim[0]) / 1000 || 1e-3)), 0, 4);
  }
}
const css = (packed) => `rgb(${packed & 255},${(packed >> 8) & 255},${(packed >> 16) & 255})`;
const gradient = (name) => `linear-gradient(90deg,${[0, 64, 128, 192, 255].map((i) => css(CM[name][i])).join(',')})`;
const fmt = (key, x) => (Number.isFinite(x) ? x.toFixed(V[key].digits) : '–');
const fmtD = (key, x) => (Number.isFinite(x) ? (x > 0 ? '+' : '') + x.toFixed(V[key].digits) : '–');
const unitsOf = (key) => (V[key].units ? ` ${V[key].units}` : '');

const scratch = document.createElement('canvas');
/* Colour an nx*ny image; q(i,j) gives the quantised value, ref(i,j) the reference for anomalies. */
function paint(nx, ny, key, q, ref, land = LAND) {
  const v = V[key], img = new ImageData(nx, ny), u = new Uint32Array(img.data.buffer);
  let k = 0;
  if (!S.anomaly) {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const x = q(i, j); u[k++] = x > M.levels ? land : v.lut[x]; }
  } else {
    const cm = CM.balance, s = 127.5 / v.aclim;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = q(i, j), r = ref(i, j);
      u[k++] = x > M.levels || r > M.levels ? land : cm[clamp(Math.round((v.dec[x] - v.dec[r]) * s + 127.5), 0, 255)];
    }
  }
  paint.last = img;
  scratch.width = nx; scratch.height = ny;
  scratch.getContext('2d').putImageData(img, 0, 0);
  return scratch;
}
/* value (or change) shown for a pair of quantised numbers, as text */
function readout(key, x, r) {
  if (x === undefined || x > M.levels) return 'no data';
  if (!S.anomaly) return `${fmt(key, V[key].dec[x])}${unitsOf(key)}`;
  return r === undefined || r > M.levels ? 'no data' : `${fmtD(key, V[key].dec[x] - V[key].dec[r])}${unitsOf(key)}`;
}
const titleOf = (key) => `${S.anomaly ? 'Δ ' : ''}${V[key].label}${V[key].units ? ` (${V[key].units})` : ''}${S.anomaly ? ` since ${tShort(0)}` : ''}`;

function fit(c) {
  const r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  const w = Math.round(r.width * d), h = Math.round(r.height * d);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  g.setTransform(d, 0, 0, d, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  g.imageSmoothingEnabled = false;
  return [g, r.width, r.height];
}

function colourbarH(c, key) {
  const [g, w] = fit(c);
  if (!w) return;
  const v = V[key], cm = S.anomaly ? CM.balance : CM[v.cmap];
  for (let x = 8; x < w - 8; x++) { g.fillStyle = css(cm[Math.round(((x - 8) / (w - 17)) * 255)]); g.fillRect(x, 0, 1, 12); }
  const [lo, hi] = S.anomaly ? [-v.aclim, v.aclim] : v.clim;
  const at = (t) => (S.anomaly || !v.log ? lo + t * (hi - lo) : 10 ** (Math.log10(lo) + t * (Math.log10(hi) - Math.log10(lo))));
  g.fillStyle = '#c8c8cc'; g.font = '11px system-ui'; g.textBaseline = 'top';
  [0, 0.5, 1].forEach((t) => {
    g.textAlign = t === 0 ? 'left' : t === 1 ? 'right' : 'center';
    g.fillText((S.anomaly ? fmtD : fmt)(key, at(t)), 8 + t * (w - 16), 16);
  });
}

/* ------------------------------------------------------------------ axes, labels, geometry */
const T = {};
const lonOf = (i) => M.grid.lon0 + i * M.grid.dlon;
const latOf = (j) => M.grid.lat0 + j * M.grid.dlat;
const fmtLon = (x, d = 2) => `${Math.abs(x).toFixed(d)}°${x < 0 ? 'W' : 'E'}`;
const fmtLat = (y, d = 2) => `${Math.abs(y).toFixed(d)}°${y < 0 ? 'S' : 'N'}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/;
const tLabel = (t) => (M.time.missing ? '' : String(M.time.values[t]).replace('T', ' '));
function tShort(t) {
  const s = String(M.time.values[t]), m = ISO.exec(s);
  if (!m) return s;
  if (T.subDaily) return `${m[3]} ${MONTHS[+m[2] - 1]} ${m[4]}h`;
  return T.oneYear ? `${m[3]} ${MONTHS[+m[2] - 1]}` : T.monthly ? `${MONTHS[+m[2] - 1]} ${m[1]}` : `${m[3]} ${MONTHS[+m[2] - 1]} ${m[1].slice(2)}`;
}
const zUnits = () => (M.z && M.z.units ? ` ${M.z.units}` : '');
const zLabel = (k) => (M.z ? `${M.z.values[k]}${zUnits()}` : 'single level');
const zShort = (k) => (M.z ? `${M.z.values[k]}` : '');
const vaxWord = () => (S.vax === 'z' ? 'level' : 'time step');

function prepareGeo() {
  const g = M.grid;
  T.W = g.lon0 - g.dlon / 2; T.E = g.lon0 + (NX - 0.5) * g.dlon;
  T.Sth = g.lat0 - g.dlat / 2; T.N = g.lat0 + (NY - 0.5) * g.dlat;
  const tv = M.time.values.map(String), m = tv.map((s) => ISO.exec(s));
  T.dates = !M.time.missing && m.every(Boolean);
  T.subDaily = T.dates && tv.some((s) => s.length > 10);
  T.oneYear = T.dates && m.every((x) => x[1] === m[0][1]);
  T.monthly = T.dates && m.every((x) => x[3] === '01') && NT > 2;
  // instant of each time step (midday for daily or longer steps), to place the position along a path
  T.ms = tv.map((s) => (T.dates ? Date.parse(s.length > 10 ? `${s}:00Z` : `${s}T12:00:00Z`) : NaN));
  const steps = T.ms.slice(1).map((x, i) => x - T.ms[i]).filter(Number.isFinite);
  T.halfStep = steps.length ? Math.max(...steps) / 2 : 432e5;
  for (const p of M.paths) p.ms = p.t ? p.t.map((s) => Date.parse(s)) : null;
}
const nearestCell = (lon, lat) => [clamp(Math.round((lon - M.grid.lon0) / M.grid.dlon), 0, NX - 1), clamp(Math.round((lat - M.grid.lat0) / M.grid.dlat), 0, NY - 1)];
const timedPaths = () => M.paths.filter((p) => p.ms && T.dates);
/* position along a timed path at the selected time step, or null outside the path's time span */
function pathPosition(p) {
  if (!p.ms || !T.dates) return null;
  const t = T.ms[S.time], n = p.ms.length;
  if (!(t >= p.ms[0] - T.halfStep && t <= p.ms[n - 1] + T.halfStep)) return null;
  let k = 0;
  while (k < n - 1 && p.ms[k + 1] <= t) k++;
  if (k < n - 1 && p.ms[k] < t) {
    const f = (t - p.ms[k]) / (p.ms[k + 1] - p.ms[k]);
    return [p.lat[k] + f * (p.lat[k + 1] - p.lat[k]), p.lon[k] + f * (p.lon[k + 1] - p.lon[k])];
  }
  return [p.lat[k], p.lon[k]];
}
function niceStep(span, target = 4) {
  for (const s of [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 30, 45, 60, 90]) if (span / s <= target + 1) return s;
  return 90;
}
/* ticks of a section axis made of grid cells: label every nice step of lon / lat */
function degTicks(n, of, label) {
  const a = of(0), b = of(n - 1), step = niceStep(Math.abs(b - a)), out = [];
  for (let x = Math.ceil(Math.min(a, b) / step) * step; x <= Math.max(a, b) + 1e-9; x += step) {
    out.push({ x: ((x - a) / (b - a || 1)) * (n - 1) + 0.5, label: label(x, step < 1 ? (step < 0.1 ? 2 : 1) : 0) });
  }
  return out;
}
const timeTicks = () => evenly(NT, 6).map((i) => ({ x: i + 0.5, label: tShort(i) }));

/* ------------------------------------------------------------------ Leaflet map */
let map, L_ = {}, fieldKey = '';
function buildMap() {
  map = L.map('map', { zoomSnap: 0.25, attributionControl: true, worldCopyJump: false });
  L_.osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 12, attribution: '© OpenStreetMap contributors' });
  T.mN = Math.min(T.N, 85); T.mS = Math.max(T.Sth, -85);                 // Web-Mercator stops at ±85°
  const bounds = [[T.mS, T.W], [T.mN, T.E]];
  L_.bounds = L.latLngBounds(bounds);
  L_.field = L.imageOverlay('data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', bounds, { className: 'field-img', opacity: 0.85 });
  L_.domain = L.rectangle(bounds, { color: '#fff', weight: 1, dashArray: '5 5', fill: false, interactive: false });
  L_.paths = L.layerGroup(M.paths.map((p) => L.polyline(p.lat.map((la, i) => [la, p.lon[i]]), { color: C.path, weight: 2.5, interactive: false })));
  L_.marks = M.paths.map(() => L.marker([0, 0], { interactive: false, icon: L.divIcon({ className: 'pos-icon', html: '+', iconSize: [30, 30] }) }));
  L_.position = L.layerGroup();
  L_.lineWE = L.polyline([[0, T.W], [0, T.E]], { color: C.point, weight: 1.2, dashArray: '4 5', opacity: 0.8, interactive: false });
  L_.lineSN = L.polyline([[T.mS, 0], [T.mN, 0]], { color: C.point, weight: 1.2, dashArray: '4 5', opacity: 0.8, interactive: false });
  L_.dot = L.circleMarker([0, 0], { radius: 6, color: '#000', weight: 1.5, fillColor: C.point, fillOpacity: 1, interactive: false });
  L_.point = L.layerGroup([L_.lineWE, L_.lineSN, L_.dot]);
  L.control.scale({ imperial: false }).addTo(map);
  map.fitBounds(L_.bounds.pad(0.05));

  map.on('click', (e) => setPoint(...nearestCell(e.latlng.lng, e.latlng.lat)));
  map.on('mousemove', (e) => {
    const { lat, lng } = e.latlng;
    $('#st-pos').textContent = `${fmtLon(lng, 3)}, ${fmtLat(lat, 3)}`;
    const i = Math.round((lng - M.grid.lon0) / M.grid.dlon), j = Math.round((lat - M.grid.lat0) / M.grid.dlat);
    const Q = files.get(`${S.active}_t${S.time}`), R = files.get(`${S.active}_t0`);
    let txt = '';
    if (Q && i >= 0 && j >= 0 && i < NX && j < NY) txt = readout(S.active, Q[at(level(), j, i)], R && R[at(level(), j, i)]);
    $('#st-val').textContent = txt;
  });
  $('#tb-fit').onclick = () => map.fitBounds(L_.bounds.pad(0.05));
  $('#tb-follow').hidden = !timedPaths().length;
  $('#tb-follow').onclick = (e) => { S.follow = !S.follow; e.currentTarget.classList.toggle('on', S.follow); render(); };
  $('#opacity').oninput = (e) => L_.field.setOpacity(e.target.value / 100);
}

function fieldImage() {
  // The grid is regular in latitude, the map is Web-Mercator: resample the rows.
  const Q = vol(S.active, S.time), R = S.anomaly ? vol(S.active, 0) : Q;
  if (!Q || !R) return null;
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const H = Math.min(NY * 2, 4096), yN = merc(T.mN), yS = merc(T.mS), rows = new Int32Array(H);
  for (let j = 0; j < H; j++) {
    const lat = ((2 * Math.atan(Math.exp(yN - ((j + 0.5) / H) * (yN - yS))) - Math.PI / 2) * 180) / Math.PI;
    const r = Math.floor((lat - T.Sth) / M.grid.dlat);
    rows[j] = r >= 0 && r < NY ? r * NX : -1;
  }
  const o = level() * PER;
  return paint(NX, H, S.active, (i, j) => (rows[j] < 0 ? NODATA : Q[o + rows[j] + i]), (i, j) => (rows[j] < 0 ? NODATA : R[o + rows[j] + i])).toDataURL();
}

function drawMap() {
  const key = [S.active, level(), S.time, S.anomaly].join('|');
  if (key !== fieldKey) {
    const url = fieldImage();
    if (url) { L_.field.setUrl(url); fieldKey = key; }
  }
  for (const [name, on] of Object.entries(S.layers)) {
    if (!L_[name]) continue;
    if (on && !map.hasLayer(L_[name])) L_[name].addTo(map);
    if (!on && map.hasLayer(L_[name])) map.removeLayer(L_[name]);
  }
  if (S.layers.osm) L_.osm.bringToBack();
  let follow = null;
  M.paths.forEach((p, k) => {
    const pos = pathPosition(p), mk = L_.marks[k];
    if (pos) { mk.setLatLng(pos); if (!L_.position.hasLayer(mk)) L_.position.addLayer(mk); follow = follow || pos; } else L_.position.removeLayer(mk);
  });
  const la = latOf(S.pj), lo = lonOf(S.pi);
  L_.dot.setLatLng([la, lo]);
  L_.lineWE.setLatLngs([[la, T.W], [la, T.E]]);
  L_.lineSN.setLatLngs([[T.mS, lo], [T.mN, lo]]);
  if (S.follow && follow) map.panTo(follow, { animate: false });
  const where = [NZ > 1 ? zLabel(level()) : '', tLabel(S.time)].filter(Boolean).join(' · ');
  $('#legend-title').textContent = `${titleOf(S.active)}${where ? ` · ${where}` : ''}`;
  colourbarH($('#legend-bar'), S.active);
}

/* ------------------------------------------------------------------ level plots */
function buildLevels() {
  const host = $('#levels'), keys = [...S.shown];
  host.replaceChildren();
  host.style.gridTemplateColumns = `64px repeat(${Math.max(keys.length, 1)}, minmax(170px, 1fr))`;
  if (!keys.length) { host.append(el('div'), el('div', { className: 'empty', textContent: 'Tick at least one variable in the Layers panel.' })); return; }
  host.append(el('div'));
  for (const key of keys) host.append(el('div', { className: 'head' }, el('b', { textContent: titleOf(key) }), Object.assign(el('canvas', { className: 'cb' }), { _key: key })));
  const aspect = (NX * M.grid.dlon * Math.cos(((T.N + T.Sth) / 2) * Math.PI / 180)) / (NY * M.grid.dlat);
  S.levels.forEach((d, slot) => {
    host.append(el('div', { className: 'rowlab' }, el('span', { textContent: NZ > 1 ? `level ${slot + 1}` : '' }), ...(NZ > 1 ? [levelSelect(slot)] : [])));
    for (const key of keys) {
      const c = el('canvas', { className: 'level' });
      c.style.aspectRatio = aspect;
      c._key = key; c._slot = slot;
      c.onclick = (e) => { const [lon, lat] = levelLonLat(c, e); setPoint(...nearestCell(lon, lat)); };
      c.onmousemove = (e) => {
        const [lon, lat] = levelLonLat(c, e), [i, j] = nearestCell(lon, lat);
        const Q = files.get(`${key}_t${S.time}`), R = files.get(`${key}_t0`), k = at(S.levels[slot], j, i);
        tip(e, `${fmtLon(lon)} ${fmtLat(lat)} · ${Q ? readout(key, Q[k], R && R[k]) : ''}`);
      };
      c.onmouseleave = () => tip();
      host.append(c);
    }
  });
}
function levelLonLat(c, e) {
  const r = c.getBoundingClientRect();
  return [T.W + ((e.clientX - r.left) / r.width) * (T.E - T.W), T.N - ((e.clientY - r.top) / r.height) * (T.N - T.Sth)];
}
function levelSelect(slot) {
  const s = el('select', {}, ...M.z.values.map((d, k) => el('option', { value: k, textContent: zLabel(k), selected: k === S.levels[slot] })));
  s.onchange = () => { S.levels[slot] = +s.value; buildSide(); buildLevels(); render(); };
  return s;
}

function drawLevels() {
  if (!$('#levels-pane').classList.contains('on')) return;
  document.querySelectorAll('#levels canvas.cb').forEach((c) => colourbarH(c, c._key));
  document.querySelectorAll('canvas.level').forEach((c) => {
    const [g, w, h] = fit(c), Q = vol(c._key, S.time), R = S.anomaly ? vol(c._key, 0) : Q;
    if (!w) return;
    if (!Q || !R) { g.fillStyle = '#9c9ca3'; g.fillText('loading…', 8, 16); return; }
    const o = S.levels[c._slot] * PER, row = (j) => (NY - 1 - j) * NX;
    g.drawImage(paint(NX, NY, c._key, (i, j) => Q[o + row(j) + i], (i, j) => R[o + row(j) + i]), 0, 0, w, h);
    const X = (lon) => ((lon - T.W) / (T.E - T.W)) * w, Y = (lat) => ((T.N - lat) / (T.N - T.Sth)) * h;
    g.font = '10px system-ui'; g.fillStyle = '#fffc'; g.textBaseline = 'bottom'; g.textAlign = 'center';
    const sx = niceStep(T.E - T.W), sy = niceStep(T.N - T.Sth), dx = sx < 1 ? 1 : 0, dy = sy < 1 ? 1 : 0;
    for (let lon = Math.ceil(T.W / sx) * sx; lon < T.E; lon += sx) if (X(lon) > 44 && X(lon) < w - 20) g.fillText(fmtLon(lon, dx), X(lon), h - 2);
    g.textAlign = 'left'; g.textBaseline = 'middle';
    for (let lat = Math.ceil(T.Sth / sy) * sy; lat < T.N; lat += sy) if (Y(lat) > 24 && Y(lat) < h - 16) g.fillText(fmtLat(lat, dy), 3, Y(lat));
    g.textBaseline = 'top'; g.fillStyle = '#fff'; g.font = '600 11px system-ui';
    g.fillText([NZ > 1 ? zLabel(S.levels[c._slot]) : '', tLabel(S.time)].filter(Boolean).join(' · '), 5, 4);
    if (S.layers.paths) for (const p of M.paths) {
      g.beginPath();
      p.lon.forEach((lon, i) => (i ? g.lineTo(X(lon), Y(p.lat[i])) : g.moveTo(X(lon), Y(p.lat[i]))));
      g.strokeStyle = C.path; g.lineWidth = 2; g.stroke();
    }
    if (S.layers.position) for (const p of M.paths) {
      const pos = pathPosition(p);
      if (!pos) continue;
      const x = X(pos[1]), y = Y(pos[0]);
      for (const [col, lw] of [['#fff', 5], [C.path, 2]]) {
        g.beginPath(); g.moveTo(x - 9, y); g.lineTo(x + 9, y); g.moveTo(x, y - 9); g.lineTo(x, y + 9);
        g.strokeStyle = col; g.lineWidth = lw; g.stroke();
      }
    }
    if (S.layers.point) {
      g.beginPath(); g.arc(X(lonOf(S.pi)), Y(latOf(S.pj)), 5, 0, 7);
      g.fillStyle = C.point; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1.5; g.stroke();
    }
  });
}

/* ------------------------------------------------------------------ sections */
const SECTIONS = ['sec-we', 'sec-sn', 'sec-tz', 'sec-ts'];
function buildSections() {
  for (const id of SECTIONS) {
    const host = $(`#${id}`);
    host.replaceChildren();
    if (!S.shown.size) host.append(el('div', { className: 'empty', textContent: 'Tick at least one variable.' }));
    for (const key of S.shown) {
      const c = el('canvas', { className: id === 'sec-ts' ? 'sec ts' : 'sec' });
      c._key = key;
      c.onmousemove = (e) => { const h = hit(c, e); tip(e, h && c._o.ok && c._o.tip(h.i, h.j)); };
      c.onmouseleave = () => tip();
      c.onclick = (e) => { const h = hit(c, e); if (h && c._o.click) c._o.click(h.i, h.j); };
      host.append(c);
    }
  }
  $('#sec-tz-box').hidden = NZ < 2 || NT < 2;
  $('#sec-ts-box').hidden = NT < 2;
}
function hit(c, e) {
  const o = c._o, G = c._g;
  if (!o) return null;
  const r = c.getBoundingClientRect(), x = e.clientX - r.left - G.L, y = e.clientY - r.top - G.T;
  if (x < 0 || y < 0 || x >= G.W || y >= G.H) return null;
  return { i: Math.floor((x / G.W) * o.nx), j: Math.floor((y / G.H) * (o.ny || 1)) };
}

function colourbarV(g, G, key) {
  const v = V[key], cm = S.anomaly ? CM.balance : CM[v.cmap], bx = G.L + G.W + 8;
  for (let y = 0; y < G.H; y++) { g.fillStyle = css(cm[Math.round((1 - y / (G.H - 1)) * 255)]); g.fillRect(bx, G.T + y, 9, 1); }
  const [lo, hi] = S.anomaly ? [-v.aclim, v.aclim] : v.clim, f = S.anomaly ? fmtD : fmt;
  const mid = S.anomaly || !v.log ? (lo + hi) / 2 : Math.sqrt(lo * hi);
  g.fillStyle = '#d0d0d6'; g.font = '10px system-ui';
  g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(f(key, hi), bx + 12, G.T);
  g.textBaseline = 'middle'; g.fillText(f(key, mid), bx + 12, G.T + G.H / 2);
  g.textBaseline = 'bottom'; g.fillText(f(key, lo), bx + 12, G.T + G.H);
}

/* Draw one section. o = {key, title, nx, ny, q(i,j), ref(i,j), xticks:[{x,label}], ylab(row), vlines:[{x,color,dash,width}],
   hlines:[{y,color,dash,width}], col:{x0,x1}, tip(i,j), click(i,j)}; x and y in cell units, row 0 on top. */
function drawSection(c, o) {
  const [g, w, h] = fit(c);
  if (!w) return;
  const H = h - 18 - 20, rows = evenly(o.ny, Math.max(2, Math.floor(H / 26)));
  g.font = '10px system-ui';                        // the left margin fits the longest row label (dates)
  const L = Math.max(52, Math.ceil(Math.max(...rows.map((r) => g.measureText(o.ylab(r)).width))) + 8);
  const G = { L, T: 18, W: w - L - 58, H };
  c._o = o; c._g = G; o.ok = !!o.q;
  g.font = '11px system-ui'; g.fillStyle = '#e8e8ea'; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillText(o.title, G.L, 12);
  if (!o.q) { g.fillStyle = '#9c9ca3'; g.fillText('loading…', G.L + 6, G.T + 16); return; }
  g.drawImage(paint(o.nx, o.ny, o.key, o.q, o.ref), G.L, G.T, G.W, G.H);
  const X = (x) => G.L + (x / o.nx) * G.W, Y = (y) => G.T + (y / o.ny) * G.H;

  g.save(); g.beginPath(); g.rect(G.L, G.T, G.W, G.H); g.clip();
  for (const l of o.hlines || []) {
    g.beginPath(); g.moveTo(G.L, Y(l.y)); g.lineTo(G.L + G.W, Y(l.y));
    g.strokeStyle = l.color; g.lineWidth = l.width || 1.5; g.setLineDash(l.dash || []); g.stroke();
  }
  for (const l of o.vlines || []) {
    g.beginPath(); g.moveTo(X(l.x), G.T); g.lineTo(X(l.x), G.T + G.H);
    g.strokeStyle = l.color; g.lineWidth = l.width || 2; g.setLineDash(l.dash || []); g.stroke();
  }
  if (o.col) { g.setLineDash([]); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.strokeRect(X(o.col.x0), G.T + 1, X(o.col.x1) - X(o.col.x0), G.H - 2); }
  g.restore();

  g.setLineDash([]); g.strokeStyle = '#5a5a60'; g.lineWidth = 1; g.strokeRect(G.L + 0.5, G.T + 0.5, G.W - 1, G.H - 1);
  g.fillStyle = '#b4b4ba'; g.font = '10px system-ui';
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const r of rows) g.fillText(o.ylab(r), G.L - 4, Y(r + 0.5));
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (const t of o.xticks) { g.fillRect(X(t.x), G.T + G.H, 1, 3); g.fillText(t.label, X(t.x), G.T + G.H + 5); }
  colourbarV(g, G, o.key);
}

/* Line chart of one value per time step: o = {key, title, values (NaN = no data), xticks, cur, tip, click} */
function drawSeries(c, o) {
  const [g, w, h] = fit(c);
  if (!w) return;
  const G = { L: 52, T: 18, W: w - 52 - 58, H: h - 18 - 20 }, n = o.values.length;
  o.nx = n; o.ny = 1; o.ok = true; c._o = o; c._g = G;
  g.font = '11px system-ui'; g.fillStyle = '#e8e8ea'; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillText(o.title, G.L, 12);
  const fin = [...o.values].filter(Number.isFinite);
  g.strokeStyle = '#5a5a60'; g.lineWidth = 1; g.strokeRect(G.L + 0.5, G.T + 0.5, G.W - 1, G.H - 1);
  if (!fin.length) { g.fillStyle = '#9c9ca3'; g.fillText(o.loading ? 'loading…' : 'no data at this point', G.L + 6, G.T + 16); return; }
  let lo = Math.min(...fin), hi = Math.max(...fin);
  if (hi - lo < 1e-12) {                            // a flat series: centre it in a tenth of the colour range
    const v = V[o.key], half = 0.05 * (S.anomaly ? 2 * v.aclim : Math.abs(v.clim[1] - v.clim[0])) || 0.5 * (Math.abs(lo) || 1);
    lo -= half; hi += half;
  }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const X = (i) => G.L + ((i + 0.5) / n) * G.W, Y = (v) => G.T + ((hi - v) / (hi - lo)) * G.H;
  g.save(); g.beginPath(); g.rect(G.L, G.T, G.W, G.H); g.clip();
  g.strokeStyle = '#3b3b3f'; g.lineWidth = 1;
  for (const f of [0.25, 0.5, 0.75]) { g.beginPath(); g.moveTo(G.L, G.T + f * G.H); g.lineTo(G.L + G.W, G.T + f * G.H); g.stroke(); }
  if (S.anomaly && lo < 0 && hi > 0) { g.strokeStyle = '#77777c'; g.beginPath(); g.moveTo(G.L, Y(0)); g.lineTo(G.L + G.W, Y(0)); g.stroke(); }
  g.beginPath(); g.moveTo(X(o.cur), G.T); g.lineTo(X(o.cur), G.T + G.H); g.strokeStyle = C.time; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.stroke(); g.setLineDash([]);
  g.beginPath(); let pen = false;
  o.values.forEach((v, i) => { if (!Number.isFinite(v)) { pen = false; return; } pen ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); pen = true; });
  g.strokeStyle = C.point; g.lineWidth = 1.8; g.stroke();
  if (n <= 80) o.values.forEach((v, i) => { if (Number.isFinite(v)) { g.beginPath(); g.arc(X(i), Y(v), i === o.cur ? 4 : 2.2, 0, 7); g.fillStyle = i === o.cur ? '#fff' : C.point; g.fill(); } });
  g.restore();
  const f = S.anomaly ? fmtD : fmt;
  g.fillStyle = '#b4b4ba'; g.font = '10px system-ui'; g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const t of [0, 0.5, 1]) { const v = hi - t * (hi - lo); g.fillText(f(o.key, v), G.L - 4, G.T + t * G.H); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (const t of o.xticks) { g.fillRect(G.L + (t.x / n) * G.W, G.T + G.H, 1, 3); g.fillText(t.label, G.L + (t.x / n) * G.W, G.T + G.H + 5); }
  const cur = o.values[o.cur];
  g.textAlign = 'left'; g.fillStyle = '#e8e8ea'; g.font = '600 11px system-ui';
  g.fillText(Number.isFinite(cur) ? `${f(o.key, cur)}${unitsOf(o.key)}` : '–', G.L + G.W + 8, G.T);
}

function drawSections() {
  if (!$('#right').offsetParent) return;           // panel hidden
  const pi = S.pi, pj = S.pj, k0 = pj * NX + pi, L = level();
  const other = S.vax === 'z' ? tLabel(S.time) : (NZ > 1 ? zLabel(L) : '');
  const lonTicks = degTicks(NX, lonOf, fmtLon), latTicks = degTicks(NY, latOf, fmtLat);
  const pointTxt = `${fmtLat(latOf(pj))} ${fmtLon(lonOf(pi))}`;
  const open = (id) => $(`#${id}`).closest('details').open && !$(`#${id}`).closest('details').hidden;

  if (open('sec-we')) document.querySelectorAll('#sec-we canvas').forEach((c) => {
    const key = c._key, s = slab(key);
    drawSection(c, {
      key, nx: NX, ny: s.n, title: `${titleOf(key)} · ${fmtLat(latOf(pj))}${other ? ` · ${other}` : ''}`,
      q: s.at && ((i, j) => s.at(j, pj, i)), ref: s.ref && ((i, j) => s.ref(j, pj, i)),
      xticks: lonTicks, ylab: s.short,
      vlines: [{ x: pi + 0.5, color: C.point }], hlines: s.n > 1 ? [{ y: s.cur + 0.5, color: C.time, dash: [5, 4], width: 1.3 }] : [],
      tip: (i, j) => `${fmtLon(lonOf(i))} · ${s.label(j)} · ${readout(key, s.at(j, pj, i), s.ref(j, pj, i))}`,
      click: (i, j) => { S.pi = i; s.set(j); },
    });
  });
  if (open('sec-sn')) document.querySelectorAll('#sec-sn canvas').forEach((c) => {
    const key = c._key, s = slab(key);
    drawSection(c, {
      key, nx: NY, ny: s.n, title: `${titleOf(key)} · ${fmtLon(lonOf(pi))}${other ? ` · ${other}` : ''}`,
      q: s.at && ((i, j) => s.at(j, i, pi)), ref: s.ref && ((i, j) => s.ref(j, i, pi)),
      xticks: latTicks, ylab: s.short,
      vlines: [{ x: pj + 0.5, color: C.point }], hlines: s.n > 1 ? [{ y: s.cur + 0.5, color: C.time, dash: [5, 4], width: 1.3 }] : [],
      tip: (i, j) => `${fmtLat(latOf(i))} · ${s.label(j)} · ${readout(key, s.at(j, i, pi), s.ref(j, i, pi))}`,
      click: (i, j) => { S.pj = i; s.set(j); },
    });
  });
  if (NT < 2) return;
  const series = (key) => { const a = []; for (let t = 0; t < NT; t++) a.push(vol(key, t)); return a; };
  if (NZ > 1 && open('sec-tz')) document.querySelectorAll('#sec-tz canvas').forEach((c) => {
    const key = c._key, A = series(key), R = A[0];
    drawSection(c, {
      key, nx: NT, ny: NZ, title: `${titleOf(key)} · ${pointTxt}`,
      q: (i, j) => (A[i] ? A[i][j * PER + k0] : NODATA), ref: (i, j) => (R ? R[j * PER + k0] : NODATA),
      xticks: timeTicks(), ylab: zShort, col: { x0: S.time, x1: S.time + 1 },
      hlines: [{ y: L + 0.5, color: C.time, dash: [5, 4], width: 1.3 }],
      tip: (i, j) => `${tLabel(i)} · ${zLabel(j)} · ${A[i] ? readout(key, A[i][j * PER + k0], R && R[j * PER + k0]) : 'loading'}`,
      click: (i, j) => { S.time = clamp(i, 0, NT - 1); setLevel(j); },
    });
  });
  if (open('sec-ts')) document.querySelectorAll('#sec-ts canvas').forEach((c) => {
    const key = c._key, A = series(key), dec = V[key].dec, o = L * PER + k0;
    const val = (a) => (a && a[o] <= M.levels ? dec[a[o]] : NaN);
    const r = S.anomaly ? val(A[0]) : 0, values = A.map((a) => val(a) - r);
    drawSeries(c, {
      key, values, cur: S.time, loading: !A.every(Boolean), xticks: timeTicks(),
      title: `${titleOf(key)} · ${pointTxt}${NZ > 1 ? ` · ${zLabel(L)}` : ''}`,
      tip: (i) => `${tLabel(i)} · ${Number.isFinite(values[i]) ? `${(S.anomaly ? fmtD : fmt)(key, values[i])}${unitsOf(key)}` : A[i] ? 'no data' : 'loading'}`,
      click: (i) => setTime(i),
    });
  });
}

/* ------------------------------------------------------------------ side panel */
function buildSide() {
  const info = $('#ds-info');
  info.replaceChildren(
    el('div', { className: 'ds-title', textContent: M.title }),
    ...(M.description ? [el('div', { textContent: M.description })] : []),
    el('div', { textContent: `${NT} time step${NT > 1 ? 's' : ''} · ${NZ} level${NZ > 1 ? 's' : ''} · ${NY} × ${NX} cells` }),
    el('div', { textContent: `${fmtLon(Math.max(T.W, -180), 1)} – ${fmtLon(Math.min(T.E, 180), 1)}, ${fmtLat(Math.max(T.Sth, -90), 1)} – ${fmtLat(Math.min(T.N, 90), 1)}` }),
    ...(NT > 1 ? [el('div', { textContent: `${tLabel(0)} → ${tLabel(NT - 1)}` })] : []),
    ...(M.source ? [el('div', { className: 'src', textContent: `source: ${M.source}` })] : []),
    ...(M.notes && M.notes.length ? [el('details', { className: 'notes' }, el('summary', { textContent: `${M.notes.length} processing note${M.notes.length > 1 ? 's' : ''}` }),
      el('ul', {}, ...M.notes.map((n) => el('li', { textContent: n }))))] : []),
  );
  const vl = $('#var-list'); vl.replaceChildren();
  for (const [key, v] of Object.entries(V)) {
    const cb = el('input', { type: 'checkbox', checked: S.shown.has(key), title: 'Show in the level plots and the sections' });
    cb.onchange = () => { cb.checked ? S.shown.add(key) : S.shown.delete(key); S.shown = new Set(Object.keys(V).filter((k) => S.shown.has(k))); buildLevels(); buildSections(); render(); };
    const sw = el('span', { className: 'swatch' }); sw.style.background = gradient(v.cmap);
    const name = el('span', { className: 'name', textContent: v.label, title: `${v.long_name || v.name}${v.units ? ` (${v.units})` : ''} · click: show on the map` });
    name.onclick = () => { S.active = key; buildSide(); render(); };
    vl.append(el('li', { className: key === S.active ? 'active' : '' }, cb, sw, name));
  }
  $('#levels-box').hidden = NZ < 2;
  if (NZ > 1) {
    $('#levels-title').textContent = `${M.z.label} levels`;
    const dl = $('#level-list'); dl.replaceChildren();
    S.levels.forEach((d, slot) => {
      const rb = el('input', { type: 'radio', name: 'maplevel', checked: slot === S.mapSlot, title: 'Show this level on the map' });
      rb.onchange = () => { S.mapSlot = slot; buildSide(); render(); };
      dl.append(el('li', { className: slot === S.mapSlot ? 'active' : '' }, rb, el('span', { className: 'name', textContent: `Level ${slot + 1}` }), levelSelect(slot)));
    });
  }
  const ll = $('#layer-list'); ll.replaceChildren();
  const names = {
    field: 'Data field', ...(M.paths.length ? { paths: M.paths.length > 1 ? 'Paths' : M.paths[0].name || 'Path' } : {}),
    ...(timedPaths().length ? { position: 'Position on the path at the selected time' } : {}),
    point: 'Selected point and its sections', domain: 'Data domain', osm: 'OpenStreetMap',
  };
  const dots = { paths: C.path, position: '#fff', point: C.point };
  for (const [key, label] of Object.entries(names)) {
    const cb = el('input', { type: 'checkbox', checked: S.layers[key] });
    cb.onchange = () => { S.layers[key] = cb.checked; render(); };
    const mark = el('span', { className: key === 'field' ? 'swatch' : 'dot' });
    mark.style.background = key === 'field' ? gradient(V[S.active].cmap) : dots[key] || '#77777c';
    ll.append(el('li', {}, cb, mark, el('span', { textContent: label })));
  }
  document.querySelectorAll('#mode-seg button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === S.anomaly));
  document.querySelectorAll('#vax-seg button, #cube-vax button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.vax));
  document.querySelectorAll('.vax-word').forEach((s) => { s.textContent = vaxWord(); });
}

function drawInfo() {
  const lo = lonOf(S.pi), la = latOf(S.pj), Q = files.get(`${S.active}_t${S.time}`), R = files.get(`${S.active}_t0`), k = at(level(), S.pj, S.pi);
  $('#point-info').replaceChildren(
    el('b', { textContent: `${fmtLat(la, 3)} ${fmtLon(lo, 3)}` }), el('br'),
    `cell ${S.pi}, ${S.pj} · ${V[S.active].label}: ${Q ? readout(S.active, Q[k], R && R[k]) : '…'}`,
  );
  $('#pi-slider').value = S.pi; $('#pj-slider').value = S.pj;
  $('#time-val').textContent = M.time.missing ? '–' : tLabel(S.time);
  $('#level-val').textContent = zLabel(level());
  $('#pl-time input[type=range]').value = S.time;
  $('#pl-level input[type=range]').value = level();
}

/* ------------------------------------------------------------------ state changes */
function setPoint(i, j) { S.pi = clamp(i, 0, NX - 1); S.pj = clamp(j, 0, NY - 1); render(); }
function setTime(t) { S.time = clamp(t, 0, NT - 1); render(); }
function setLevel(k) {
  const v = clamp(k, 0, NZ - 1);
  if (v === level()) { render(); return; }
  S.levels[S.mapSlot] = v; buildSide(); buildLevels(); render();
}
function setVax(v) {
  if (v === 'z' && NZ < 2) return;
  S.vax = v; buildSide(); render();
}

const ICONS = {
  first: 'M2 2h2v12H2zM14 2v12L5 8z', prev: 'M12 2v12L3 8z', play: 'M4 2l10 6-10 6z', pause: 'M3 2h4v12H3zM9 2h4v12H9z',
  shuffle: 'M1 4h3l6 8h3v-2l3 3-3 3v-2H9L3 6H1zM1 12h3l1.6-2.1-1.2-1.7L3.5 10H1zM13 6v2l3-3-3-3v2h-3L8.4 6.1l1.2 1.7L10.5 6z',
  next: 'M4 2v12l9-6z', last: 'M12 2h2v12h-2zM2 2v12l9-6z', loop: 'M8 3a5 5 0 1 0 5 5h-2a3 3 0 1 1-3-3v3l4-4-4-4z',
};
const svg = (name) => `<svg viewBox="0 0 16 16"><path d="${ICONS[name]}"/></svg>`;

function buildPlayer(root, { count, value, set, step, interval }) {
  const st = { timer: null, loop: true };
  const slider = root.querySelector('input[type=range]'), btns = root.querySelector('.pl-btns');
  slider.max = count - 1;
  slider.oninput = () => set(+slider.value);
  const stop = () => { clearInterval(st.timer); st.timer = null; playB.innerHTML = svg('play'); };
  const mk = (icon, title, fn) => { const b = el('button', { title, innerHTML: svg(icon) }); b.onclick = fn; btns.append(b); return b; };
  mk('shuffle', 'Random', () => set(Math.floor(Math.random() * count)));
  mk('first', 'First', () => set(0));
  mk('prev', 'Previous', () => set(value() - 1));
  const playB = mk('play', 'Play / pause', () => {
    if (st.timer) return stop();
    if (value() >= count - 1) set(0);
    playB.innerHTML = svg('pause');
    st.timer = setInterval(() => {
      if (value() >= count - 1) { if (st.loop) set(0); else stop(); } else set(Math.min(value() + step, count - 1));
    }, interval);
  });
  mk('next', 'Next', () => set(value() + 1));
  mk('last', 'Last', () => set(count - 1));
  const loopB = mk('loop', 'Loop', () => { st.loop = !st.loop; loopB.classList.toggle('on', st.loop); });
  loopB.classList.add('on');
}

function tip(e, text) {
  const t = $('#tip');
  if (!e || !text) { t.hidden = true; return; }
  t.textContent = text; t.hidden = false;
  const w = t.offsetWidth;
  t.style.left = `${Math.min(e.clientX + 14, window.innerWidth - w - 6)}px`;
  t.style.top = `${e.clientY + 16}px`;
}

/* ------------------------------------------------------------------ render loop */
let queued = false;
function render() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    drawInfo(); drawMap(); drawLevels(); drawSections();
    if (typeof draw3D === 'function') draw3D();
  });
}

/* Resizable / hideable panels; the layout is remembered in the browser. */
function setupLayout() {
  const mainEl = document.querySelector('main'), KEY = 'datacube-layout';
  const L = { wl: 260, wr: Math.max(380, Math.round(window.innerWidth * 0.36)), left: true, right: true, sech: 168 };
  try { Object.assign(L, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* no storage */ }
  const apply = () => {
    // never let the side panels squeeze the centre below 340 px, whatever the window size
    const W = mainEl.clientWidth, wl = Math.min(L.wl, Math.max(170, W * 0.3));
    const wr = Math.min(L.wr, Math.max(240, W - (L.left ? wl + 6 : 0) - 6 - 340));
    mainEl.style.setProperty('--wl', `${wl}px`);
    mainEl.style.setProperty('--wr', `${wr}px`);
    document.documentElement.style.setProperty('--sech', `${L.sech}px`);
    mainEl.classList.toggle('no-left', !L.left);
    mainEl.classList.toggle('no-right', !L.right);
    $('#tg-left').classList.toggle('on', L.left);
    $('#tg-right').classList.toggle('on', L.right);
    $('#sec-height').value = L.sech;
    try { localStorage.setItem(KEY, JSON.stringify(L)); } catch (e) { /* no storage */ }
    map.invalidateSize();
    render();
  };
  document.querySelectorAll('.gutter').forEach((gu) => {
    gu.addEventListener('pointerdown', (e) => { gu.setPointerCapture(e.pointerId); gu.classList.add('drag'); e.preventDefault(); });
    gu.addEventListener('pointerup', () => gu.classList.remove('drag'));
    gu.addEventListener('pointermove', (e) => {
      if (!gu.classList.contains('drag')) return;
      const r = mainEl.getBoundingClientRect(), room = r.width - 240;      // always keep 240 px for the centre
      if (gu.dataset.side === 'left') L.wl = clamp(e.clientX - r.left, 170, Math.max(170, room - (L.right ? L.wr : 0)));
      else L.wr = clamp(r.right - e.clientX, 240, Math.max(240, room - (L.left ? L.wl : 0)));
      apply();
    });
  });
  $('#tg-left').onclick = () => { L.left = !L.left; apply(); };
  $('#tg-right').onclick = () => { L.right = !L.right; apply(); };
  $('#sec-height').oninput = (e) => { L.sech = +e.target.value; apply(); };
  window.addEventListener('resize', apply);
  apply();
}

async function main() {
  const index = await (await fetch('cubes/index.json', { cache: 'no-cache' })).json();
  if (!Array.isArray(index) || !index.length) throw new Error('No cube yet: cubes/index.json is empty.');
  const params = new URLSearchParams(location.search), wanted = params.get('cube');
  const cube = index.find((s) => s.id === wanted) || index[0];
  BASE = `cubes/${encodeURIComponent(cube.id)}/`;
  M = await (await fetch(`${BASE}meta.json`, { cache: 'no-cache' })).json();   // re-exports must show up on reload
  if (M.format !== 1) throw new Error(`${cube.id}: unknown format ${esc(M.format)} (re-export it with python -m datacube)`);
  M.paths = Array.isArray(M.paths) ? M.paths : [];
  NT = M.time.values.length; NZ = M.z ? M.z.values.length : 1; NY = M.grid.nlat; NX = M.grid.nlon; PER = NX * NY;
  document.title = `${M.title} · datacube explorer`;
  $('#cube-title').textContent = M.title;
  $('#cube-sub').textContent = 'datacube explorer';
  if (index.length > 1) {
    const sel = $('#cube-select');
    sel.append(...index.map((s) => el('option', { value: s.id, textContent: s.title || s.id, selected: s.id === cube.id })));
    sel.onchange = () => { location.search = `?cube=${encodeURIComponent(sel.value)}`; };
    sel.parentElement.hidden = false;
  }
  prepareColours(); prepareGeo();

  const keys = Object.keys(V);
  S.shown = new Set(keys.slice(0, 2));
  S.active = keys[0];
  const pv = params.get('var');
  // own keys only: ?var=constructor must not pick up Object.prototype
  if (pv !== null && Object.hasOwn(V, pv)) { S.active = pv; S.shown = new Set(keys.filter((k) => k === pv || S.shown.has(k))); }
  S.levels = NZ > 1 ? evenly(NZ, 3) : [0];
  S.vax = NZ > 1 ? 'z' : 'time';
  for (const k of Object.keys(S.layers)) if ((k === 'paths' && !M.paths.length) || (k === 'position' && !timedPaths().length)) S.layers[k] = false;
  // start where something happens: the middle of the first timed path, else the centre of the domain
  const tp = timedPaths()[0];
  if (tp) {
    const mid = (tp.ms[0] + tp.ms[tp.ms.length - 1]) / 2;
    S.time = T.ms.reduce((b, x, i) => (Math.abs(x - mid) < Math.abs(T.ms[b] - mid) ? i : b), 0);
    const pos = pathPosition(tp) || [tp.lat[0], tp.lon[0]];
    [S.pi, S.pj] = nearestCell(pos[1], pos[0]);
  } else [S.pi, S.pj] = [Math.floor(NX / 2), Math.floor(NY / 2)];

  $('#mode-anom').textContent = `Change since ${NT > 1 ? tShort(0) : '…'}`;
  $('#mode-anom').disabled = NT < 2;
  document.querySelectorAll('#mode-seg button').forEach((b) => { b.onclick = () => { if (b.disabled) return; S.anomaly = b.dataset.v === '1'; buildSide(); buildLevels(); render(); }; });
  $('#vax-row').hidden = NZ < 2 || NT < 2;
  document.querySelectorAll('#vax-seg button, #cube-vax button').forEach((b) => { b.onclick = () => setVax(b.dataset.v); });
  $('#pi-slider').max = NX - 1; $('#pj-slider').max = NY - 1;
  $('#pi-slider').oninput = (e) => setPoint(+e.target.value, S.pj);
  $('#pj-slider').oninput = (e) => setPoint(S.pi, +e.target.value);
  $('#pi-prev').onclick = () => setPoint(S.pi - 1, S.pj); $('#pi-next').onclick = () => setPoint(S.pi + 1, S.pj);
  $('#pj-prev').onclick = () => setPoint(S.pi, S.pj - 1); $('#pj-next').onclick = () => setPoint(S.pi, S.pj + 1);
  $('#pt-path').hidden = !tp;
  $('#pt-path').onclick = () => { for (const p of timedPaths()) { const pos = pathPosition(p); if (pos) { setPoint(...nearestCell(pos[1], pos[0])); return; } } };
  document.querySelectorAll('#centre-tabs .tab').forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll('#centre-tabs .tab').forEach((x) => x.classList.toggle('on', x === t));
      document.querySelectorAll('#centre .pane').forEach((p) => p.classList.toggle('on', p.id === t.dataset.pane));
      if (t.dataset.pane === 'map-pane') map.invalidateSize();
      render();
    };
  });
  document.querySelectorAll('#sections details').forEach((d) => d.addEventListener('toggle', render));
  window.addEventListener('resize', render);

  $('#time-name').textContent = M.time.missing ? 'Time' : M.time.label;
  $('#pl-time').hidden = NT < 2;
  $('#pl-level').hidden = NZ < 2;
  $('#level-name').textContent = M.z ? M.z.label : 'Level';
  if (NT > 1) buildPlayer($('#pl-time'), { count: NT, value: () => S.time, set: setTime, step: 1, interval: 700 });
  if (NZ > 1) buildPlayer($('#pl-level'), { count: NZ, value: level, set: setLevel, step: 1, interval: 350 });
  buildMap(); buildSide(); buildLevels(); buildSections();
  setupLayout();
  const tab = params.get('tab');          // ?tab=map | levels | cube
  // compare with the existing tabs instead of building a CSS selector from the URL
  const tabEl = [...document.querySelectorAll('#centre-tabs .tab')].find((t) => t.dataset.pane === `${tab}-pane`);
  if (tabEl) tabEl.onclick();
  render();
}

main().catch((e) => {
  console.error(e);
  document.querySelector('main').innerHTML = `<div class="fatal"><h3>Could not load the cube</h3><p>${esc(e && e.message ? e.message : e)}</p>
    <p>Build a cube first (<code>python -m datacube demo</code>, or <code>python -m datacube build &lt;file&gt; --id &lt;name&gt;</code>),
    then serve this folder over HTTP (<code>python -m datacube serve</code>).</p></div>`;
});
