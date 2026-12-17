/* 3D view of the cube, for the variable shown on the map. The vertical axis is the levels at the
   selected time step, or the time steps at the selected level (a space-time cube): a few of them as
   stacked layers, one horizontal slice at the selected level (or time step), and two vertical slices
   (west-east and south-north) through the selected point. Uses the globals of app.js (S, M, T, V,
   paint, slab, ...) and is redrawn by its render loop. */
'use strict';

let G3 = null;                 // null | 'loading' | 'failed' | scene objects
const C3 = { az: -0.55, el: 0.5, dist: 4.2, exag: 0.9, alpha: 1, land: true, hslice: true, cutLat: true, cutLon: true, on: [], li: [], built: '' };
const N_LAYERS = 6;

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
  const world = new THREE.Group();          // y runs from +0.5 (top of the vertical axis) to -0.5; scaled by C3.exag
  scene.add(world);

  // horizontal scale: the longer side spans 2 units; longitudes shrunk by cos(lat)
  const latC = (T.N + T.Sth) / 2, lonC = (T.E + T.W) / 2, k = Math.cos((latC * Math.PI) / 180);
  const half = Math.max((T.N - T.Sth) / 2, ((T.E - T.W) * k) / 2);
  const X = (lon) => ((lon - lonC) * k) / half, Z = (lat) => -(lat - latC) / half;
  const ax = X(T.E), az = (T.N - T.Sth) / 2 / half;

  const texture = (nx, ny) => {
    const t = new THREE.DataTexture(new Uint8Array(nx * ny * 4), nx, ny);
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const material = (map) => new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.5 });
  const quad = (corners) => {             // uv (0,0) on the first corner = first row and column of the texture
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(corners.flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    g.setIndex([0, 2, 1, 1, 2, 3]);
    return g;
  };
  const frame = (corners) => new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([0, 1, 3, 2].map((i) => new THREE.Vector3(...corners[i]))),
    new THREE.LineBasicMaterial({ color: 0xffffff }));

  // horizontal planes: texture row 0 = northern edge
  const hCorners = [[-ax, 0, -az], [ax, 0, -az], [-ax, 0, az], [ax, 0, az]];
  const plane = (withFrame) => {
    const tex = texture(NX, NY), mesh = new THREE.Mesh(quad(hCorners), material(tex));
    if (withFrame) mesh.add(frame(hCorners));
    world.add(mesh);
    return { mesh, tex };
  };
  const layers = Array.from({ length: N_LAYERS }, () => plane(false));
  const hs = plane(true);                 // slice at the selected level / time step: wins over a layer at the same height
  hs.mesh.material.polygonOffset = true; hs.mesh.material.polygonOffsetFactor = -1; hs.mesh.material.polygonOffsetUnits = -2;

  // vertical slices: texture row 0 = top of the vertical axis; column 0 = west end (W-E) or north end (S-N)
  const vCut = (corners, along) => {
    const tex = texture(along, 1), mesh = new THREE.Mesh(quad(corners), material(tex));
    mesh.add(frame(corners));
    world.add(mesh);
    return { mesh, tex, along, rows: 1 };
  };
  const cutLat = vCut([[-ax, 0.5, 0], [ax, 0.5, 0], [-ax, -0.5, 0], [ax, -0.5, 0]], NX);
  const cutLon = vCut([[0, 0.5, -az], [0, 0.5, az], [0, -0.5, -az], [0, -0.5, az]], NY);

  // cells without data at the top, for geographic context (filled once the data are loaded)
  const ltex = texture(NX, NY), land = new THREE.Mesh(quad(hCorners), material(ltex));
  land.position.y = 0.5;
  world.add(land);

  // frame, paths, point and positions along the paths
  world.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2 * ax, 1, 2 * az)), new THREE.LineBasicMaterial({ color: 0x6a6a72 })));
  const line = (pts, color) => new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color }));
  for (const p of M.paths) {
    const l = line(p.lon.map((lon, i) => new THREE.Vector3(X(lon), 0.503, Z(p.lat[i]))), C.path);
    l.userData.path = true;
    world.add(l);
  }
  const pointPole = line([new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(0, -0.5, 0)], C.point);
  world.add(pointPole);
  const ball = (color, r) => new THREE.Mesh(new THREE.SphereGeometry(r, 20, 12), new THREE.MeshBasicMaterial({ color }));
  const pointBall = ball(C.point, 0.022), posBalls = M.paths.map(() => ball(C.path, 0.03));
  scene.add(pointBall, ...posBalls);

  // text labels are HTML elements laid over the canvas, placed each frame by placeLabels()
  const overlay = el('div', { className: 'cube-labels' });
  host.append(overlay);
  const label = (text, cls = '') => { const d = el('div', { className: `cube-label ${cls}`, textContent: text }); overlay.append(d); return d; };
  const labels = {
    north: label('N', 'strong'), top: label(''), bottom: label(''), cur: label('', 'strong cur'),
    lonW: label(fmtLon(T.W, 1), 'geo'), lonE: label(fmtLon(T.E, 1), 'geo'), latS: label(fmtLat(T.Sth, 1), 'geo'), latN: label(fmtLat(T.N, 1), 'geo'),
    layer: layers.map(() => label('', 'strong')),
  };

  // orbit: drag to rotate, wheel to zoom, click a plane to select a point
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
    if (!wasClick) return;
    const r = dom.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const targets = [hs.mesh, ...layers.map((l) => l.mesh), cutLat.mesh, cutLon.mesh].filter((m) => m.visible);
    const h = ray.intersectObjects(targets, false)[0];
    if (!h || !h.uv) return;
    const s = slab(S.active), u = clamp(h.uv.x, 0, 0.9999), v = clamp(h.uv.y, 0, 0.9999);
    if (h.object === cutLat.mesh) { S.pi = Math.floor(u * NX); s.set(Math.floor(v * s.n)); }
    else if (h.object === cutLon.mesh) { S.pj = NY - 1 - Math.floor(u * NY); s.set(Math.floor(v * s.n)); }
    else setPoint(Math.floor(u * NX), NY - 1 - Math.floor(v * NY));
  });
  dom.addEventListener('wheel', (e) => { e.preventDefault(); C3.dist = clamp(C3.dist * Math.exp(e.deltaY * 0.001), 1.5, 12); render(); }, { passive: false });

  // controls
  $('#cube-exag').oninput = (e) => { C3.exag = e.target.value / 100; render(); };
  $('#cube-alpha').oninput = (e) => { C3.alpha = e.target.value / 100; render(); };
  const row = (id) => { const r = $(id); return { cb: r.querySelector('input[type=checkbox]'), sl: r.querySelector('input[type=range]'), out: r.querySelector('b') }; };
  const rLat = row('#cube-lat-row'), rLon = row('#cube-lon-row'), rH = row('#cube-h-row');
  rLat.sl.max = NY - 1; rLon.sl.max = NX - 1;
  rLat.cb.onchange = () => { C3.cutLat = rLat.cb.checked; render(); };
  rLon.cb.onchange = () => { C3.cutLon = rLon.cb.checked; render(); };
  rH.cb.onchange = () => { C3.hslice = rH.cb.checked; render(); };
  rLat.sl.oninput = () => setPoint(S.pi, +rLat.sl.value);
  rLon.sl.oninput = () => setPoint(+rLon.sl.value, S.pj);
  rH.sl.oninput = () => slab(S.active).set(+rH.sl.value);
  const sel = $('#cube-var');
  sel.replaceChildren(...Object.entries(V).map(([key, v]) => el('option', { value: key, textContent: v.label })));
  sel.onchange = () => { S.active = sel.value; buildSide(); render(); };
  const both = NZ > 1 && NT > 1;
  $('#cube-vax').hidden = !both; $('#cube-vax-lab').hidden = !both;

  G3 = { THREE, renderer, scene, camera, world, layers, hs, cutLat, cutLon, land, ltex, texture, labels, pointPole, pointBall, posBalls,
    rLat, rLon, rH, X, Z, ax, az, keys: {} };
  render();
}

/* (re)build what depends on the vertical axis: the layer toggles and the height of the vertical slices */
function build3DAxis(g, s) {
  C3.built = `${S.vax}|${s.n}`;
  C3.li = evenly(s.n, N_LAYERS);
  C3.on = C3.li.map(() => false);                       // the slices first: opaque layers would hide them
  for (const cut of [g.cutLat, g.cutLon]) {
    if (cut.rows !== s.n) {
      cut.mesh.material.map.dispose();
      cut.tex = g.texture(cut.along, s.n); cut.rows = s.n;
      cut.mesh.material.map = cut.tex; cut.mesh.material.needsUpdate = true;
    }
  }
  g.keys = {};
  const host = $('#cube-toggles'); host.replaceChildren();
  const add = (text, checked, fn) => {
    const cb = el('input', { type: 'checkbox', checked });
    cb.onchange = () => { fn(cb.checked); render(); };
    host.append(el('label', {}, cb, text));
  };
  add('No-data mask', C3.land, (v) => { C3.land = v; });
  C3.li.forEach((v, i) => add(s.short(v) || s.label(v), C3.on[i], (x) => { C3.on[i] = x; }));
  $('#cube-h-name').textContent = S.vax === 'z' ? `${M.z ? M.z.label : 'Level'} slice` : 'Time slice';
  g.rH.sl.max = s.n - 1;
  g.labels.top.textContent = s.label(0);
  g.labels.bottom.textContent = s.label(s.n - 1);
}

function draw3D() {
  if (!$('#cube-pane').classList.contains('on') || G3 === 'loading' || G3 === 'failed') return;
  if (!G3) { init3D(); return; }
  const g = G3, key = S.active, s = slab(key), n = s.n;
  if (C3.built !== `${S.vax}|${n}`) build3DAxis(g, s);
  if ($('#cube-var').value !== key) $('#cube-var').value = key;
  const Y = (v) => 0.5 - (v + 0.5) / n;

  // textures: only when what they show has changed
  if (s.at) {
    const base = [key, S.vax, S.vax === 'z' ? S.time : level(), S.anomaly, DATAV].join('|');
    const want = { layers: base, hs: `${base}|${s.cur}`, lat: `${base}|${S.pj}`, lon: `${base}|${S.pi}` };
    const row = (j) => NY - 1 - j;
    if (want.layers !== g.keys.layers) {
      g.keys.layers = want.layers;
      C3.li.forEach((v, slot) => {
        const L = g.layers[slot];
        paint(NX, NY, key, (i, j) => s.at(v, row(j), i), (i, j) => s.ref(v, row(j), i), 0);
        L.tex.image.data.set(paint.last.data); L.tex.needsUpdate = true;
      });
    }
    if (want.hs !== g.keys.hs) {
      g.keys.hs = want.hs;
      paint(NX, NY, key, (i, j) => s.at(s.cur, row(j), i), (i, j) => s.ref(s.cur, row(j), i), 0);
      g.hs.tex.image.data.set(paint.last.data); g.hs.tex.needsUpdate = true;
    }
    if (want.lat !== g.keys.lat) {
      g.keys.lat = want.lat;
      paint(NX, n, key, (i, r) => s.at(r, S.pj, i), (i, r) => s.ref(r, S.pj, i), 0);
      g.cutLat.tex.image.data.set(paint.last.data); g.cutLat.tex.needsUpdate = true;
    }
    if (want.lon !== g.keys.lon) {
      g.keys.lon = want.lon;
      paint(NY, n, key, (i, r) => s.at(r, row(i), S.pi), (i, r) => s.ref(r, row(i), S.pi), 0);
      g.cutLon.tex.image.data.set(paint.last.data); g.cutLon.tex.needsUpdate = true;
    }
    g.readyKey = key;
  }
  const Q0 = files.get(`${key}_t0`);
  if (Q0 && g.landKey !== key) {        // no data at the top level of the first time step
    g.landKey = key;
    const u = new Uint32Array(g.ltex.image.data.buffer);
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) u[j * NX + i] = Q0[(NY - 1 - j) * NX + i] > M.levels ? 0xff55524f : 0;
    g.ltex.needsUpdate = true;
  }
  const ready = g.readyKey === key;
  g.land.visible = g.landKey === key && C3.land;
  g.layers.forEach((L, slot) => {
    L.mesh.visible = ready && slot < C3.li.length && C3.on[slot];
    if (slot < C3.li.length) L.mesh.position.y = Y(C3.li[slot]);
    const mt = L.mesh.material, tr = C3.alpha < 1;
    if (mt.transparent !== tr) { mt.transparent = tr; mt.depthWrite = !tr; mt.needsUpdate = true; }
    mt.opacity = C3.alpha;
  });
  g.hs.mesh.visible = ready && C3.hslice; g.hs.mesh.position.y = Y(s.cur);
  g.cutLat.mesh.visible = ready && C3.cutLat; g.cutLat.mesh.position.z = g.Z(latOf(S.pj));
  g.cutLon.mesh.visible = ready && C3.cutLon; g.cutLon.mesh.position.x = g.X(lonOf(S.pi));
  const stale = s.at ? (s.ready ? '' : ' …') : ' …';
  g.rLat.sl.value = S.pj; g.rLat.out.textContent = fmtLat(latOf(S.pj));
  g.rLon.sl.value = S.pi; g.rLon.out.textContent = fmtLon(lonOf(S.pi));
  g.rH.sl.value = s.cur; g.rH.out.textContent = `${s.label(s.cur)}${stale}`;

  // markers
  const e = C3.exag;
  g.world.scale.y = e;
  g.world.children.forEach((c) => { if (c.userData.path) c.visible = S.layers.paths; });
  const px = g.X(lonOf(S.pi)), pz = g.Z(latOf(S.pj));
  g.pointPole.position.set(px, 0, pz); g.pointBall.position.set(px, 0.5 * e, pz);
  g.pointPole.visible = g.pointBall.visible = S.layers.point;
  M.paths.forEach((p, k) => {
    const pos = pathPosition(p), b = g.posBalls[k];
    b.visible = !!pos && S.layers.position;
    if (pos) b.position.set(g.X(pos[1]), 0.5 * e, g.Z(pos[0]));
  });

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
  placeLabels(g, w, h, s, Y);
  g.renderer.render(g.scene, g.camera);

  const other = S.vax === 'z' ? tLabel(S.time) : (NZ > 1 ? zLabel(level()) : '');
  $('#cube-legend-title').textContent = `${titleOf(key)}${other ? ` · ${other}` : ''} · vertical axis: ${S.vax === 'z' ? (M.z ? M.z.label.toLowerCase() : 'level') : 'time'}`;
  colourbarH($('#cube-legend-bar'), key);
}

/* Put each label next to its anchor on screen, on the side of the cube facing the camera,
   and hide the ones that would overlap a label placed before them. */
function placeLabels(g, w, h, s, Y) {
  const { ax, az, labels: Lb, camera } = g, e = C3.exag, top = 0.5 * e;
  const v = new g.THREE.Vector3(), screen = (x, y, z) => { v.set(x, y, z).project(camera); return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h, v.z]; };
  const xs = camera.position.x >= 0 ? 1 : -1, zs = camera.position.z >= 0 ? 1 : -1;      // edges nearest the camera
  // vertical labels go beside the vertical edge that is leftmost on screen, so they never sit on the data
  let edge = null;
  for (const cx of [-ax, ax]) for (const cz of [-az, az]) { const sx = screen(cx, 0, cz)[0]; if (!edge || sx < edge[2]) edge = [cx, cz, sx]; }
  Lb.cur.textContent = C3.hslice ? s.label(s.cur) : '';
  const items = [[Lb.cur, edge[0], Y(s.cur) * e, edge[1], 'right', C3.hslice]];     // in order of priority
  items.push([Lb.top, edge[0], Y(0) * e, edge[1], 'right', true], [Lb.bottom, edge[0], Y(s.n - 1) * e, edge[1], 'right', s.n > 1]);
  C3.li.forEach((lv, i) => { Lb.layer[i].textContent = s.label(lv); items.push([Lb.layer[i], edge[0], Y(lv) * e, edge[1], 'right', C3.on[i]]); });
  for (let i = C3.li.length; i < Lb.layer.length; i++) Lb.layer[i].style.visibility = 'hidden';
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
