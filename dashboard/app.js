/* Medicane ocean response explorer - static dashboard.
   Reads the files written by export_data.py (data/<storm>/) and draws everything on canvases.
   No build step: open through any static web server. */
'use strict';

const NODATA = 65535;
const LAND = 0xff4a4744;                    // ABGR: missing data / land
const C = { date: '#ff5cdc', track: '#ff5a4f', pixel: '#2fd3e0' };
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
// Text that goes into an HTML template must pass through esc(): URL parameters, data files and error messages are not trusted
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

let M;                 // meta.json
let BASE;              // data/<storm>/
let V;                 // variables (meta.variables + lookup tables)
let CM = {};           // colormap name -> Uint32Array(256) of packed ABGR
const data = new Map();      // file stem -> typed array (loaded)
const pending = new Map();   // file stem -> promise
const S = {            // UI state
  shown: new Set(), active: null, depths: [], mapSlot: 0, box: 0, anomaly: false,
  date: 0, track: 0, pixel: 0, lock: true, follow: false,
  layers: { field: true, track: true, storm: true, pixel: true, domain: true, osm: true },
};

/* ------------------------------------------------------------------ data */
async function fetchBinary(stem) {
  const r = await fetch(`${BASE}${stem}.bin.gz`);
  if (!r.ok) throw new Error(`${stem}: HTTP ${r.status}`);
  let buf = await r.arrayBuffer();
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] === 0x1f && head[1] === 0x8b) {      // still gzipped (server did not decode it)
    buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  return buf;
}

function undoDelta(a, n, stride) {
  // a is made of blocks of n*stride values; cumulative sum along the axis of length n
  for (let o = 0; o < a.length; o += n * stride)
    for (let k = o + stride; k < o + n * stride; k++) a[k] += a[k - stride];
  return a;
}

function load(stem) {
  if (data.has(stem) || pending.has(stem)) return;
  const p = fetchBinary(stem).then((buf) => {
    let a;
    if (stem.startsWith('map_')) a = undoDelta(new Uint16Array(buf), M.map.nlon, 1);
    else if (stem.startsWith('cube_')) {             // one date of the full-depth cube: keep only the most recent ones
      a = undoDelta(new Uint16Array(buf), M.map.nlon, 1);
      const old = [...data.keys()].filter((k) => k.startsWith('cube_') && !k.endsWith('_t0'));
      while (old.length > 11) data.delete(old.shift());
    }
    else if (stem.startsWith('along_')) a = undoDelta(new Uint16Array(buf), M.along.depths.length, M.along.npix);
    else a = new Float32Array(buf);
    data.set(stem, a);
    pending.delete(stem);
    $('#loading').hidden = pending.size === 0;
    render();
  }).catch((e) => { console.error(e); pending.delete(stem); $('#loading').textContent = `failed to load ${stem}`; });
  pending.set(stem, p);
  $('#loading').hidden = false;
}
const get = (stem) => { const a = data.get(stem); if (!a) load(stem); return a; };
const alongOf = (key) => get(`along_${key}_b${M.along.boxes[S.box]}`);
const mapOf = (key) => get(`map_${key}`);
const cubeOf = (key, t) => get(`cube_${key}_t${t}`);    // [depth, lat, lon] of one date, every depth (export_cube.py)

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
    const n = M.levels + 1;
    v.dec = new Float32Array(n);            // quantised -> physical value
    v.lut = new Uint32Array(n);             // quantised -> colour
    const lo = v.log ? Math.log10(v.clim[0]) : v.clim[0], hi = v.log ? Math.log10(v.clim[1]) : v.clim[1];
    for (let q = 0; q < n; q++) {
      const x = v.min + (q / M.levels) * (v.max - v.min);
      v.dec[q] = v.log ? 10 ** x : x;
      v.lut[q] = CM[v.cmap][clamp(Math.round(((x - lo) / (hi - lo)) * 255), 0, 255)];
    }
    v.digits = clamp(Math.ceil(-Math.log10((v.clim[1] - v.clim[0]) / 1000)), 0, 3);
  }
}
const css = (packed) => `rgb(${packed & 255},${(packed >> 8) & 255},${(packed >> 16) & 255})`;
const gradient = (name) => `linear-gradient(90deg,${[0, 64, 128, 192, 255].map((i) => css(CM[name][i])).join(',')})`;
const fmt = (key, x) => (Number.isFinite(x) ? x.toFixed(V[key].digits) : '–');
const fmtD = (key, x) => (Number.isFinite(x) ? (x > 0 ? '+' : '') + x.toFixed(V[key].digits) : '–');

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
  if (!S.anomaly) return `${fmt(key, V[key].dec[x])} ${V[key].units}`;
  return r > M.levels ? 'no data' : `${fmtD(key, V[key].dec[x] - V[key].dec[r])} ${V[key].units}`;
}
const titleOf = (key) => `${S.anomaly ? 'Δ ' : ''}${V[key].label} (${V[key].units})${S.anomaly ? ` since ${M.dates[0]}` : ''}`;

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

/* ------------------------------------------------------------------ geometry / time helpers */
const T = {};      // precomputed arrays
function prepareTime() {
  T.track = M.track.t.map((t) => Date.parse(t));
  T.passage = M.along.passage.map((t) => Date.parse(t));
  T.day0 = Date.parse(`${M.dates[0]}T00:00:00Z`);
  const m = M.map;
  T.W = m.lon0 - m.dlon / 2; T.E = m.lon0 + (m.nlon - 0.5) * m.dlon;
  T.Sth = m.lat0 - m.dlat / 2; T.N = m.lat0 + (m.nlat - 0.5) * m.dlat;
}
const stormPixel = () => {            // track pixel whose passage time is closest to the track time
  const t = T.track[S.track]; let best = 0, d = Infinity;
  for (let p = 0; p < T.passage.length; p++) { const e = Math.abs(T.passage[p] - t); if (e < d) { d = e; best = p; } }
  return best;
};
const nearestPixel = (lon, lat) => {
  const k = Math.cos((lat * Math.PI) / 180); let best = 0, d = Infinity;
  for (let p = 0; p < M.along.npix; p++) {
    const e = ((M.along.lon[p] - lon) * k) ** 2 + (M.along.lat[p] - lat) ** 2;
    if (e < d) { d = e; best = p; }
  }
  return best;
};
const mapDepthIndex = (slot) => M.map.depths.indexOf(S.depths[slot]);
const dmy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dMon = (iso) => `${iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`;

/* ------------------------------------------------------------------ Leaflet map */
let map, L_ = {}, fieldKey = '';
function buildMap() {
  map = L.map('map', { zoomSnap: 0.25, attributionControl: true });
  L_.osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 12, attribution: '© OpenStreetMap contributors' });
  const bounds = [[T.Sth, T.W], [T.N, T.E]];
  L_.field = L.imageOverlay('data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', bounds, { className: 'field-img', opacity: 0.85 });
  L_.domain = L.rectangle(bounds, { color: '#fff', weight: 1, dashArray: '5 5', fill: false, interactive: false });
  L_.track = L.polyline(M.track.lat.map((la, i) => [la, M.track.lon[i]]), { color: C.track, weight: 2.5, interactive: false });
  L_.storm = L.marker([0, 0], { interactive: false, icon: L.divIcon({ className: 'storm-icon', html: '+', iconSize: [30, 30] }) });
  L_.box = L.rectangle(bounds, { color: C.pixel, weight: 1.5, fill: false, interactive: false });
  L_.dot = L.circleMarker([0, 0], { radius: 6, color: '#000', weight: 1.5, fillColor: C.pixel, fillOpacity: 1, interactive: false });
  L_.pixel = L.layerGroup([L_.box, L_.dot]);
  map.createPane('arrows').style.zIndex = 450;
  map.getPane('arrows').style.pointerEvents = 'none';
  L_.arrowR = L.canvas({ pane: 'arrows' });
  L_.arrows = L.layerGroup().addTo(map);
  L_.arrowKey = '';
  L.control.scale({ imperial: false }).addTo(map);
  map.fitBounds(L_.track.getBounds().pad(0.25));

  map.on('click', (e) => setPixel(nearestPixel(e.latlng.lng, e.latlng.lat)));
  map.on('mousemove', (e) => {
    const { lat, lng } = e.latlng, m = M.map;
    $('#st-pos').textContent = `${lng.toFixed(4)}°E, ${lat.toFixed(4)}°N`;
    const i = Math.floor((lng - T.W) / m.dlon), j = Math.floor((lat - T.Sth) / m.dlat), A = data.get(`map_${S.active}`);
    let txt = '';
    if (A && i >= 0 && j >= 0 && i < m.nlon && j < m.nlat) {
      const per = m.nlat * m.nlon, d = mapDepthIndex(S.mapSlot), k = j * m.nlon + i;
      txt = readout(S.active, A[(S.date * m.depths.length + d) * per + k], A[d * per + k]);
    }
    $('#st-val').textContent = txt;
  });
  $('#tb-fit').onclick = () => map.fitBounds(L_.track.getBounds().pad(0.25));
  $('#tb-follow').onclick = (e) => { S.follow = !S.follow; e.currentTarget.classList.toggle('on', S.follow); render(); };
  $('#opacity').oninput = (e) => L_.field.setOpacity(e.target.value / 100);
}

function fieldImage() {
  // The grid is regular in latitude, the map is Web-Mercator: resample the rows.
  const m = M.map, A = mapOf(S.active);
  if (!A) return null;
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const H = m.nlat * 2, yN = merc(T.N), yS = merc(T.Sth), rows = new Int32Array(H);
  for (let j = 0; j < H; j++) {
    const lat = ((2 * Math.atan(Math.exp(yN - ((j + 0.5) / H) * (yN - yS))) - Math.PI / 2) * 180) / Math.PI;
    rows[j] = clamp(Math.floor((lat - T.Sth) / m.dlat), 0, m.nlat - 1) * m.nlon;
  }
  const per = m.nlat * m.nlon, d = mapDepthIndex(S.mapSlot), o = (S.date * m.depths.length + d) * per, o0 = d * per;
  return paint(m.nlon, H, S.active, (i, j) => A[o + rows[j] + i], (i, j) => A[o0 + rows[j] + i]).toDataURL();
}

/* Current arrows of the selected date at one map depth: calls fn with the points (lon, lat) of each
   arrow - tail, head, barb, head, barb. Length is proportional to the speed, one arrow every few cells. */
function eachArrow(depthIdx, fn) {
  const A = get('vec'), vc = M.vectors, m = M.map;
  if (!A || !vc) return;
  const per = vc.nlat * vc.nlon, o = (S.date * m.depths.length + depthIdx) * 2 * per;
  const full = V.speed_geo.clim[1], cell = vc.step * m.dlat;
  for (let j = 0; j < vc.nlat; j++) for (let i = 0; i < vc.nlon; i++) {
    const u = A[o + j * vc.nlon + i], v = A[o + per + j * vc.nlon + i], sp = Math.hypot(u, v);
    if (!(sp > 0.02)) continue;                                   // also skips missing values
    const lat = m.lat0 + (vc.start + j * vc.step) * m.dlat, lon = m.lon0 + (vc.start + i * vc.step) * m.dlon;
    const k = Math.cos((lat * Math.PI) / 180), len = Math.min(sp / full, 1.4) * cell * 0.95;
    const ex = u / sp, ey = v / sp, P = (a, b) => [lon + (a * ex - b * ey) * len / k, lat + (a * ey + b * ex) * len];
    fn([P(-0.5, 0), P(0.5, 0), P(0.15, 0.2), P(0.5, 0), P(0.15, -0.2)]);
  }
}

function drawMap() {
  const key = [S.active, S.depths[S.mapSlot], S.date, S.anomaly].join('|');
  if (key !== fieldKey) {
    const url = fieldImage();
    if (url) { L_.field.setUrl(url); fieldKey = key; }
  }
  for (const [name, on] of Object.entries(S.layers)) {
    if (on && !map.hasLayer(L_[name])) L_[name].addTo(map);
    if (!on && map.hasLayer(L_[name])) map.removeLayer(L_[name]);
  }
  if (S.layers.osm) L_.osm.bringToBack();
  const ll = [M.track.lat[S.track], M.track.lon[S.track]];
  L_.storm.setLatLng(ll);
  const p = S.pixel, k = M.along.boxes[S.box] + 0.5, m = M.map, la = M.along.lat[p], lo = M.along.lon[p];
  L_.dot.setLatLng([la, lo]);
  L_.box.setBounds([[la - k * m.dlat, lo - k * m.dlon], [la + k * m.dlat, lo + k * m.dlon]]);
  if (S.follow) map.panTo(ll, { animate: false });
  // current arrows over the velocity field
  const akey = S.active === 'speed_geo' && S.layers.field && M.vectors ? `${S.date}|${mapDepthIndex(S.mapSlot)}` : '';
  if (akey !== L_.arrowKey && (!akey || get('vec'))) {
    L_.arrowKey = akey;
    L_.arrows.clearLayers();
    const style = { interactive: false, renderer: L_.arrowR, pane: 'arrows' }, halo = [], ink = [];
    if (akey) eachArrow(mapDepthIndex(S.mapSlot), (pts) => { const ll = pts.map(([x, y]) => [y, x]); halo.push(ll); ink.push(ll); });
    if (ink.length) {                      // white halo under black strokes: readable on light and dark colours
      L.polyline(halo, { ...style, color: '#fff', weight: 3.2, opacity: 0.75 }).addTo(L_.arrows);
      L.polyline(ink, { ...style, color: '#000', weight: 1.3, opacity: 1 }).addTo(L_.arrows);
    }
  }
  $('#legend-title').textContent = `${titleOf(S.active)} · ${S.depths[S.mapSlot]} m · ${M.dates[S.date]}`;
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
  const aspect = (M.map.nlon * Math.cos(((T.N + T.Sth) / 2) * Math.PI / 180)) / M.map.nlat;
  S.depths.forEach((d, slot) => {
    host.append(el('div', { className: 'rowlab' }, el('span', { textContent: `level ${slot + 1}` }), depthSelect(slot)));
    for (const key of keys) {
      const c = el('canvas', { className: 'level' });
      c.style.aspectRatio = aspect;
      c._key = key; c._slot = slot;
      c.onclick = (e) => { const [lon, lat] = levelLonLat(c, e); setPixel(nearestPixel(lon, lat)); };
      c.onmousemove = (e) => {
        const [lon, lat] = levelLonLat(c, e), m = M.map, A = data.get(`map_${key}`);
        const i = clamp(Math.floor((lon - T.W) / m.dlon), 0, m.nlon - 1), j = clamp(Math.floor((lat - T.Sth) / m.dlat), 0, m.nlat - 1);
        const per = m.nlat * m.nlon, di = mapDepthIndex(slot), k = j * m.nlon + i;
        tip(e, `${lon.toFixed(2)}°E ${lat.toFixed(2)}°N · ${A ? readout(key, A[(S.date * m.depths.length + di) * per + k], A[di * per + k]) : ''}`);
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
function depthSelect(slot) {
  const s = el('select', {}, ...M.map.depths.map((d) => el('option', { value: d, textContent: `${d} m`, selected: d === S.depths[slot] })));
  s.onchange = () => { S.depths[slot] = +s.value; buildSide(); buildLevels(); render(); };
  return s;
}

function drawLevels() {
  if (!$('#levels-pane').classList.contains('on')) return;
  document.querySelectorAll('#levels canvas.cb').forEach((c) => colourbarH(c, c._key));
  const m = M.map, per = m.nlat * m.nlon;
  document.querySelectorAll('canvas.level').forEach((c) => {
    const [g, w, h] = fit(c), A = mapOf(c._key);
    if (!w) return;
    if (!A) { g.fillStyle = '#9c9ca3'; g.fillText('loading…', 8, 16); return; }
    const d = mapDepthIndex(c._slot), o = (S.date * m.depths.length + d) * per, o0 = d * per;
    const row = (j) => (m.nlat - 1 - j) * m.nlon;
    g.drawImage(paint(m.nlon, m.nlat, c._key, (i, j) => A[o + row(j) + i], (i, j) => A[o0 + row(j) + i]), 0, 0, w, h);
    const X = (lon) => ((lon - T.W) / (T.E - T.W)) * w, Y = (lat) => ((T.N - lat) / (T.N - T.Sth)) * h;
    if (c._key === 'speed_geo') {
      g.beginPath();
      eachArrow(d, (pts) => pts.forEach(([lon, lat], n) => (n ? g.lineTo(X(lon), Y(lat)) : g.moveTo(X(lon), Y(lat)))));
      g.lineJoin = 'round';
      g.strokeStyle = '#fffb'; g.lineWidth = 2.6; g.stroke();
      g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
    }
    g.font = '10px system-ui'; g.fillStyle = '#fffc'; g.textBaseline = 'bottom'; g.textAlign = 'center';
    for (let lon = Math.ceil(T.W / 2) * 2; lon < T.E; lon += 2) g.fillText(`${lon}°E`, X(lon), h - 2);
    g.textAlign = 'left'; g.textBaseline = 'middle';
    for (let lat = Math.ceil(T.Sth / 2) * 2; lat < T.N; lat += 2) g.fillText(`${lat}°N`, 3, Y(lat));
    g.textBaseline = 'top'; g.fillStyle = '#fff'; g.font = '600 11px system-ui';
    g.fillText(`${S.depths[c._slot]} m · ${M.dates[S.date]}`, 5, 4);
    if (S.layers.track) {
      g.beginPath();
      M.track.lon.forEach((lon, i) => (i ? g.lineTo(X(lon), Y(M.track.lat[i])) : g.moveTo(X(lon), Y(M.track.lat[i]))));
      g.strokeStyle = C.track; g.lineWidth = 2; g.stroke();
    }
    if (S.layers.storm) {
      const x = X(M.track.lon[S.track]), y = Y(M.track.lat[S.track]);
      for (const [col, lw] of [['#fff', 5], [C.track, 2]]) {
        g.beginPath(); g.moveTo(x - 9, y); g.lineTo(x + 9, y); g.moveTo(x, y - 9); g.lineTo(x, y + 9);
        g.strokeStyle = col; g.lineWidth = lw; g.stroke();
      }
    }
    if (S.layers.pixel) {
      g.beginPath(); g.arc(X(M.along.lon[S.pixel]), Y(M.along.lat[S.pixel]), 5, 0, 7);
      g.fillStyle = C.pixel; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1.5; g.stroke();
    }
  });
}

/* ------------------------------------------------------------------ vertical sections */
function buildSections() {
  for (const id of ['sec-date', 'sec-pixel', 'sec-passage']) {
    const host = $(`#${id}`);
    host.replaceChildren();
    if (!S.shown.size) host.append(el('div', { className: 'empty', textContent: 'Tick at least one variable.' }));
    for (const key of S.shown) {
      const c = el('canvas', { className: 'sec' });
      c._key = key;
      c.onmousemove = (e) => { const h = hit(c, e); tip(e, h && c._o.q && c._o.tip(h.i, h.j)); };
      c.onmouseleave = () => tip();
      c.onclick = (e) => { const h = hit(c, e); if (h) c._o.click(h.i); };
      host.append(c);
    }
  }
}
function hit(c, e) {
  const o = c._o, G = c._g;
  if (!o) return null;
  const r = c.getBoundingClientRect(), x = e.clientX - r.left - G.L, y = e.clientY - r.top - G.T;
  if (x < 0 || y < 0 || x >= G.W || y >= G.H) return null;
  return { i: Math.floor((x / G.W) * o.nx), j: Math.floor((y / G.H) * o.ny) };
}

/* Draw one depth section. o = {key, title, nx, q, ref, ticks:[{x,label}], lines:[{x,color,dash,width}],
   curves:[{y(i),dash}], rects:[{x0,x1}], marks:[{x,label}], frame:{x0,x1}, tip(i,j), click(i)};  x in column units. */
function drawSection(c, o) {
  const [g, w, h] = fit(c);
  if (!w) return;
  const G = { L: 34, T: 18, W: w - 34 - 58, H: h - 18 - 20 }, dz = M.along.depths, ny = dz.length;
  o.ny = ny; c._o = o; c._g = G;
  g.font = '11px system-ui'; g.fillStyle = '#e8e8ea'; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillText(o.title, G.L, 12);
  if (!o.q) { g.fillStyle = '#9c9ca3'; g.fillText('loading…', G.L + 6, G.T + 16); return; }
  g.drawImage(paint(o.nx, ny, o.key, o.q, o.ref), G.L, G.T, G.W, G.H);
  const X = (x) => G.L + (x / o.nx) * G.W;
  const Y = (depth) => G.T + ((depth - dz[0]) / (dz[ny - 1] - dz[0]) * (ny - 1) + 0.5) / ny * G.H;

  g.save(); g.beginPath(); g.rect(G.L, G.T, G.W, G.H); g.clip();
  for (const cv of o.curves || []) {
    g.beginPath(); let pen = false;
    for (let i = 0; i < o.nx; i++) {
      const d = cv.y(i);
      if (!Number.isFinite(d)) { pen = false; continue; }
      pen ? g.lineTo(X(i + 0.5), Y(d)) : g.moveTo(X(i + 0.5), Y(d)); pen = true;
    }
    g.strokeStyle = '#fff'; g.lineWidth = 1.3; g.setLineDash(cv.dash || []); g.stroke();
  }
  for (const m of o.marks || []) {
    g.beginPath(); g.moveTo(X(m.x), G.T); g.lineTo(X(m.x), G.T + G.H);
    g.strokeStyle = '#fff9'; g.lineWidth = 1; g.setLineDash([2, 3]); g.stroke();
    g.fillStyle = '#fff'; g.font = '10px system-ui'; g.textAlign = 'left'; g.fillText(m.label, X(m.x) + 3, G.T + G.H - 5);
  }
  for (const r of o.rects || []) {
    g.strokeStyle = C.date; g.lineWidth = 2; g.setLineDash([6, 4]);
    g.strokeRect(X(r.x0) + 1, G.T + 1, X(r.x1) - X(r.x0) - 2, G.H - 2);
  }
  for (const l of o.lines || []) {
    g.beginPath(); g.moveTo(X(l.x), G.T); g.lineTo(X(l.x), G.T + G.H);
    g.strokeStyle = l.color; g.lineWidth = l.width || 2; g.setLineDash(l.dash || []); g.stroke();
  }
  if (o.frame) { g.setLineDash([]); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.strokeRect(X(o.frame.x0), G.T + 1, X(o.frame.x1) - X(o.frame.x0), G.H - 2); }
  g.restore();

  g.setLineDash([]); g.strokeStyle = '#5a5a60'; g.lineWidth = 1; g.strokeRect(G.L + 0.5, G.T + 0.5, G.W - 1, G.H - 1);
  g.fillStyle = '#b4b4ba'; g.font = '10px system-ui';
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (let d = 0; d <= dz[ny - 1]; d += 50) if (d >= dz[0]) g.fillText(d, G.L - 4, Y(d));
  g.fillText(`${dz[0]} m`, G.L - 4, Y(dz[0]) + 3);
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (const t of o.ticks) { g.fillRect(X(t.x), G.T + G.H, 1, 3); g.fillText(t.label, X(t.x), G.T + G.H + 5); }

  // colour bar
  const v = V[o.key], cm = S.anomaly ? CM.balance : CM[v.cmap], bx = G.L + G.W + 8;
  for (let y = 0; y < G.H; y++) { g.fillStyle = css(cm[Math.round((1 - y / (G.H - 1)) * 255)]); g.fillRect(bx, G.T + y, 9, 1); }
  const [lo, hi] = S.anomaly ? [-v.aclim, v.aclim] : v.clim, f = S.anomaly ? fmtD : fmt;
  const mid = S.anomaly || !v.log ? (lo + hi) / 2 : Math.sqrt(lo * hi);
  g.fillStyle = '#d0d0d6';
  g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(f(o.key, hi), bx + 12, G.T);
  g.textBaseline = 'middle'; g.fillText(f(o.key, mid), bx + 12, G.T + G.H / 2);
  g.textBaseline = 'bottom'; g.fillText(f(o.key, lo), bx + 12, G.T + G.H);
}

function kmTicks() {
  const d = M.along.dist, total = d[d.length - 1], step = total > 2500 ? 500 : total > 1000 ? 250 : 100, out = [];
  let p = 0;
  for (let km = 0; km <= total; km += step) {
    while (p < d.length - 1 && d[p + 1] < km) p++;
    out.push({ x: p + 0.5 + (p < d.length - 1 ? (km - d[p]) / (d[p + 1] - d[p]) : 0), label: km ? `${km}` : '0 km' });
  }
  return out;
}

function drawSections() {
  const A = M.along, np = A.npix, nz = A.depths.length, per = nz * np, nt = M.dates.length;
  const diag = get(`diag_b${A.boxes[S.box]}`);
  const diagCurves = (key, tOf) => {
    if (!diag || S.anomaly) return [];
    const out = [{ y: (i) => diag[tOf(i) * np + i] }];                       // mixed-layer depth
    if (key === 'chlorophyll') out.push({ y: (i) => diag[nt * np + tOf(i) * np + i], dash: [2, 3] });   // deep chlorophyll maximum
    return out;
  };
  const sp = stormPixel(), ticks = kmTicks(), boxTxt = `${A.box_npix[S.box]} px`;
  const place = (p) => `pixel ${p} · ${A.dist[p].toFixed(0)} km · ${A.lat[p].toFixed(2)}°N ${A.lon[p].toFixed(2)}°E`;
  const onDay = []; A.passage_day.forEach((d, p) => { if (d === S.date) onDay.push(p); });

  document.querySelectorAll('#sec-date canvas').forEach((c) => {
    const key = c._key, D = alongOf(key), o = S.date * per;
    drawSection(c, {
      key, nx: np, ticks, title: `${titleOf(key)} · ${M.dates[S.date]} · ${boxTxt}`,
      q: D && ((i, j) => D[o + j * np + i]), ref: (i, j) => D[j * np + i],
      curves: diagCurves(key, () => S.date),
      lines: [
        ...(onDay.length ? [{ x: onDay[0], color: C.date, dash: [5, 4], width: 1.3 }, { x: onDay[onDay.length - 1] + 1, color: C.date, dash: [5, 4], width: 1.3 }] : []),
        { x: sp + 0.5, color: C.date }, { x: S.pixel + 0.5, color: C.pixel }],
      tip: (i, j) => `${place(i)} · ${A.depths[j]} m · ${readout(key, D[o + j * np + i], D[j * np + i])}`,
      click: setPixel,
    });
  });

  const p = S.pixel, passX = (T.passage[p] - T.day0) / 864e5;
  document.querySelectorAll('#sec-pixel canvas').forEach((c) => {
    const key = c._key, D = alongOf(key);
    drawSection(c, {
      key, nx: nt, title: `${titleOf(key)} · ${place(p)}`,
      ticks: M.dates.map((d, i) => ({ x: i + 0.5, label: dMon(d) })).filter((_, i) => i % 2 === 0),
      q: D && ((i, j) => D[i * per + j * np + p]), ref: (i, j) => D[j * np + p],
      curves: (diag && !S.anomaly) ? [{ y: (i) => diag[i * np + p] }, ...(key === 'chlorophyll' ? [{ y: (i) => diag[nt * np + i * np + p], dash: [2, 3] }] : [])] : [],
      lines: [{ x: passX, color: C.date, dash: [5, 4] }],
      frame: { x0: S.date, x1: S.date + 1 },
      tip: (i, j) => `${M.dates[i]} · ${A.depths[j]} m · ${readout(key, D[i * per + j * np + p], D[j * np + p])}`,
      click: setDate,
    });
  });

  const marks = [];
  for (let i = 1; i < np; i++) if (A.passage_day[i] !== A.passage_day[i - 1] && A.passage_day[i] >= 0) marks.push({ x: i, label: dMon(M.dates[A.passage_day[i]]) });
  document.querySelectorAll('#sec-passage canvas').forEach((c) => {
    const key = c._key, D = alongOf(key), pd = A.passage_day;
    drawSection(c, {
      key, nx: np, ticks, marks, title: `${titleOf(key)} · day of passage · ${boxTxt}`,
      q: D && ((i, j) => (pd[i] < 0 ? NODATA : D[pd[i] * per + j * np + i])), ref: (i, j) => D[j * np + i],
      curves: diagCurves(key, (i) => Math.max(pd[i], 0)),
      rects: onDay.length ? [{ x0: onDay[0], x1: onDay[onDay.length - 1] + 1 }] : [],
      lines: [{ x: S.pixel + 0.5, color: C.pixel }],
      tip: (i, j) => `${place(i)} · ${pd[i] < 0 ? 'outside the period' : M.dates[pd[i]]} · ${A.depths[j]} m · ${pd[i] < 0 ? '' : readout(key, D[pd[i] * per + j * np + i], D[j * np + i])}`,
      click: setPixel,
    });
  });
}

/* ------------------------------------------------------------------ side panel */
function buildSide() {
  const vl = $('#var-list'); vl.replaceChildren();
  for (const [key, v] of Object.entries(V)) {
    const cb = el('input', { type: 'checkbox', checked: S.shown.has(key), title: 'Show in level plots and sections' });
    cb.onchange = () => { cb.checked ? S.shown.add(key) : S.shown.delete(key); S.shown = new Set(Object.keys(V).filter((k) => S.shown.has(k))); buildLevels(); buildSections(); render(); };
    const sw = el('span', { className: 'swatch' }); sw.style.background = gradient(v.cmap);
    const name = el('span', { className: 'name', textContent: v.label, title: 'Show on the map' });
    name.onclick = () => { S.active = key; buildSide(); render(); };
    vl.append(el('li', { className: key === S.active ? 'active' : '' }, cb, sw, name));
  }
  const dl = $('#depth-list'); dl.replaceChildren();
  S.depths.forEach((d, slot) => {
    const rb = el('input', { type: 'radio', name: 'mapdepth', checked: slot === S.mapSlot, title: 'Show this level on the map' });
    rb.onchange = () => { S.mapSlot = slot; buildSide(); render(); };
    dl.append(el('li', { className: slot === S.mapSlot ? 'active' : '' }, rb, el('span', { className: 'name', textContent: `Level ${slot + 1}` }), depthSelect(slot)));
  });
  const bs = $('#box-seg'); bs.replaceChildren();
  M.along.box_npix.forEach((n, i) => {
    const b = el('button', { textContent: `${n} px`, className: i === S.box ? 'on' : '' });
    b.onclick = () => { S.box = i; buildSide(); render(); };
    bs.append(b);
  });
  const g = $('#box-icon').getContext('2d'), k = M.along.boxes[S.box];
  g.clearRect(0, 0, 60, 60);
  for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) {
    const inside = Math.abs(i - 2) <= k && Math.abs(j - 2) <= k;
    g.fillStyle = i === 2 && j === 2 ? C.pixel : inside ? '#2fd3e055' : '#3b3b3f';
    g.fillRect(i * 12 + 1, j * 12 + 1, 10, 10);
  }
  const ll = $('#layer-list'); ll.replaceChildren();
  const names = { field: '4DMED field', track: 'Storm track', storm: 'Storm position', pixel: 'Selected pixel + averaging box', ...(L_.argo ? { argo: 'Argo profiles (validation)' } : {}), domain: 'Data domain', osm: 'OpenStreetMap' };
  const dots = { track: C.track, storm: '#fff', pixel: C.pixel, argo: '#ffb000' };
  for (const [key, label] of Object.entries(names)) {
    const cb = el('input', { type: 'checkbox', checked: S.layers[key] });
    cb.onchange = () => { S.layers[key] = cb.checked; render(); };
    const mark = el('span', { className: key === 'field' ? 'swatch' : 'dot' });
    mark.style.background = key === 'field' ? gradient(V[S.active].cmap) : dots[key] || '#77777c';
    ll.append(el('li', {}, cb, mark, el('span', { textContent: label })));
  }
  document.querySelectorAll('#mode-seg button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === S.anomaly));
}

function drawInfo() {
  const A = M.along, p = S.pixel;
  $('#pixel-info').innerHTML = `<b>#${p}</b> · ${A.lat[p].toFixed(3)}°N ${A.lon[p].toFixed(3)}°E${A.ocean[p] ? '' : ' · land'}<br>` +
    `${A.dist[p].toFixed(0)} km along the track<br>storm passage ${esc(A.passage[p].slice(0, 16).replace('T', ' '))} UTC`;
  $('#px-slider').value = p;
  $('#date-val').textContent = dmy(M.dates[S.date]);
  $('#track-val').textContent = `${dmy(M.track.t[S.track])} ${M.track.t[S.track].slice(11, 16)}`;
  $('#pl-date input').value = S.date;
  $('#pl-track input').value = S.track;
}

/* ------------------------------------------------------------------ state changes */
function setPixel(p) { S.pixel = clamp(p, 0, M.along.npix - 1); render(); }
function setDate(i) {
  S.date = clamp(i, 0, M.dates.length - 1);
  if (S.lock) {                       // keep the storm on the selected day: first track point of that day, or the nearest end of the track
    const t = M.track.t, day = M.dates[S.date];
    if (t[S.track].slice(0, 10) !== day) {
      const k = t.findIndex((x) => x.slice(0, 10) === day);
      S.track = k >= 0 ? k : day < t[0].slice(0, 10) ? 0 : t.length - 1;
    }
  }
  render();
}
function setTrack(i) {
  S.track = clamp(i, 0, M.track.t.length - 1);
  if (S.lock) { const d = M.dates.indexOf(M.track.t[S.track].slice(0, 10)); if (d >= 0) S.date = d; }
  render();
}

const ICONS = {
  first: 'M2 2h2v12H2zM14 2v12L5 8z', prev: 'M12 2v12L3 8z', play: 'M4 2l10 6-10 6z', pause: 'M3 2h4v12H3zM9 2h4v12H9z',
  shuffle: 'M1 4h3l6 8h3v-2l3 3-3 3v-2H9L3 6H1zM1 12h3l1.6-2.1-1.2-1.7L3.5 10H1zM13 6v2l3-3-3-3v2h-3L8.4 6.1l1.2 1.7L10.5 6z',
  next: 'M4 2v12l9-6z', last: 'M12 2h2v12h-2zM2 2v12l9-6z', loop: 'M8 3a5 5 0 1 0 5 5h-2a3 3 0 1 1-3-3v3l4-4-4-4z',
};
const svg = (name) => `<svg viewBox="0 0 16 16"><path d="${ICONS[name]}"/></svg>`;

const players = [];       // stop functions, date player first. Both may run together only when the date does not follow the track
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
    if (S.lock) for (const other of players) other();     // linked sliders: one clock is enough, two would fight
    if (value() >= count - 1) set(0);
    playB.innerHTML = svg('pause');
    st.timer = setInterval(() => {
      if (value() >= count - 1) { if (st.loop) set(0); else stop(); } else set(Math.min(value() + step, count - 1));
    }, interval);
  });
  mk('next', 'Next', () => set(value() + 1));
  mk('last', 'Last', () => set(count - 1));
  players.push(() => { if (st.timer) stop(); });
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
    if (typeof drawValidation === 'function') drawValidation();
  });
}

/* Resizable / hideable panels; the layout is remembered in the browser. */
function setupLayout() {
  const mainEl = document.querySelector('main'), KEY = 'medicane-layout';
  const L = { wl: 250, wr: Math.max(380, Math.round(window.innerWidth * 0.36)), left: true, right: true, sech: 168 };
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
  const index = await (await fetch('data/index.json')).json();
  const wanted = new URLSearchParams(location.search).get('storm');
  const storm = index.find((s) => s.id === wanted) || index[0];
  BASE = `data/${storm.id}/`;
  M = await (await fetch(`${BASE}meta.json`, { cache: 'no-cache' })).json();   // re-exports must show up on reload
  document.title = `Medicane ${M.storm} · ocean response explorer`;
  $('#storm-name').textContent = M.storm;
  if (index.length > 1) {
    const sel = $('#storm-select');
    sel.append(...index.map((s) => el('option', { value: s.id, textContent: s.name, selected: s.id === storm.id })));
    sel.onchange = () => { location.search = `?storm=${sel.value}`; };
    sel.parentElement.hidden = false;
  }
  prepareColours(); prepareTime();

  const keys = Object.keys(V);
  S.shown = new Set(['temperature', 'salinity'].filter((k) => V[k]));
  if (!S.shown.size) S.shown.add(keys[0]);
  S.active = [...S.shown][0];
  const pv = new URLSearchParams(location.search).get('var');                // ?var=speed_geo ...
  // own keys only: ?var=constructor must not pick up Object.prototype
  if (pv !== null && Object.hasOwn(V, pv)) { S.active = pv; S.shown = new Set(keys.filter((k) => k === pv || S.shown.has(k))); }
  const md = M.map.depths;
  S.depths = [3, 30, 100].map((d) => (md.includes(d) ? d : null));
  if (S.depths.includes(null)) S.depths = [md[0], md[Math.floor(md.length / 2)], md[md.length - 1]];
  const ocean = M.along.ocean.map((o, i) => (o ? i : -1)).filter((i) => i >= 0);
  S.pixel = ocean[Math.floor(ocean.length / 3)] || 0;
  S.track = Math.floor(M.track.t.length / 2);
  S.date = Math.max(M.dates.indexOf(M.track.t[S.track].slice(0, 10)), 0);

  $('#mode-anom').textContent = `Change since ${dMon(M.dates[0])}`;
  document.querySelectorAll('#mode-seg button').forEach((b) => { b.onclick = () => { S.anomaly = b.dataset.v === '1'; buildSide(); buildLevels(); render(); }; });
  $('#px-slider').max = M.along.npix - 1;
  $('#px-slider').oninput = (e) => setPixel(+e.target.value);
  $('#px-prev').onclick = () => setPixel(S.pixel - 1);
  $('#px-next').onclick = () => setPixel(S.pixel + 1);
  $('#px-storm').onclick = () => setPixel(stormPixel());
  $('#lock').onchange = (e) => { S.lock = e.target.checked; if (S.lock) { players[0](); setTrack(S.track); } };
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

  buildPlayer($('#pl-date'), { count: M.dates.length, value: () => S.date, set: setDate, step: 1, interval: 1200 });
  buildPlayer($('#pl-track'), { count: M.track.t.length, value: () => S.track, set: setTrack, step: 3, interval: 150 });
  buildMap(); buildSide(); buildLevels(); buildSections();
  setupLayout();
  const tab = new URLSearchParams(location.search).get('tab');          // ?tab=map | levels | cube
  // compare with the existing tabs instead of building a CSS selector from the URL
  const tabEl = [...document.querySelectorAll('#centre-tabs .tab')].find((t) => t.dataset.pane === `${tab}-pane`);
  if (tabEl) tabEl.onclick();
  render();
}

main().catch((e) => {
  console.error(e);
  document.querySelector('main').innerHTML = `<div class="fatal"><h3>Could not load the dashboard data</h3><p>${esc(e && e.message ? e.message : e)}</p>
    <p>Serve this folder over HTTP (<code>python -m http.server -d dashboard 8000</code>) and export a storm first
    (<code>python dashboard/export_data.py outputs/ianos</code>).</p></div>`;
});
