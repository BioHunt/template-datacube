/* 3D view of the datacube: all the exported depth levels as horizontal layers and the along-track
   vertical section as a curtain, for the variable shown on the map. Uses the globals of app.js
   (S, M, T, V, paint, mapOf, alongOf, ...) and is redrawn by its render loop. */
'use strict';

let G3 = null;                 // null | 'loading' | 'failed' | scene objects
const C3 = { slice: true, sliceIdx: 0, sliceKey: '', az: -0.55, el: 0.5, dist: 4.2, exag: 0.9, mode: 'date', layers: [], curtain: true, land: true, alpha: 1, key: '' };

async function init3D() {
  G3 = 'loading';
  let THREE;
  try {
    THREE = await import('./vendor/three.module.min.js');
  } catch (e) {
    G3 = 'failed'; console.error(e);
    $('#cube').textContent = 'Could not load vendor/three.module.min.js';
    return;
  }
  const host = $('#cube');
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setClearColor(0x101012);
  host.append(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
  const world = new THREE.Group();          // y runs from +0.5 (surface) to -0.5 (deepest level); scaled by C3.exag
  scene.add(world);

  // horizontal scale: 1 unit = half the latitude extent; longitudes shrunk by cos(lat)
  const latC = (T.N + T.Sth) / 2, lonC = (T.E + T.W) / 2, half = (T.N - T.Sth) / 2, k = Math.cos((latC * Math.PI) / 180);
  const X = (lon) => ((lon - lonC) * k) / half, Z = (lat) => -(lat - latC) / half;
  const dz = M.along.depths, zmax = dz[dz.length - 1] + 0.5;
  const Y = (depth) => 0.5 - depth / zmax;
  const ax = X(T.E), az = 1;

  const texture = (nx, ny) => {
    const t = new THREE.DataTexture(new Uint8Array(nx * ny * 4), nx, ny);
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const material = (map) => new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.5 });

  // layers: one quad per depth slot, texture row 0 = northern edge
  const layers = M.map.depths.map(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-ax, 0, -az, ax, 0, -az, -ax, 0, az, ax, 0, az], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    g.setIndex([0, 2, 1, 1, 2, 3]);
    const tex = texture(M.map.nlon, M.map.nlat), mesh = new THREE.Mesh(g, material(tex));
    world.add(mesh);
    return { mesh, tex };
  });

  // movable slice: one more quad, at any depth of the full cube (only if export_cube.py has been run)
  const stex = texture(M.map.nlon, M.map.nlat), slice = new THREE.Mesh(layers[0].mesh.geometry.clone(), material(stex));
  slice.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-ax, -az], [ax, -az], [ax, az], [-ax, az]].map(([x, z]) => new THREE.Vector3(x, 0, z))),
    new THREE.LineBasicMaterial({ color: 0xffffff })));
  slice.material.polygonOffset = true; slice.material.polygonOffsetFactor = -1; slice.material.polygonOffsetUnits = -2;   // wins over a fixed layer at the same depth
  slice.visible = false;
  world.add(slice);
  if (M.cube) {
    const cd = M.cube.depths, sl = $('#cube-slice');
    C3.sliceIdx = cd.reduce((b, d, i) => (Math.abs(d - 40) < Math.abs(cd[b] - 40) ? i : b), 0);
    sl.max = cd.length - 1; sl.value = C3.sliceIdx;
    sl.oninput = () => { C3.sliceIdx = +sl.value; render(); };
    $('#cube-slice-row').hidden = false;
    $('#cube-slice-on input').onchange = (e) => { C3.slice = e.target.checked; render(); };
  }

  // vertical slices of the full cube: one west-east plane at a chosen latitude, one south-north plane at a chosen longitude
  const cuts = [];
  if (M.cube) {
    const cd = M.cube.depths, mp = M.map, hz = cd.length > 1 ? (cd[1] - cd[0]) / 2 : 0.5;
    const top = Y(cd[0] - hz), bot = Y(cd[cd.length - 1] + hz);
    const nearest = (n, f, v) => { let b = 0; for (let i = 1; i < n; i++) if (Math.abs(f(i) - v) < Math.abs(f(b) - v)) b = i; return b; };
    const make = (name, n, corners, value, text) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(corners.flat(), 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
      g.setIndex([0, 2, 1, 1, 2, 3]);
      const tex = texture(n.across, cd.length), mesh = new THREE.Mesh(g, material(tex));
      mesh.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([0, 1, 3, 2].map((i) => new THREE.Vector3(...corners[i]))), new THREE.LineBasicMaterial({ color: 0xffffff })));
      mesh.visible = false; world.add(mesh);
      const row = $(`#cube-${name}-row`), [cb, sl] = row.querySelectorAll('input');
      const cut = { name, mesh, tex, on: true, idx: nearest(n.along, value, n.start), key: '', n: n.across, value, text, out: row.querySelector('b') };
      sl.max = n.along - 1; sl.value = cut.idx; row.hidden = false;
      sl.oninput = () => { cut.idx = +sl.value; render(); };
      cb.onchange = () => { cut.on = cb.checked; render(); };
      cuts.push(cut);
    };
    // texture column 0 is the western end (latitude slice) or the northern end (longitude slice); row 0 is the shallowest depth
    make('lat', { across: mp.nlon, along: mp.nlat, start: M.along.lat[S.pixel] }, [[-ax, top, 0], [ax, top, 0], [-ax, bot, 0], [ax, bot, 0]],
      (j) => mp.lat0 + j * mp.dlat, (v) => `${v.toFixed(2)}°N`);
    make('lon', { across: mp.nlat, along: mp.nlon, start: M.along.lon[S.pixel] }, [[0, top, -az], [0, top, az], [0, bot, -az], [0, bot, az]],
      (i) => mp.lon0 + i * mp.dlon, (v) => `${v.toFixed(2)}°E`);
  }

  // land at the surface, for geographic context (filled once the first map is loaded)
  const lg = layers[0].mesh.geometry.clone(), ltex = texture(M.map.nlon, M.map.nlat), land = new THREE.Mesh(lg, material(ltex));
  land.position.y = 0.5;
  world.add(land);

  // curtain: one column per track pixel, from the first to the last depth
  const np = M.along.npix, pos = [], uv = [], idx = [];
  for (let p = 0; p < np; p++) {
    const x = X(M.along.lon[p]), z = Z(M.along.lat[p]), u = (p + 0.5) / np;
    pos.push(x, Y(dz[0] - 0.5), z, x, Y(zmax), z);
    uv.push(u, 0, u, 1);
    if (p) idx.push(2 * p - 2, 2 * p - 1, 2 * p, 2 * p, 2 * p - 1, 2 * p + 1);
  }
  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  cg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  cg.setIndex(idx);
  const ctex = texture(np, dz.length), curtain = new THREE.Mesh(cg, material(ctex));
  curtain.material.polygonOffset = true; curtain.material.polygonOffsetFactor = 1; curtain.material.polygonOffsetUnits = 2;   // lines drawn on it stay in front
  world.add(curtain);

  // what the 2D sections draw over the data, here on the curtain: mixed-layer depth, deep chlorophyll maximum,
  // the storm position and the pixels crossed on the selected date
  const curve = (opacity) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((np - 1) * 6), 3));
    const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: opacity < 1, opacity }));
    l.frustumCulled = false; world.add(l);
    return l;
  };
  const mld = curve(1), dcm = curve(0.85);
  const post = (color, dashed) => {
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, Y(dz[0] - 0.5), 0), new THREE.Vector3(0, Y(zmax), 0)]);
    const l = new THREE.Line(g, dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.035, gapSize: 0.025 }) : new THREE.LineBasicMaterial({ color }));
    l.computeLineDistances(); world.add(l);
    return l;
  };
  const secStorm = post(C.date, false), dayA = post(C.date, true), dayB = post(C.date, true);

  // frame, track, storm and selected-pixel markers
  world.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2 * ax, 1, 2 * az)), new THREE.LineBasicMaterial({ color: 0x6a6a72 })));
  const line = (pts, color) => new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color }));
  const track = line(M.track.lon.map((lon, i) => new THREE.Vector3(X(lon), 0.503, Z(M.track.lat[i]))), C.track);
  world.add(track);
  const pole = (color) => line([new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(0, -0.5, 0)], color);
  const stormPole = pole('#ffffff'), pixelPole = pole(C.pixel);
  world.add(stormPole, pixelPole);
  const ball = (color, r) => new THREE.Mesh(new THREE.SphereGeometry(r, 20, 12), new THREE.MeshBasicMaterial({ color }));
  const stormBall = ball(C.track, 0.03), pixelBall = ball(C.pixel, 0.022);
  scene.add(stormBall, pixelBall);

  // text labels are HTML elements laid over the canvas, placed each frame by placeLabels()
  const overlay = el('div', { className: 'cube-labels' });
  host.append(overlay);
  const label = (text, cls = '') => { const d = el('div', { className: `cube-label ${cls}`, textContent: text }); overlay.append(d); return d; };
  const deg = (v, h) => `${v.toFixed(1)}°${h}`;
  const labels = {
    north: label('N', 'strong'), bottom: label(`${dz[dz.length - 1]} m`),
    lonW: label(deg(T.W, 'E'), 'geo'), lonE: label(deg(T.E, 'E'), 'geo'), latS: label(deg(T.Sth, 'N'), 'geo'), latN: label(deg(T.N, 'N'), 'geo'),
    depth: M.map.depths.map((d) => label(`${d} m`, 'strong')),
  };

  // orbit: drag to rotate, wheel to zoom, click on the curtain to select a pixel
  const dom = renderer.domElement, ray = new THREE.Raycaster();
  let drag = null;
  dom.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: false }; dom.setPointerCapture(e.pointerId); });
  dom.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    C3.az -= dx * 0.008; C3.el = clamp(C3.el + dy * 0.008, 0.03, 1.55);
    drag.x = e.clientX; drag.y = e.clientY;
    render();
  });
  dom.addEventListener('pointerup', (e) => {
    const wasClick = drag && !drag.moved;
    drag = null;
    if (!wasClick || !curtain.visible) return;
    const r = dom.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const h = ray.intersectObject(curtain)[0];
    if (h && h.uv) setPixel(Math.floor(h.uv.x * np));
  });
  dom.addEventListener('wheel', (e) => { e.preventDefault(); C3.dist = clamp(C3.dist * Math.exp(e.deltaY * 0.001), 1.5, 12); render(); }, { passive: false });

  // controls
  document.querySelectorAll('#cube-mode button').forEach((b) => {
    b.onclick = () => { C3.mode = b.dataset.v; document.querySelectorAll('#cube-mode button').forEach((x) => x.classList.toggle('on', x === b)); render(); };
  });
  $('#cube-exag').oninput = (e) => { C3.exag = e.target.value / 100; render(); };
  $('#cube-alpha').oninput = (e) => { C3.alpha = e.target.value / 100; render(); };

  G3 = { THREE, renderer, scene, camera, world, slice, stex, cuts, layers, curtain, ctex, mld, dcm, secStorm, dayA, dayB, curvesKey: '', land, ltex, labels, stormPole, pixelPole, stormBall, pixelBall, X, Y, Z, ax, az,
    togglesKey: '' };
  render();
}

function draw3D() {
  if (!$('#cube-pane').classList.contains('on') || G3 === 'loading' || G3 === 'failed') return;
  if (!G3) { init3D(); return; }
  const g = G3, key = S.active, m = M.map, A = M.along;

  // one toggle per layer
  if (!g.togglesKey) {
    g.togglesKey = 'built';
    C3.layers = m.depths.map(() => true);
    const host = $('#cube-toggles'); host.replaceChildren();
    const sel = $('#cube-var');
    sel.replaceChildren(...Object.entries(V).map(([k, v]) => el('option', { value: k, textContent: v.label })));
    sel.onchange = () => { S.active = sel.value; buildSide(); render(); };
    const add = (text, checked, fn) => {
      const cb = el('input', { type: 'checkbox', checked });
      cb.onchange = () => { fn(cb.checked); render(); };
      host.append(el('label', {}, cb, text));
    };
    add('Section', C3.curtain, (v) => { C3.curtain = v; });
    add('Land', C3.land, (v) => { C3.land = v; });
    m.depths.forEach((d, i) => add(`${d} m`, C3.layers[i], (v) => { C3.layers[i] = v; }));
  }

  if ($('#cube-var').value !== key) $('#cube-var').value = key;

  // textures: only when what they show has changed
  const state = [key, S.date, S.anomaly, S.box, C3.mode].join('|');
  const Am = mapOf(key), D = alongOf(key);
  if (state !== C3.key && Am && D) {
    C3.key = state;
    const per = m.nlat * m.nlon, row = (j) => (m.nlat - 1 - j) * m.nlon;
    g.layers.forEach((L, slot) => {
      const o = (S.date * m.depths.length + slot) * per, o0 = slot * per;
      paint(m.nlon, m.nlat, key, (i, j) => Am[o + row(j) + i], (i, j) => Am[o0 + row(j) + i], 0);
      L.tex.image.data.set(paint.last.data); L.tex.needsUpdate = true;
    });
    const np = A.npix, nz = A.depths.length, pz = nz * np, pd = A.passage_day, o = S.date * pz;
    paint(np, nz, key, C3.mode === 'date' ? (i, j) => D[o + j * np + i] : (i, j) => (pd[i] < 0 ? NODATA : D[pd[i] * pz + j * np + i]), (i, j) => D[j * np + i], 0);
    g.ctex.image.data.set(paint.last.data); g.ctex.needsUpdate = true;
  }
  if (Am && !g.landDone) {            // land = cells with no data in the shallowest level
    g.landDone = true;
    const u = new Uint32Array(g.ltex.image.data.buffer);
    for (let j = 0; j < m.nlat; j++) for (let i = 0; i < m.nlon; i++) u[j * m.nlon + i] = Am[(m.nlat - 1 - j) * m.nlon + i] > M.levels ? 0xff55524f : 0;
    g.ltex.needsUpdate = true;
  }
  g.land.visible = !!g.landDone && C3.land;
  const ready = C3.key !== '';
  g.layers.forEach((L, slot) => { L.mesh.visible = ready && C3.layers[slot]; L.mesh.position.y = g.Y(m.depths[slot]);
    const mt = L.mesh.material, tr = C3.alpha < 1;
    if (mt.transparent !== tr) { mt.transparent = tr; mt.depthWrite = !tr; mt.needsUpdate = true; }
    mt.opacity = C3.alpha; });
  g.curtain.visible = ready && C3.curtain;

  // movable slice, from the full-depth cube of the selected date
  if (M.cube && C3.slice) {
    const k = C3.sliceIdx, per = m.nlat * m.nlon, Q = cubeOf(key, S.date), Q0 = S.anomaly ? cubeOf(key, 0) : Q;
    const skey = [key, S.date, S.anomaly, k].join('|');
    if (Q && Q0 && skey !== C3.sliceKey) {
      C3.sliceKey = skey;
      const o = k * per, row = (j) => (m.nlat - 1 - j) * m.nlon;
      paint(m.nlon, m.nlat, key, (i, j) => Q[o + row(j) + i], (i, j) => Q0[o + row(j) + i], 0);
      g.stex.image.data.set(paint.last.data); g.stex.needsUpdate = true;
    }
    g.slice.position.y = g.Y(M.cube.depths[k]);
    g.slice.visible = C3.sliceKey.startsWith(`${key}|`);
    const stale = C3.sliceKey !== skey;              // still loading: the texture shown is the previous one
    $('#cube-slice-val').textContent = `${M.cube.depths[k]} m${stale ? ' …' : ''}`;
  } else g.slice.visible = false;

  // vertical slices, from the same full-depth cube
  for (const c of g.cuts) {
    if (!c.on) { c.mesh.visible = false; continue; }
    const per = m.nlat * m.nlon, Q = cubeOf(key, S.date), Q0 = S.anomaly ? cubeOf(key, 0) : Q, k = c.idx;
    const ckey2 = [key, S.date, S.anomaly, k].join('|');
    if (Q && Q0 && ckey2 !== c.key) {
      c.key = ckey2;
      const at = c.name === 'lat' ? (i, j) => j * per + k * m.nlon + i : (i, j) => j * per + (m.nlat - 1 - i) * m.nlon + k;
      paint(c.n, M.cube.depths.length, key, (i, j) => Q[at(i, j)], (i, j) => Q0[at(i, j)], 0);
      c.tex.image.data.set(paint.last.data); c.tex.needsUpdate = true;
    }
    const v = c.value(k);
    if (c.name === 'lat') c.mesh.position.z = g.Z(v); else c.mesh.position.x = g.X(v);
    c.mesh.visible = c.key.startsWith(`${key}|`);
    c.out.textContent = `${c.text(v)}${c.key !== ckey2 ? ' …' : ''}`;
  }

  // overlays of the section
  const diag = get(`diag_b${A.boxes[S.box]}`), nt = M.dates.length, npx = A.npix, pdy = A.passage_day;
  const ckey = [key, S.date, S.anomaly, S.box, C3.mode, !!diag].join('|');
  if (ckey !== g.curvesKey) {
    g.curvesKey = ckey;
    const tOf = C3.mode === 'date' ? () => S.date : (i) => pdy[i];
    const fill = (line, off, on, dotted) => {
      const a = line.geometry.attributes.position.array; let n = 0;
      if (on) for (let i = 0; i < npx - 1; i++) {
        if (dotted && i % 2) continue;
        const t0 = tOf(i), t1 = tOf(i + 1);
        if (t0 < 0 || t1 < 0) continue;
        const d0 = diag[off + t0 * npx + i], d1 = diag[off + t1 * npx + i + 1];
        if (!Number.isFinite(d0) || !Number.isFinite(d1)) continue;
        a[n++] = g.X(A.lon[i]); a[n++] = g.Y(d0); a[n++] = g.Z(A.lat[i]);
        a[n++] = g.X(A.lon[i + 1]); a[n++] = g.Y(d1); a[n++] = g.Z(A.lat[i + 1]);
      }
      line.geometry.setDrawRange(0, n / 3); line.geometry.attributes.position.needsUpdate = true;
      line._n = n;
    };
    const on = !!diag && !S.anomaly;
    fill(g.mld, 0, on, false);
    fill(g.dcm, nt * npx, on && key === 'chlorophyll', true);
  }
  const sec = g.curtain.visible, at = (line, p) => line.position.set(g.X(A.lon[p]), 0, g.Z(A.lat[p]));
  g.mld.visible = sec && g.mld._n > 0; g.dcm.visible = sec && g.dcm._n > 0;
  let d0 = -1, d1 = -1; pdy.forEach((d, p) => { if (d === S.date) { if (d0 < 0) d0 = p; d1 = p; } });
  g.dayA.visible = g.dayB.visible = sec && d0 >= 0;
  if (d0 >= 0) { at(g.dayA, d0); at(g.dayB, d1); }
  g.secStorm.visible = sec && S.layers.storm; at(g.secStorm, stormPixel());

  // markers
  const e = C3.exag;
  g.world.scale.y = e;
  const sx = g.X(M.track.lon[S.track]), sz = g.Z(M.track.lat[S.track]);
  g.stormPole.position.set(sx, 0, sz); g.stormBall.position.set(sx, 0.5 * e, sz);
  const px = g.X(A.lon[S.pixel]), pz2 = g.Z(A.lat[S.pixel]);
  g.pixelPole.position.set(px, 0, pz2); g.pixelBall.position.set(px, 0.5 * e, pz2);
  g.stormPole.visible = g.stormBall.visible = S.layers.storm;
  g.pixelPole.visible = g.pixelBall.visible = S.layers.pixel;

  // camera and size
  const host = $('#cube'), w = host.clientWidth, h = host.clientHeight;
  if (!w || !h) return;
  const size = g.renderer.getSize(new g.THREE.Vector2());
  if (size.x !== w || size.y !== h) g.renderer.setSize(w, h, false);
  g.camera.aspect = w / h; g.camera.updateProjectionMatrix();
  const c = Math.cos(C3.el);
  g.camera.position.set(C3.dist * c * Math.sin(C3.az), C3.dist * Math.sin(C3.el), C3.dist * c * Math.cos(C3.az));
  g.camera.lookAt(0, 0, 0);
  g.camera.updateMatrixWorld();
  placeLabels(g, w, h);
  g.renderer.render(g.scene, g.camera);

  $('#cube-legend-title').textContent = `${titleOf(key)} · ${C3.mode === 'date' ? M.dates[S.date] : `layers ${M.dates[S.date]}, section on passage day`} · ${A.box_npix[S.box]} px`;
  colourbarH($('#cube-legend-bar'), key);
}

/* Put each label next to its anchor on screen, on the side of the cube facing the camera,
   and hide the ones that would overlap a label placed before them. */
function placeLabels(g, w, h) {
  const { ax, az, labels: Lb, camera } = g, e = C3.exag, top = 0.5 * e, m = M.map;
  const v = new g.THREE.Vector3(), screen = (x, y, z) => { v.set(x, y, z).project(camera); return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h, v.z]; };
  const xs = camera.position.x >= 0 ? 1 : -1, zs = camera.position.z >= 0 ? 1 : -1;      // edges nearest the camera
  // depths go beside the vertical edge that is leftmost on screen, so they never sit on the data
  let edge = null;
  for (const cx of [-ax, ax]) for (const cz of [-az, az]) { const sx = screen(cx, 0, cz)[0]; if (!edge || sx < edge[2]) edge = [cx, cz, sx]; }
  const items = [];                      // in order of priority
  const order = m.depths.map((_, i) => i).sort((a, b) => Math.abs(a - (m.depths.length - 1) / 2) < Math.abs(b - (m.depths.length - 1) / 2) ? 1 : -1);
  for (const i of order) items.push([Lb.depth[i], edge[0], g.Y(m.depths[i]) * e, edge[1], 'right', C3.layers[i]]);
  items.push([Lb.bottom, edge[0], -top, edge[1], 'right', true]);
  items.push([Lb.north, 0, top, -az - 0.12, 'center', true]);
  items.push([Lb.lonW, -ax, top, zs * (az + 0.14), 'center', true], [Lb.lonE, ax, top, zs * (az + 0.14), 'center', true]);
  items.push([Lb.latS, xs * (ax + 0.2), top, az, 'center', true], [Lb.latN, xs * (ax + 0.2), top, -az, 'center', true]);
  const placed = [];
  for (const [d, x, y, z, align, show] of items) {
    const [px, py, pz] = screen(x, y, z), bw = d.offsetWidth, bh = d.offsetHeight;
    const x0 = align === 'right' ? px - bw - 8 : px - bw / 2, y0 = py - bh / 2;
    const clash = !show || pz > 1 || placed.some((r) => x0 < r[2] + 4 && x0 + bw > r[0] - 4 && y0 < r[3] + 1 && y0 + bh > r[1] - 1);
    d.style.visibility = clash ? 'hidden' : 'visible';
    if (clash) continue;
    d.style.transform = `translate(${Math.round(x0)}px,${Math.round(y0)}px)`;
    placed.push([x0, y0, x0 + bw, y0 + bh]);
  }
}
