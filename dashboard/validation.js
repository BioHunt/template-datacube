/* Validation tab: 4DMED-Sea against in situ Argo profiles (files written by export_validation.py).
   Uses the globals of app.js (S, M, L_, map, el, $, fit, tip, render, ...) and is redrawn by its render
   loop. Without validation.json for the storm, the tab stays hidden. */
'use strict';

let VAL = null;                // null | 'loading' | 'none' | { meta, f32, ... }
const VS = { sel: 0, subset: 0, markerKey: '' };
const VC = { obs: '#e8e8ea', rec: '#ffb000', bias: '#5cc8ff', rmse: '#ff7a6b', std: '#8a8a92' };

async function initValidation() {
  VAL = 'loading';
  try {
    const r = await fetch(`${BASE}validation.json`, { cache: 'no-cache' });
    if (!r.ok) { VAL = 'none'; return; }
    const meta = await r.json(), f32 = new Float32Array(await fetchBinary('validation'));
    const P = meta.profiles, nz = meta.depths.length;
    const v = { meta, f32, P, nz, floats: [...new Set(P.platform)], day: P.time.map((t) => t.slice(0, 10)) };
    v.field = (name, p) => { const o = (meta.fields.indexOf(name) * P.n + p) * nz; return f32.subarray(o, o + nz); };
    VAL = v;
  } catch (e) { console.error(e); VAL = 'none'; return; }
  // start on the profile closest to the track in the days after the storm
  const P = VAL.P;
  let best = Infinity;
  for (let i = 0; i < P.n; i++) if (P.lag[i] > 1 && P.lag[i] < 6 && P.dist[i] < best) { best = P.dist[i]; VS.sel = i; }
  VS.subset = Math.max(VAL.meta.subsets.findIndex((s) => s.startsWith('near') && s.includes('after')), 0);
  buildValidation();
  buildArgoLayer();
  const tabEl = $('#val-tab');
  tabEl.hidden = false;
  if (new URLSearchParams(location.search).get('tab') === 'validation') tabEl.onclick();
  buildSide(); render();
}

/* ------------------------------------------------------------------ map layer */
function buildArgoLayer() {
  const P = VAL.P, renderer = L.canvas({ padding: 0.5 });
  VAL.markers = P.lat.map((la, i) => {
    const m = L.circleMarker([la, P.lon[i]], { renderer, radius: 3, weight: 1, color: '#000', fillColor: VC.rec, fillOpacity: 0.35, opacity: 0.5, bubblingMouseEvents: false });
    m.bindTooltip(esc(`Argo float ${P.platform[i]} · ${P.time[i].replace('T', ' ')} UTC · ${P.dist[i].toFixed(0)} km from the track`));   // Leaflet puts strings in innerHTML
    m.on('click', () => { selectProfile(i); $('#val-tab').onclick(); });
    return m;
  });
  L_.argo = L.layerGroup(VAL.markers);
  S.layers.argo = true;
}

function styleArgoLayer() {
  const key = `${VS.sel}|${S.date}`;
  if (key === VS.markerKey) return;
  VS.markerKey = key;
  const today = M.dates[S.date];
  VAL.markers.forEach((m, i) => {
    const sel = i === VS.sel, now = VAL.day[i] === today;
    m.setStyle({ radius: sel ? 8 : now ? 6 : 3, weight: sel ? 2.5 : 1, color: sel ? '#fff' : '#000', fillOpacity: sel || now ? 1 : 0.35, opacity: sel || now ? 1 : 0.5 });
    if (sel || now) m.bringToFront();
  });
}

function selectProfile(i) { VS.sel = clamp(i, 0, VAL.P.n - 1); render(); }

/* ------------------------------------------------------------------ page */
function buildValidation() {
  const { meta, P } = VAL, host = $('#val');
  const key = (color, text, dash) => `<span class="vk"><i style="border-top:2px ${dash ? 'dashed' : 'solid'} ${color}"></i>${text}</span>`;
  host.innerHTML = `
    <section>
      <h3>4DMED-Sea against Argo profiles</h3>
      <p class="hint">${esc(P.n)} Argo profiles from ${VAL.floats.length} floats (${esc(P.time[0].slice(0, 10))} to ${esc(P.time[P.n - 1].slice(0, 10))}), each compared with the
      4DMED-Sea profile of the ${esc(meta.matchup || 'nearest pixel on the same day')}. Source: ${esc(meta.source)}.
      4DMED-Sea is a neural network trained on in situ profiles: the independence of these floats is not established, so the errors may be optimistic.</p>
      <div class="val-bar"><span class="lab">Profiles</span><select id="val-subset"></select></div>
      <table id="val-table"></table>
    </section>
    <section>
      <h3>Errors by depth</h3>
      <p class="hint">${key(VC.bias, 'bias (4DMED − Argo)')}${key(VC.rmse, 'RMSE')}${key(VC.std, 'standard deviation of the observations', true)}
      An RMSE above the dashed line means the reconstruction error exceeds the natural variability at that depth.</p>
      <div class="val-grid" id="val-errors"></div>
    </section>
    <section>
      <h3>Selected Argo profile</h3>
      <div class="val-bar">
        <span class="lab">Float</span><select id="val-float"></select>
        <button id="val-prev" title="Previous profile of this float">◀</button>
        <input type="range" id="val-slider" min="0" value="0">
        <button id="val-next" title="Next profile of this float">▶</button>
        <button id="val-goto" title="Show the 4DMED field of this day on the map">Show on the map</button>
      </div>
      <div id="val-info" class="info"></div>
      <p class="hint">${key(VC.obs, 'Argo')}${key(VC.rec, '4DMED-Sea')}${key(VC.obs, 'mixed-layer depth', true)} Click an Argo point on the map to select its profile.</p>
      <div class="val-grid" id="val-profiles"></div>
    </section>
    <section>
      <h3>Response to the storm: change after − before</h3>
      <p class="hint">One point per float and per period after the storm (0.5–5.5 and 5.5–10.5 days): difference with the last profile of the same float before the storm,
      in Argo (horizontal) and in the collocated 4DMED-Sea profiles (vertical). On the diagonal, the reconstruction reproduces the observed change.
      <span class="vk"><b class="vd" style="background:${VC.rec}"></b>within 200 km of the track</span><span class="vk"><b class="vd" style="background:${VC.std}"></b>farther</span>
      <span class="vk"><b class="vd ring"></b>selected float</span> Click a point to select its profile.</p>
      <div class="val-grid" id="val-scatter"></div>
    </section>`;

  const subset = $('#val-subset');
  subset.append(...meta.subsets.map((s, i) => el('option', { value: i, textContent: s, selected: i === VS.subset })));
  subset.onchange = () => { VS.subset = +subset.value; render(); };

  const fsel = $('#val-float');
  fsel.append(...VAL.floats.map((f) => {
    const idx = P.platform.map((p, i) => (p === f ? i : -1)).filter((i) => i >= 0);
    const d = Math.min(...idx.map((i) => P.dist[i]));
    return el('option', { value: f, textContent: `${f} · ${idx.length} profiles · ${d.toFixed(0)} km${idx.some((i) => P.has_chl[i]) ? ' · chlorophyll' : ''}` });
  }));
  const ofFloat = () => P.platform.map((p, i) => (p === P.platform[VS.sel] ? i : -1)).filter((i) => i >= 0);
  const step = (k) => { const idx = ofFloat(); selectProfile(idx[clamp(idx.indexOf(VS.sel) + k, 0, idx.length - 1)]); };
  fsel.onchange = () => {            // first profile of the float after the storm, or its last one
    const idx = P.platform.map((p, i) => (p === fsel.value ? i : -1)).filter((i) => i >= 0);
    selectProfile(idx.find((i) => P.lag[i] > 0) ?? idx[idx.length - 1]);
  };
  $('#val-prev').onclick = () => step(-1);
  $('#val-next').onclick = () => step(1);
  $('#val-slider').oninput = (e) => selectProfile(ofFloat()[+e.target.value]);
  $('#val-goto').onclick = () => {
    const d = M.dates.indexOf(VAL.day[VS.sel]);
    if (d >= 0) setDate(d);
    document.querySelector('#centre-tabs .tab[data-pane="map-pane"]').onclick();
    map.panTo([P.lat[VS.sel], P.lon[VS.sel]]);
  };

  const canvas = (hostId, k, move, click) => {
    const c = el('canvas', { className: 'vplot' });
    c._key = k;
    c.onmousemove = (e) => tip(e, move(c, e));
    c.onmouseleave = () => tip();
    if (click) c.onclick = (e) => click(c, e);
    $(hostId).append(c);
  };
  for (const k of Object.keys(meta.variables)) {
    canvas('#val-errors', k, depthTip);
    canvas('#val-profiles', k, depthTip);
  }
  for (const k of Object.keys(meta.responses)) {
    canvas('#val-scatter', k, (c, e) => { const j = nearestPair(c, e); return j < 0 ? '' : c._tip(j); },
      (c, e) => { const j = nearestPair(c, e); if (j >= 0) selectProfile(meta.pairs.after[j]); });
  }
}

/* ------------------------------------------------------------------ plots */
function niceTicks(lo, hi, n = 4) {
  if (lo > hi) [lo, hi] = [hi, lo];
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag, out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  return { out, digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
}
function extent(arrays, pad = 0.06, include = []) {
  let lo = Infinity, hi = -Infinity;
  for (const a of arrays) for (const v of a) if (v !== null && Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (const v of include) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!(hi > lo)) { lo = (Number.isFinite(lo) ? lo : 0) - 1; hi = lo + 2; }
  const d = (hi - lo) * pad;
  return [lo - d, hi + d];
}

/* o = {title, xr:[left,right], yr:[top,bottom], lines:[{xs,ys,color,dash,width}], points:[{x,y,color,r,ring}],
        vline, hlines:[{y,color}], diagonal, xlabel, ylabel, empty} */
function vplot(c, o) {
  const [g, w, h] = fit(c);
  if (!w) return;
  const G = { L: 40, T: 22, W: w - 40 - 12, H: h - 22 - 34 };
  const X = (v) => G.L + ((v - o.xr[0]) / (o.xr[1] - o.xr[0])) * G.W, Y = (v) => G.T + ((v - o.yr[0]) / (o.yr[1] - o.yr[0])) * G.H;
  c._p = { G, o, X, Y };
  g.font = '11px system-ui'; g.fillStyle = '#e8e8ea'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.fillText(o.title, G.L, 13);
  const tx = niceTicks(o.xr[0], o.xr[1], Math.max(2, Math.round(G.W / 60))), ty = niceTicks(o.yr[0], o.yr[1], 5);
  g.font = '10px system-ui'; g.lineWidth = 1; g.setLineDash([]);
  for (const v of tx.out) {
    g.strokeStyle = v === 0 && o.vline ? '#77777c' : '#333338'; g.beginPath(); g.moveTo(Math.round(X(v)) + 0.5, G.T); g.lineTo(Math.round(X(v)) + 0.5, G.T + G.H); g.stroke();
    g.fillStyle = '#b4b4ba'; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(v.toFixed(tx.digits), X(v), G.T + G.H + 4);
  }
  for (const v of ty.out) {
    g.strokeStyle = v === 0 && o.diagonal ? '#77777c' : '#333338'; g.beginPath(); g.moveTo(G.L, Math.round(Y(v)) + 0.5); g.lineTo(G.L + G.W, Math.round(Y(v)) + 0.5); g.stroke();
    g.fillStyle = '#b4b4ba'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(v.toFixed(ty.digits), G.L - 4, Y(v));
  }
  g.fillStyle = '#9c9ca3'; g.textAlign = 'center'; g.textBaseline = 'bottom';
  if (o.xlabel) g.fillText(o.xlabel, G.L + G.W / 2, h - 2);
  if (o.ylabel) { g.save(); g.translate(9, G.T + G.H / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(o.ylabel, 0, 0); g.restore(); }

  g.save(); g.beginPath(); g.rect(G.L, G.T, G.W, G.H); g.clip();
  if (o.diagonal) { g.strokeStyle = '#c8c8cc'; g.lineWidth = 1; g.beginPath(); g.moveTo(X(o.xr[0]), Y(o.xr[0])); g.lineTo(X(o.xr[1]), Y(o.xr[1])); g.stroke(); }
  for (const l of o.hlines || []) {
    if (!Number.isFinite(l.y)) continue;
    g.strokeStyle = l.color; g.lineWidth = 1.2; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(G.L, Y(l.y)); g.lineTo(G.L + G.W, Y(l.y)); g.stroke();
  }
  for (const l of o.lines || []) {
    g.beginPath(); let pen = false;
    for (let i = 0; i < l.xs.length; i++) {
      const x = l.xs[i];
      if (x === null || !Number.isFinite(x)) { pen = false; continue; }
      pen ? g.lineTo(X(x), Y(l.ys[i])) : g.moveTo(X(x), Y(l.ys[i])); pen = true;
    }
    g.strokeStyle = l.color; g.lineWidth = l.width || 1.6; g.setLineDash(l.dash || []); g.stroke();
  }
  g.setLineDash([]);
  for (const p of o.points || []) {
    g.beginPath(); g.arc(X(p.x), Y(p.y), p.r || 4, 0, 2 * Math.PI);
    g.fillStyle = p.color; g.fill();
    g.strokeStyle = p.ring ? '#fff' : '#000'; g.lineWidth = p.ring ? 2 : 0.8; g.stroke();
  }
  g.restore();
  g.strokeStyle = '#5a5a60'; g.lineWidth = 1; g.strokeRect(G.L + 0.5, G.T + 0.5, G.W - 1, G.H - 1);
  if (o.empty) {
    g.font = '11px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const words = o.empty.split(' '), rows = [''];
    for (const wd of words) { if (g.measureText(`${rows[rows.length - 1]} ${wd}`).width > G.W - 16) rows.push(wd); else rows[rows.length - 1] = `${rows[rows.length - 1]} ${wd}`.trim(); }
    g.fillStyle = '#222224e0'; g.fillRect(G.L + 4, G.T + 6, G.W - 8, rows.length * 15 + 8);
    g.fillStyle = '#c8c8cc'; rows.forEach((t, k) => g.fillText(t, G.L + G.W / 2, G.T + 18 + k * 15));
  }
}

function depthTip(c, e) {
  const p = c._p;
  if (!p || !p.o.tip) return '';
  const r = c.getBoundingClientRect(), y = e.clientY - r.top - p.G.T, x = e.clientX - r.left - p.G.L;
  if (x < 0 || y < 0 || x > p.G.W || y > p.G.H) return '';
  const dz = VAL.meta.depths;
  return p.o.tip(clamp(Math.round((y / p.G.H) * (dz[dz.length - 1] - dz[0])), 0, dz.length - 1));
}
function nearestPair(c, e) {
  const p = c._p;
  if (!p || !p.o.points) return -1;
  const r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  let best = 12 * 12, j = -1;
  for (const q of p.o.points) { const d = (p.X(q.x) - x) ** 2 + (p.Y(q.y) - y) ** 2; if (d < best) { best = d; j = q.j; } }
  return j;
}

/* ------------------------------------------------------------------ redraw */
function drawValidation() {
  if (!VAL) { initValidation(); return; }
  if (typeof VAL === 'string') return;
  styleArgoLayer();
  if (!$('#val-pane').classList.contains('on')) return;
  const { meta, P } = VAL, dz = meta.depths, yr = [dz[0], dz[dz.length - 1]], i = VS.sel;
  const num = (x, d) => (x === null || !Number.isFinite(x) ? '–' : x.toFixed(d)), sgn = (x, d) => (x === null || !Number.isFinite(x) ? '–' : (x > 0 ? '+' : '') + x.toFixed(d));

  // summary table and errors by depth of the chosen subset
  const st = meta.stats[meta.subsets[VS.subset]];
  const row = (label, units, s, d) => `<tr><td>${esc(label)}</td><td>${esc(units)}</td><td>${esc(s.n_profiles)}</td><td>${sgn(s.bias, d)}</td><td>${num(s.rmse, d)}</td><td>${num(s.r, 2)}</td></tr>`;
  $('#val-table').innerHTML = '<tr><th>Variable (3–150 m)</th><th>Units</th><th>Profiles</th><th>Bias (4DMED − Argo)</th><th>RMSE</th><th>Correlation</th></tr>' +
    Object.entries(meta.variables).map(([k, v]) => row(v.label, v.units, st[k], v.digits)).join('') + row('Mixed-layer depth', 'm', st.mld, 1);
  for (const c of $('#val-errors').children) {
    const k = c._key, v = meta.variables[k], s = st[k];
    vplot(c, {
      title: `${v.label} (${v.units}) · ${s.n_profiles} profiles`, xr: extent([s.bias_z, s.rmse_z, s.std_obs_z], 0.06, [0]), yr, vline: true, ylabel: 'depth (m)',
      empty: s.n_profiles ? '' : 'no profile in this selection',
      lines: [{ xs: s.std_obs_z, ys: dz, color: VC.std, dash: [4, 3], width: 1.2 }, { xs: s.bias_z, ys: dz, color: VC.bias }, { xs: s.rmse_z, ys: dz, color: VC.rmse }],
      tip: (j) => `${dz[j]} m · bias ${sgn(s.bias_z[j], v.digits)} · RMSE ${num(s.rmse_z[j], v.digits)} · obs. std ${num(s.std_obs_z[j], v.digits)} ${v.units}`,
    });
  }

  // selected profile
  const idx = P.platform.map((p, j) => (p === P.platform[i] ? j : -1)).filter((j) => j >= 0);
  $('#val-float').value = P.platform[i];
  $('#val-slider').max = idx.length - 1; $('#val-slider').value = idx.indexOf(i);
  $('#val-goto').disabled = !M.dates.includes(VAL.day[i]);
  $('#val-goto').title = $('#val-goto').disabled ? 'This day is outside the dates of the dashboard' : 'Show the 4DMED field of this day on the map';
  $('#val-info').innerHTML = `<b>Float ${esc(P.platform[i])}</b> · cycle ${esc(P.cycle[i])} · profile ${idx.indexOf(i) + 1}/${idx.length} · ${esc(P.time[i].replace('T', ' '))} UTC · ${P.lat[i].toFixed(3)}°N ${P.lon[i].toFixed(3)}°E<br>` +
    `${P.dist[i].toFixed(0)} km from the track · ${Math.abs(P.lag[i]).toFixed(1)} days ${P.lag[i] < 0 ? 'before' : 'after'} the closest approach of the storm centre · ` +
    `mixed-layer depth: Argo ${num(P.mld_obs[i], 0)} m, 4DMED-Sea ${num(P.mld_4dmed[i], 0)} m`;
  for (const c of $('#val-profiles').children) {
    const k = c._key, v = meta.variables[k], a = VAL.field(`${k}_obs`, i), b = VAL.field(`${k}_4dmed`, i);
    const has = a.some(Number.isFinite), mld = k === 'temperature' || k === 'density';
    vplot(c, {
      title: `${v.label} (${v.units})`, xr: extent(has ? [a, b] : [b]), yr, ylabel: 'depth (m)',
      empty: has ? '' : `no Argo ${v.label.toLowerCase()} for this profile`,
      hlines: mld ? [{ y: P.mld_obs[i], color: VC.obs }, { y: P.mld_4dmed[i], color: VC.rec }] : [],
      lines: [{ xs: b, ys: dz, color: VC.rec }, { xs: a, ys: dz, color: VC.obs }],
      tip: (j) => `${dz[j]} m · Argo ${num(a[j], v.digits)} · 4DMED ${num(b[j], v.digits)} · difference ${sgn(b[j] - a[j], v.digits)} ${v.units}`,
    });
  }

  // response to the storm
  const R = meta.pairs;
  for (const c of $('#val-scatter').children) {
    const k = c._key, v = meta.responses[k], xo = R[`${k}_obs`], xm = R[`${k}_4dmed`], points = [];
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let j = 0; j < R.n; j++) {
      if (xo[j] === null || xm[j] === null) continue;
      const mine = R.platform[j] === P.platform[i];
      points.push({ j, x: xo[j], y: xm[j], color: R.dist[j] <= 200 ? VC.rec : VC.std, ring: mine, r: mine ? 6 : 4 });
      n++; sx += xo[j]; sy += xm[j]; sxx += xo[j] ** 2; syy += xm[j] ** 2; sxy += xo[j] * xm[j];
    }
    points.sort((p, q) => p.ring - q.ring);
    const r = (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx ** 2) * (n * syy - sy ** 2)), rng = extent([xo, xm], 0.08, [0]);
    vplot(c, {
      title: `${v.label} (${v.units}) · r ${num(r, 2)} · n ${n}`, xr: rng, yr: [rng[1], rng[0]], diagonal: true, vline: true, points,
      xlabel: 'Argo', ylabel: '4DMED-Sea',
    });
    c._tip = (j) => `float ${R.platform[j]} · ${R.dist[j].toFixed(0)} km · ${R.lag_before[j].toFixed(1)} → +${R.lag_after[j].toFixed(1)} d · Argo ${sgn(xo[j], 2)} · 4DMED ${sgn(xm[j], 2)} ${v.units}`;
  }
}
