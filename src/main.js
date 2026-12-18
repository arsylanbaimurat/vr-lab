// VR Lab 0.0.01 — furniture / robots / electronics placement, drone assembly and flight.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';
import { Panel } from './ui.js';
import { Quad, MODES } from './flight.js';

const BASE = './';
const $ = (id) => document.getElementById(id);
const status = (s) => { const el = $('status'); if (el) el.textContent = s; };

// ---------------------------------------------------------------- renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!window.__TEST__ });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.body.appendChild(renderer.domElement);
const vrBtn = VRButton.createButton(renderer);
document.body.appendChild(vrBtn);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x20242b);
scene.add(new THREE.HemisphereLight(0xffffff, 0x4a4a52, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(2, 6, 3); scene.add(sun);

const rig = new THREE.Group(); scene.add(rig);
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.02, 60);
camera.position.set(0, 1.65, 0); rig.add(camera);
const EYE = 1.65;

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------- loading
const loader = new GLTFLoader();
const glbCache = new Map();
function loadGLB(file) {
  if (!glbCache.has(file)) glbCache.set(file, new Promise((res, rej) => loader.load(BASE + 'catalog/' + file, (g) => res(g.scene), undefined, rej)));
  return glbCache.get(file);
}

let catalog, items = {}, slotMats = {};
const roomMeshes = [];
let roomBounds = new THREE.Box3();
const C_B2G = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);  // Blender Z-up -> glTF Y-up
const C_G2B = C_B2G.clone().invert();

async function init() {
  status('Loading catalog…');
  catalog = await (await fetch(BASE + 'catalog/catalog.json')).json();
  for (const it of catalog.items) items[it.id] = it;
  try { slotMats = await (await fetch(BASE + 'catalog/drone/_slot_matrices.json')).json(); } catch (e) { slotMats = {}; }
  status('Loading room…');
  const room = await new Promise((res, rej) => loader.load(BASE + 'room/Room_0001_shell_photo.glb', (g) => res(g.scene), undefined, rej));
  scene.add(room);
  room.updateMatrixWorld(true);
  room.traverse((o) => {
    if (o.isMesh) {
      roomMeshes.push(o);
      o.userData.room = true;
      if (/Glass_bay/.test(o.name) || /Glass_bay/.test(o.parent?.name || '')) o.userData.glass = true;
    }
  });
  roomBounds.setFromObject(room);
  const start = room.getObjectByName('VR_Start');
  if (start) { const p = new THREE.Vector3(); start.getWorldPosition(p); rig.position.set(p.x, 0, p.z); }
  else rig.position.set(0, 0, 2);
  rig.rotation.y = 0;
  buildPanels();
  loadLayout(localStorage.getItem('vrlab_layout'));
  status('');
  $('loading')?.remove();
  window.__READY__ = true;
  autoEnter();
}

// ---------------------------------------------------------------- placed objects
const placed = [];   // {uid, id, item, group, inner, anim, slots:{slot:{id, obj}}}
let uidSeq = 1;
const MAT_GHOST = new THREE.MeshBasicMaterial({ color: 0x48ff9a, transparent: true, opacity: 0.45, depthWrite: false });

function isDrone(it) { return it.category.startsWith('Drone'); }

async function makeEntry(id) {
  const it = items[id];
  const src = await loadGLB(it.file);
  const inner = src.clone(true);
  const group = new THREE.Group(); group.add(inner);
  group.name = 'placed_' + id;
  inner.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(inner);
  if (isDrone(it)) inner.position.y = -bb.min.y;
  else inner.position.set(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
  if (it.kind === 'robot') inner.position.set(0, -bb.min.y, 0);
  const e = { uid: uidSeq++, id, item: it, group, inner, src, anim: false, slots: {}, t0: Math.random() * 10 };
  group.userData.entry = e;
  inner.traverse((o) => { if (o.isMesh) o.userData.entry = e; });
  if (it.kind === 'robot') {
    e.joints = (it.joints || []).map((j) => {
      const node = inner.getObjectByName(j.node) || inner.getObjectByName(j.node.replace(/[^\w-]/g, '_'));
      return node ? { ...j, obj: node, rest: node.quaternion.clone(), axisV: new THREE.Vector3(...j.axis).normalize(), home: homeAngle(it.id, j) } : null;
    }).filter(Boolean);
    resetJoints(e);
  }
  return e;
}

function addPlaced(e) { placed.push(e); scene.add(e.group); }
function removePlaced(e) {
  const i = placed.indexOf(e); if (i >= 0) placed.splice(i, 1);
  scene.remove(e.group);
  if (droneFrame === e) droneFrame = null;
  if (selected === e) select(null);
}

// ---------------------------------------------------------------- drone assembly
let droneFrame = null;   // entry of the frame being built
const slotGroup = new THREE.Group(); scene.add(slotGroup);

function slotMatrixG(partId, slot) {
  const m = new THREE.Matrix4();
  const sm = slotMats[partId]?.[slot];
  if (sm) m.fromArray(sm);
  else { const p = items[partId].slots[slot]; m.makeTranslation(p[0], p[1], p[2]); }
  return C_B2G.clone().multiply(m).multiply(C_G2B);
}
function frameSlotsFor(partId) {
  const it = items[partId];
  return Object.keys(it.slots || {}).filter((s) => s !== 'FRAME');
}
function freeSlots(partId) {
  if (!droneFrame) return [];
  return frameSlotsFor(partId).filter((s) => !droneFrame.slots[s]);
}
function slotWorldPos(partId, slot) {
  const m = slotMatrixG(partId, slot);
  const p = new THREE.Vector3().setFromMatrixPosition(m);
  return droneFrame.inner.localToWorld(p);
}
async function attachToSlot(partId, slot) {
  const src = await loadGLB(items[partId].file);
  const obj = src.clone(true);
  obj.matrixAutoUpdate = false;
  obj.matrix.copy(slotMatrixG(partId, slot));
  droneFrame.inner.add(obj);
  obj.traverse((o) => { if (o.isMesh) { o.userData.entry = droneFrame; o.userData.slot = slot; } });
  droneFrame.slots[slot] = { id: partId, obj };
  refreshMenu();
}
function detachSlot(slot) {
  const s = droneFrame?.slots[slot]; if (!s) return null;
  droneFrame.inner.remove(s.obj); delete droneFrame.slots[slot];
  refreshMenu();
  return s.id;
}
function assemblyStatus() {
  const req = catalog.drone_assembly.required;
  const missing = Object.keys(req).filter((s) => !droneFrame?.slots[s]);
  return { missing, complete: !!droneFrame && missing.length === 0 };
}
function partForSlot(slot) {
  return catalog.items.find((i) => isDrone(i) && i.slots && i.slots[slot] && i.kind !== 'frame');
}
async function autoAssemble() {
  if (!droneFrame) await ensureBench();
  for (const s of [...Object.keys(catalog.drone_assembly.required), ...catalog.drone_assembly.optional]) {
    if (!droneFrame.slots[s]) { const p = partForSlot(s); if (p) await attachToSlot(p.id, s); }
  }
}
function droneMass() {
  if (!droneFrame) return 0;
  let g = droneFrame.item.mass_g || 0;
  for (const s of Object.values(droneFrame.slots)) g += items[s.id].mass_g || 0;
  return g;
}
async function ensureBench() {
  if (droneFrame) return droneFrame;
  // a workbench 1.3 m in front of the user with the frame on top
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion())); fwd.y = 0; fwd.normalize();
  const head = camera.getWorldPosition(new THREE.Vector3());
  const benchPos = head.clone().addScaledVector(fwd, 1.3); benchPos.y = 0;
  clampInRoom(benchPos, 0.8);
  const bench = await makeEntry('workbench_black');
  bench.group.position.copy(benchPos); bench.group.rotation.y = Math.atan2(fwd.x, fwd.z);
  addPlaced(bench);
  bench.group.updateMatrixWorld(true);
  const top = new THREE.Box3().setFromObject(bench.group).max.y;
  const fr = await makeEntry('frame_source_one_v6');
  fr.group.position.set(benchPos.x, top, benchPos.z); fr.group.rotation.y = bench.group.rotation.y;   // nose (+Z) points away from the pilot
  addPlaced(fr); droneFrame = fr;
  refreshMenu();
  return fr;
}
function clampInRoom(p, m) {
  p.x = THREE.MathUtils.clamp(p.x, roomBounds.min.x + m, roomBounds.max.x - m);
  p.z = THREE.MathUtils.clamp(p.z, roomBounds.min.z + m, roomBounds.max.z - m);
}

// ---------------------------------------------------------------- selection / carry
let selected = null;
const selBox = new THREE.BoxHelper(new THREE.Object3D(), 0x48a0ff); selBox.visible = false; scene.add(selBox);
let carry = null;          // {entry, ghost, snapSlot}
const snapMarkers = [];

function select(e) {
  selected = e;
  selBox.visible = !!e;
  if (e) { selBox.setFromObject(e.group); }
  refreshCard();
}

function startCarry(e) {
  carry = { entry: e, snapSlot: null };
  e.group.traverse((o) => { if (o.isMesh) o.userData.carrying = true; });
  if (!placed.includes(e)) { scene.add(e.group); }
  else { const i = placed.indexOf(e); placed.splice(i, 1); }
  select(e);
  showSnapMarkers();
  refreshMenu();
}
function showSnapMarkers() {
  for (const m of snapMarkers) slotGroup.remove(m);
  snapMarkers.length = 0;
  if (!carry || !isDrone(carry.entry.item) || !droneFrame || carry.entry === droneFrame) return;
  for (const s of freeSlots(carry.entry.id)) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.008, 12, 8), new THREE.MeshBasicMaterial({ color: 0x48ff9a }));
    m.position.copy(slotWorldPos(carry.entry.id, s)); m.userData.slot = s; slotGroup.add(m); snapMarkers.push(m);
  }
}
async function dropCarry() {
  if (!carry) return;
  const e = carry.entry;
  e.group.traverse((o) => { if (o.isMesh) o.userData.carrying = false; });
  if (carry.snapSlot && droneFrame) {
    const slot = carry.snapSlot;
    scene.remove(e.group); if (carry.ghost) scene.remove(carry.ghost);
    carry = null; showSnapMarkers();
    await attachToSlot(e.id, slot);
    select(droneFrame);
    toast('Installed: ' + e.item.name + ' → ' + slot + '. ' + (STEP_TIP[slot] || ''));
    return;
  }
  if (carry.ghost) scene.remove(carry.ghost);
  placed.push(e);
  if (e.item.kind === 'frame' && !droneFrame) droneFrame = e;
  carry = null; showSnapMarkers();
  select(e);
  saveLayout();
  refreshMenu();
}
function cancelCarry() {
  if (!carry) return;
  const e = carry.entry; if (carry.ghost) scene.remove(carry.ghost);
  scene.remove(e.group); carry = null; showSnapMarkers(); select(null); refreshMenu();
}

async function spawn(id) {
  if (mode === 'flight') return;
  if (carry) cancelCarry();
  status('Loading ' + items[id].name + '…');
  const e = await makeEntry(id);
  status('');
  startCarry(e);
  toast('Point and click to place. Q/E or right stick to rotate.');
}

// place the carried object where the ray hits a surface
const tmpRay = new THREE.Raycaster();
function placementTargets() {
  const t = [...roomMeshes];
  for (const e of placed) t.push(e.group);
  return t;
}
function updateCarry(ray) {
  if (!carry) return;
  const e = carry.entry;
  ray.far = 12;
  const hits = ray.intersectObjects(placementTargets(), true).filter((h) => !h.object.userData.carrying && !h.object.userData.panel);
  let p;
  if (hits.length) {
    const h = hits[0];
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    p = h.point.clone();
    if (n.y < 0.6) {
      // hit a wall or a side: step back and drop down onto whatever is below
      p.addScaledVector(n, 0.25);
      tmpRay.set(p.clone().setY(p.y + 0.05), new THREE.Vector3(0, -1, 0)); tmpRay.far = 10;
      const d = tmpRay.intersectObjects(placementTargets(), true).filter((x) => !x.object.userData.carrying);
      p.y = d.length ? d[0].point.y : 0;
    }
  } else {
    p = ray.ray.origin.clone().addScaledVector(ray.ray.direction, 2); p.y = 0;
  }
  clampInRoom(p, 0.05);
  e.group.position.copy(p);
  // snapping onto the drone frame
  carry.snapSlot = null;
  if (isDrone(e.item) && droneFrame && e !== droneFrame) {
    let best = null, bd = Math.max(0.06, catalog.drone_assembly.snap_radius_m * 1.5);
    for (const s of freeSlots(e.id)) {
      const d = slotWorldPos(e.id, s).distanceTo(p);
      if (d < bd) { bd = d; best = s; }
    }
    if (best) {
      carry.snapSlot = best;
      if (!carry.ghost || carry.ghostSlot !== best) {
        if (carry.ghost) scene.remove(carry.ghost);
        const g = e.src.clone(true); g.traverse((o) => { if (o.isMesh) { o.material = MAT_GHOST; o.userData.carrying = true; } });
        g.matrixAutoUpdate = false; g.position.set(0, 0, 0);
        carry.ghost = g; carry.ghostSlot = best; scene.add(g);
      }
      droneFrame.inner.updateMatrixWorld(true);
      carry.ghost.matrix.copy(droneFrame.inner.matrixWorld).multiply(slotMatrixG(e.id, best));
      carry.ghost.visible = true; e.group.visible = false;
    } else { if (carry.ghost) carry.ghost.visible = false; e.group.visible = true; }
  }
  selBox.setFromObject(e.group);
}
function rotateCarried(deg) {
  const e = carry?.entry || selected; if (!e) return;
  e.group.rotation.y += deg * Math.PI / 180; selBox.setFromObject(e.group);
  if (!carry) saveLayout();
}

// ---------------------------------------------------------------- panels
let menu, card, hud, guide;
let pinned = false, leftGrip = null;
const handle = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.035), new THREE.MeshBasicMaterial({ color: 0x8fb8ff, transparent: true, opacity: 0.85 }));
handle.userData.handle = true;
let tab = 'Furniture', page = 0, mode = 'build';
const TABS = [['Furniture', 'Furniture'], ['Robots', 'Robots'], ['Electronics (Arduino & maker)', 'Electronics'], ['Drone parts (ArduDrone QUAD)', 'Drone']];
const handMenu = new THREE.Group(), handCard = new THREE.Group();
const deskMenu = new THREE.Group(), deskCard = new THREE.Group(), deskHud = new THREE.Group();

function buildPanels() {
  menu = new Panel(1024, 1180, 0.36, 'menu');
  card = new Panel(900, 1100, 0.30, 'card');
  hud = new Panel(1100, 360, 0.5, 'hud');
  guide = new Panel(900, 1100, 0.30, 'guide');
  // desktop: panels hang in front of the camera
  camera.add(deskMenu, deskCard, deskHud);
  deskMenu.position.set(-0.36, -0.02, -0.75); deskCard.position.set(0.39, 0.02, -0.75); deskHud.position.set(0, -0.3, -0.8);
  deskMenu.scale.setScalar(0.95); deskCard.scale.setScalar(0.95);
  // VR: menu on the left wrist, card next to it
  handMenu.position.set(0.02, 0.06, -0.12); handMenu.rotation.set(-0.9, 0, 0);
  handCard.position.set(0.36, 0.0, 0.0);
  menu.setDraw(drawMenu); card.setDraw(drawCard); hud.setDraw(drawHud); guide.setDraw(drawGuide);
  placePanels(false);
}
function placePanels(vr) {
  if (vr) {
    handMenu.add(menu.mesh); handMenu.add(card.mesh); card.mesh.position.set(0.36, 0.03, 0);
    handMenu.add(guide.mesh); guide.mesh.position.set(-0.36, 0.03, 0);
    handMenu.add(handle); handle.position.set(0.0, 0.235, 0);
    deskHud.remove(hud.mesh);
    camera.add(hud.mesh); hud.mesh.position.set(0, -0.32, -0.9); hud.mesh.scale.setScalar(0.9);
  } else {
    deskMenu.add(menu.mesh); deskCard.add(card.mesh); card.mesh.position.set(0, 0, 0);
    deskCard.add(guide.mesh); guide.mesh.position.set(0, 0, 0);
    deskHud.add(hud.mesh); hud.mesh.position.set(0, 0, 0); hud.mesh.scale.setScalar(1);
  }
  menu.mesh.visible = menuVisible; card.mesh.visible = menuVisible && mode !== 'flight';
  const showGuide = menuVisible && mode !== 'flight' && tab === 'Drone parts (ArduDrone QUAD)';
  guide.mesh.visible = showGuide && (vr || !(selected || carry || hoverEntry));
  if (!vr && showGuide && guide.mesh.visible) card.mesh.visible = false;
  handle.visible = vr && menuVisible && mode !== 'flight';
  hud.mesh.visible = mode === 'flight';
}
let menuVisible = true;
function refreshMenu() { if (menu) menu.redraw(); if (hud) hud.redraw(); if (guide) { guide.redraw(); placePanels(renderer.xr.isPresenting); } }
function pinMenu(on) {
  pinned = on;
  if (on) scene.attach(handMenu);
  else if (leftGrip) { leftGrip.add(handMenu); handMenu.position.set(0.02, 0.06, -0.12); handMenu.rotation.set(-0.9, 0, 0); handMenu.scale.setScalar(1); }
  refreshMenu();
}
function refreshCard() { if (card) { card.redraw(); placePanels(renderer.xr.isPresenting); } }

function drawMenu(P) {
  P.bg();
  P.text('Lab 0.0.01', 40, 50, { size: 40, bold: true });
  P.text(mode === 'flight' ? 'mode: FLIGHT' : 'mode: build & assembly', 984, 50, { size: 26, color: '#9fb3c8', align: 'right' });
  if (mode === 'flight') return drawFlightMenu(P);
  // tabs
  TABS.forEach(([k, l], i) => P.button(30 + i * 243, 96, 230, 70, l, () => { tab = k; page = 0; refreshMenu(); }, { active: tab === k }));
  if (tab === 'Drone parts (ArduDrone QUAD)') return drawDroneTab(P);
  const list = catalog.items.filter((i) => i.category === tab);
  const per = 10, pages = Math.ceil(list.length / per);
  page = Math.min(page, pages - 1);
  list.slice(page * per, page * per + per).forEach((it, k) => {
    P.button(30, 190 + k * 78, 964, 68, '', () => spawn(it.id));
    P.text(it.name, 50, 190 + k * 78 + 34, { size: 28, maxW: 700 });
    P.text(sizeStr(it.size_m), 974, 190 + k * 78 + 34, { size: 22, color: '#9fb3c8', align: 'right' });
  });
  P.button(30, 980, 150, 64, '◀', () => { page = Math.max(0, page - 1); P.redraw(); }, { disabled: page === 0 });
  P.text(`page ${page + 1} / ${pages}  ·  ${list.length} items`, 512, 1012, { size: 26, align: 'center', color: '#9fb3c8' });
  P.button(844, 980, 150, 64, '▶', () => { page = Math.min(pages - 1, page + 1); P.redraw(); }, { disabled: page >= pages - 1 });
  P.button(30, 1070, 300, 80, 'Save', () => { saveLayout(); exportLayout(); toast('Saved'); });
  P.button(362, 1070, 300, 80, 'Clear all', () => { clearAll(); });
  if (renderer.xr.isPresenting) P.button(200, 980, 140, 64, pinned ? 'To hand' : 'Pin', () => pinMenu(!pinned), { size: 22, active: pinned });
  if (renderer.xr.isPresenting) P.button(694, 980, 140, 64, 'Exit VR', () => renderer.xr.getSession()?.end(), { size: 22, color: '#c0392b', active: true });
  P.button(694, 1070, 300, 80, carry ? 'Cancel' : 'Build drone', () => { if (carry) cancelCarry(); else { tab = 'Drone parts (ArduDrone QUAD)'; P.redraw(); } });
}
function sizeStr(s) { if (!s) return ''; const [a, b, c] = s; const f = (v) => v >= 1 ? v.toFixed(2) + ' m' : Math.round(v * 1000) + ' mm'; return `${f(a)} × ${f(b)} × ${f(c)}`; }

function drawDroneTab(P) {
  const parts = catalog.items.filter((i) => isDrone(i));
  const st = assemblyStatus();
  parts.forEach((it, k) => {
    const col = k % 2, row = Math.floor(k / 2);
    const x = 30 + col * 487, y = 186 + row * 70;
    const used = it.kind === 'frame' ? !!droneFrame : frameSlotsFor(it.id).length > 0 && freeSlots(it.id).length === 0;
    const lbl = shortName(it);
    P.button(x, y, 477, 60, (used ? '✓ ' : '') + lbl, () => spawn(it.id), { size: 24, disabled: it.kind === 'frame' && !!droneFrame });
  });
  let y = 186 + 7 * 70 + 18;
  P.text('Required slots:', 40, y, { size: 26, bold: true }); y += 40;
  const req = Object.keys(catalog.drone_assembly.required);
  req.forEach((s, i) => {
    const ok = droneFrame?.slots[s];
    P.text((ok ? '✓ ' : '✗ ') + s, 40 + (i % 6) * 160, y + Math.floor(i / 6) * 40, { size: 26, color: ok ? '#6ee7a0' : '#ff8a80' });
  });
  y += 90;
  const m = droneMass();
  P.text(droneFrame ? `Mass: ${m.toFixed(0)} g  ·  missing: ${st.missing.length}` : 'No frame yet: press "Bench + frame"', 40, y, { size: 26, color: '#cfd8e3' }); y += 50;
  P.button(30, y, 300, 80, droneFrame ? 'Disassemble' : 'Bench + frame', async () => { if (droneFrame) { for (const s of Object.keys(droneFrame.slots)) detachSlot(s); } else await ensureBench(); P.redraw(); });
  P.button(362, y, 300, 80, 'Auto-assemble', async () => { await autoAssemble(); P.redraw(); });
  P.button(694, y, 300, 80, 'TAKE OFF ▶', () => enterFlight(), { disabled: !st.complete, active: st.complete, color: '#1f9d55' });
}
function shortName(it) {
  const m = { frame: 'Frame', motor: 'Motor', prop: 'Prop', esc: 'ESC 4in1', fc: 'Flight controller', battery: 'Battery', gps: 'GPS', rx: 'ELRS receiver', telemetry: 'SiK telemetry', companion: 'Raspberry Pi', sensor: 'Optical flow + lidar' };
  let s = m[it.kind] || it.name;
  if (it.id.startsWith('dcdc')) s = 'DC-DC 5 V 5 A';
  if (it.id.startsWith('power_xt60')) s = 'XT60 power lead';
  if (it.kind === 'prop') s += it.id.includes('ccw') ? ' CCW (M1,M2)' : ' CW (M3,M4)';
  if (it.kind === 'motor') s += ' ×4';
  return s;
}

function drawCard(P) {
  const e = carry?.entry || selected || hoverEntry;
  if (!e) {
    P.bg('rgba(18,22,30,0.80)');
    P.text('Specifications', 40, 60, { size: 38, bold: true });
    P.wrap('Point the ray or mouse at an object to see its card. Click an object to select it. Click a menu row to pick the item up.', 40, 140, 820, { size: 34 });
    P.wrap('PC: WASD walk, right mouse button: look, Q/E rotate, Del delete, Tab hide menu.', 40, 400, 820, { size: 32, color: '#9fb3c8' });
    P.wrap('VR: left stick walk, right stick turn, trigger select/place, Y menu, B delete.', 40, 600, 820, { size: 32, color: '#9fb3c8' });
    return;
  }
  const it = e.item;
  P.bg();
  P.text(it.name, 40, 56, { size: 34, bold: true, maxW: 820 });
  P.text(it.category, 40, 104, { size: 24, color: '#8fb8ff', maxW: 820 });
  let y = 160;
  const rows = [];
  if (it.size_m) rows.push(['Dimensions', sizeStr(it.size_m)]);
  if (it.mass_g) rows.push(['Mass', it.mass_g + ' g']);
  for (const [k, v] of Object.entries(it.specs || {})) rows.push([k, String(v)]);
  if (e === droneFrame) {
    rows.push(['Assembled', Object.keys(e.slots).length + ' parts']);
    rows.push(['Drone mass', droneMass().toFixed(0) + ' g']);
  }
  for (const [k, v] of rows.slice(0, 15)) {
    P.text(k, 40, y, { size: 27, color: "#9fb3c8", maxW: 300 });
    const n = P.wrap(v, 350, y, 510, { size: 27, color: '#e8edf5', maxLines: 2 });
    y += 40 * Math.max(1, n) + 6;
    if (y > 850) break;
  }
  if (carry) {
    P.wrap(carry.snapSlot ? 'Click: it snaps into slot ' + carry.snapSlot : 'Point at a surface and click to place.', 40, 900, 820, { size: 26, color: '#6ee7a0' });
    P.button(40, 990, 260, 80, '⟲ 15°', () => rotateCarried(15));
    P.button(320, 990, 260, 80, '⟳ 15°', () => rotateCarried(-15));
    P.button(600, 990, 260, 80, 'Cancel', () => cancelCarry());
    return;
  }
  if (it.kind === 'robot' && e.jobMsg) P.wrap(e.jobMsg, 40, 820, 820, { size: 26, color: e.jobErr ? '#ff8a80' : '#6ee7a0', maxLines: 2 });
  if (e === selected && mode === 'build') {
    const bx = [];
    bx.push(['Move', () => { startCarry(e); }]);
    bx.push(['Rotate 90°', () => rotateCarried(90)]);
    bx.push(['Copy', () => spawn(e.id)]);
    bx.push(['Delete', () => { removePlaced(e); saveLayout(); refreshMenu(); }]);
    if (it.kind === 'robot' && !/turtlebot/.test(it.id)) bx.push([e.job ? '■ STOP' : '▶ START', () => { if (e.job) stopJob(e); else startJob(e); P.redraw(); }]);
    if (it.kind === 'robot') bx.push([e.anim ? 'Stop joints' : 'Move joints', () => { e.anim = !e.anim; if (!e.anim) resetJoints(e); P.redraw(); saveLayout(); }]);
    if (e === droneFrame && assemblyStatus().complete) bx.push(['TAKE OFF ▶', () => enterFlight()]);
    bx.forEach(([l, cb], i) => P.button(40 + (i % 3) * 280, 880 + Math.floor(i / 3) * 100, 260, 84, l, cb, { size: 26 }));
  }
}
const HOME = {
  kuka: { joint_a2: -Math.PI / 2, joint_a3: Math.PI / 2 },
  ur: { shoulder_lift_joint: -Math.PI / 2, wrist_1_joint: -Math.PI / 2 },
  franka: { fr3_joint2: -Math.PI / 4, fr3_joint4: -3 * Math.PI / 4, fr3_joint6: Math.PI / 2, fr3_joint7: Math.PI / 4 },
};
function homeAngle(id, j) {
  const fam = id.startsWith('kuka_kr') ? 'kuka' : /^ur\d/.test(id) ? 'ur' : id.startsWith('franka') ? 'franka' : null;
  const a = fam ? HOME[fam][j.name] ?? 0 : 0;
  return THREE.MathUtils.clamp(a, j.lower ?? -10, j.upper ?? 10);
}
function setJoint(j, a) {
  j.cur = a; j.obj.quaternion.copy(j.rest).multiply(new THREE.Quaternion().setFromAxisAngle(j.axisV, a)); }
// ---------------------------------------------------------------- robot programs (Start = pick & place)
const TIP_NAMES = ['L_tool0', 'L_fr3_hand_tcp', 'L_tool_frame', 'L_end_effector_link', 'L_flange'];
function robotTip(e) {
  if (!e.tip) e.tip = TIP_NAMES.map((n) => e.inner.getObjectByName(n)).find(Boolean) || e.joints[e.joints.length - 1].obj;
  return e.tip;
}
function num(s) { const m = String(s || '').match(/[\d.]+/); return m ? parseFloat(m[0]) : null; }
function entryMassKg(x) {
  if (x.item.mass_g) return x.item.mass_g / 1000 + (x === droneFrame ? Object.values(x.slots).reduce((a, s) => a + (items[s.id].mass_g || 0), 0) / 1000 : 0);
  const sz = x.item.size_m || [0.3, 0.3, 0.3];
  return sz[0] * sz[1] * sz[2] * 150;   // furniture without a datasheet mass: ~150 kg/m3
}
const tmpQ = new THREE.Quaternion();
function solveIK(e, target, q0) {
  const J = e.joints.filter((j) => j.type !== 'prismatic' && !/finger/.test(j.name));
  J.forEach((j, i) => setJoint(j, q0[i]));
  const tip = robotTip(e);
  const pv = new THREE.Vector3(), tp = new THREE.Vector3(), ax = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
  for (let it = 0; it < 80; it++) {
    for (let k = J.length - 1; k >= 0; k--) {
      const j = J[k];
      e.group.updateMatrixWorld(true);
      j.obj.getWorldPosition(pv); tip.getWorldPosition(tp);
      ax.copy(j.axisV).applyQuaternion(j.obj.getWorldQuaternion(tmpQ)).normalize();
      v1.subVectors(tp, pv).projectOnPlane(ax); v2.subVectors(target, pv).projectOnPlane(ax);
      if (v1.lengthSq() < 1e-8 || v2.lengthSq() < 1e-8) continue;
      let a = v1.angleTo(v2); if (v1.clone().cross(v2).dot(ax) < 0) a = -a;
      const lo = j.lower ?? -Math.PI, hi = j.upper ?? Math.PI;
      setJoint(j, THREE.MathUtils.clamp(j.cur + a * 0.8, lo, hi));
    }
    e.group.updateMatrixWorld(true);
    if (tip.getWorldPosition(tp).distanceTo(target) < 0.004) break;
  }
  e.group.updateMatrixWorld(true);
  return { q: J.map((j) => j.cur), err: tip.getWorldPosition(tp).distanceTo(target), J };
}
function startJob(e) {
  e.anim = false; e.jobErr = false;
  const reach = (num(e.item.specs.Reach) || 800) / 1000, payload = num(e.item.specs.Payload) || 1;
  e.group.updateMatrixWorld(true);
  const base = e.group.getWorldPosition(new THREE.Vector3());
  const others = placed.filter((x) => x !== e && x.item.kind !== 'robot' && x.item.category !== 'Furniture');
  if (!others.length) { e.jobErr = true; e.jobMsg = 'No object to pick. Put a part or module on a table near the robot.'; return refreshCard(); }
  const info = others.map((x) => {
    const bb = new THREE.Box3().setFromObject(x.group); const c = bb.getCenter(new THREE.Vector3());
    return { x, top: new THREE.Vector3(c.x, bb.max.y, c.z), d: Math.hypot(c.x - base.x, c.z - base.z) };
  }).sort((a, b) => a.d - b.d);
  const o = info[0];
  if (o.d > reach) { e.jobErr = true; e.jobMsg = `Out of reach: ${o.x.item.name} is ${(o.d * 1000).toFixed(0)} mm away, reach is ${(reach * 1000).toFixed(0)} mm.`; return refreshCard(); }
  const m = entryMassKg(o.x);
  if (m > payload) { e.jobErr = true; e.jobMsg = `Too heavy: ${o.x.item.name} ${m.toFixed(2)} kg > payload ${payload} kg.`; return refreshCard(); }
  // place: same radius, swung 70 degrees around the robot, dropped onto whatever surface is there
  const ang = 70 * Math.PI / 180, rel = o.top.clone().sub(base);
  const place = base.clone().add(new THREE.Vector3(rel.x * Math.cos(ang) - rel.z * Math.sin(ang), 0, rel.x * Math.sin(ang) + rel.z * Math.cos(ang)));
  tmpRay.set(place.clone().setY(o.top.y + 0.3), new THREE.Vector3(0, -1, 0)); tmpRay.far = 5;
  const hit = tmpRay.intersectObjects(placementTargets(), true).find((h) => h.object.userData.entry !== e && h.object.userData.entry !== o.x);
  place.y = hit ? hit.point.y : 0;
  const h = o.top.y - (new THREE.Box3().setFromObject(o.x.group).min.y);
  const pickTop = o.top.clone().add(new THREE.Vector3(0, 0.005, 0)), placeTop = place.clone().add(new THREE.Vector3(0, h + 0.005, 0));
  const up = new THREE.Vector3(0, 0.15, 0);
  const way = [[pickTop.clone().add(up)], [pickTop, 'grip'], [pickTop.clone().add(up)], [placeTop.clone().add(up)], [placeTop, 'release'], [placeTop.clone().add(up)], [null, 'home']];
  const J0 = e.joints.filter((j) => j.type !== 'prismatic' && !/finger/.test(j.name));
  const qNow = J0.map((j) => j.cur ?? j.home);
  let q = qNow.slice(); const plan = [];
  for (const [p, act] of way) {
    if (!p) { plan.push({ q: J0.map((j) => j.home), act }); continue; }
    const r = solveIK(e, p, q);
    if (r.err > 0.03) { J0.forEach((j, i) => setJoint(j, qNow[i])); e.jobErr = true; e.jobMsg = `No joint solution for that spot (${(r.err * 1000).toFixed(0)} mm off). Move the object closer or higher.`; return refreshCard(); }
    q = r.q; plan.push({ q, act });
  }
  J0.forEach((j, i) => setJoint(j, qNow[i]));
  const big = reach > 1.5;
  e.job = { plan, J: J0, i: 0, t: 0, from: qNow, obj: o.x, speed: big ? 0.9 : 1.6, t0: performance.now(), mass: m };
  e.jobMsg = `Running: pick ${o.x.item.name} (${(m * 1000).toFixed(0)} g), reach ${(o.d * 1000).toFixed(0)}/${(reach * 1000).toFixed(0)} mm`;
  refreshCard();
}
function stopJob(e) {
  const jb = e.job; if (!jb) return;
  if (jb.held) releaseObj(e, jb);
  e.job = null; e.jobMsg = 'Stopped.'; e.jobErr = false; refreshCard();
}
function releaseObj(e, jb) {
  const x = jb.obj; scene.attach(x.group);
  const yaw = new THREE.Euler().setFromQuaternion(x.group.quaternion, 'YXZ').y;
  x.group.quaternion.setFromEuler(new THREE.Euler(0, yaw, 0));
  const p = x.group.position;
  tmpRay.set(p.clone().add(new THREE.Vector3(0, 0.05, 0)), new THREE.Vector3(0, -1, 0)); tmpRay.far = 5;
  const d = tmpRay.intersectObjects(placementTargets(), true).filter((h) => h.object.userData.entry !== x && h.object.userData.entry !== e);
  p.y = d.length ? d[0].point.y : 0;
  if (!placed.includes(x)) placed.push(x);
  jb.held = false; saveLayout();
}
function updateJob(e, dt) {
  const jb = e.job, seg = jb.plan[jb.i];
  if (!jb.dur) { const dq = Math.max(...seg.q.map((v, k) => Math.abs(v - jb.from[k]))); jb.dur = Math.max(0.4, dq / jb.speed); }
  jb.t += dt;
  const u = Math.min(1, jb.t / jb.dur), s = u * u * (3 - 2 * u);
  jb.J.forEach((j, k) => setJoint(j, jb.from[k] + (seg.q[k] - jb.from[k]) * s));
  if (u < 1) return;
  if (seg.act === 'grip') { const i = placed.indexOf(jb.obj); if (i >= 0) placed.splice(i, 1); robotTip(e).attach(jb.obj.group); jb.held = true; }
  if (seg.act === 'release') releaseObj(e, jb);
  jb.from = seg.q.slice(); jb.t = 0; jb.dur = 0; jb.i++;
  if (jb.i >= jb.plan.length) {
    const ct = (performance.now() - jb.t0) / 1000;
    e.job = null; e.jobMsg = `Done: cycle ${ct.toFixed(1)} s. Press START to run again.`; refreshCard();
  }
}

function resetJoints(e) { for (const j of e.joints || []) setJoint(j, j.home); }

// ---------------------------------------------------------------- flight mode
let quad = null, flightCam = 'los', droneVisual = null, buildPose = null;
const sticks = { thr: 0, roll: 0, pitch: 0, yaw: 0 };
let world = null, gpMap = 0;
const GP_MAPS = ['Gamepad (Mode 2)', 'RC radio USB (AETR)'];

function enterFlight() {
  if (!assemblyStatus().complete) { toast('Drone is not complete'); return; }
  if (carry) cancelCarry();
  const items_ = Object.values(droneFrame.slots).map((s) => items[s.id]);
  const motor = items_.find((i) => i.kind === 'motor'), bat = items_.find((i) => i.kind === 'battery'), esc = items_.find((i) => i.kind === 'esc');
  const nMot = Object.keys(droneFrame.slots).filter((s) => /^M\d$/.test(s) && droneFrame.slots['P' + s[1]]).length;
  const extra = 0.6 + (droneFrame.slots.PI ? 0.45 : 0) + (droneFrame.slots.TLM ? 0.1 : 0) + (droneFrame.slots.GPS ? 0.05 : 0);
  quad = new Quad({
    mass_kg: droneMass() / 1000, motors: nMot, max_thrust_n: motor.sim.max_thrust_n,
    max_current_a: Math.min(motor.sim.max_current_a || 45, esc?.sim?.max_current_a || 55),
    cells: bat.sim.cells, capacity_mah: bat.sim.capacity_mah, v_full: bat.sim.v_full, v_empty: bat.sim.v_empty, extra_current_a: extra,
  });
  droneFrame.group.updateMatrixWorld(true);
  buildPose = { pos: droneFrame.group.position.clone(), rot: droneFrame.group.rotation.y };
  quad.reset(droneFrame.group.position.clone(), droneFrame.group.rotation.y);
  // obstacles = every placed thing except the drone
  const boxes = placed.filter((e) => e !== droneFrame).map((e) => new THREE.Box3().setFromObject(e.group));
  world = { bounds: roomBounds.clone(), floorY: 0, boxes };
  mode = 'flight'; select(null);
  // props spin around their own vertical axis: wrap each prop
  droneVisual = [];
  for (const s of ['P1', 'P2', 'P3', 'P4']) {
    const sl = droneFrame.slots[s]; if (!sl) continue;
    const ms = droneFrame.slots['M' + s[1]];
    const bb = new THREE.Box3().setFromObject(ms ? ms.obj : sl.obj);
    const c = bb.getCenter(new THREE.Vector3());
    droneVisual.push({ obj: sl.obj, base: sl.obj.matrix.clone(), axisPt: droneFrame.inner.worldToLocal(c.clone()), dir: items[sl.id].sim.dir === 'CW' ? -1 : 1 });
  }
  placePanels(renderer.xr.isPresenting);
  refreshMenu(); refreshCard();
  toast('Flight: ' + (renderer.xr.isPresenting ? 'A = arm, left stick throttle/yaw, right stick pitch/roll' : 'Space = arm, W/S throttle, A/D yaw, arrows tilt'));
}
function exitFlight() {
  if (!quad) return;
  mode = 'build';
  droneFrame.group.position.copy(buildPose.pos); droneFrame.group.rotation.set(0, buildPose.rot, 0); droneFrame.group.quaternion.setFromEuler(droneFrame.group.rotation);
  for (const v of droneVisual) v.obj.matrix.copy(v.base);
  quad = null; flightCam = 'los';
  camera.fov = 70; camera.updateProjectionMatrix();
  placePanels(renderer.xr.isPresenting); refreshMenu(); refreshCard();
}
function resetFlight() {
  if (!quad) return;
  quad.reset(buildPose.pos.clone(), buildPose.rot); quad.used_mah = 0;
  quad.maxAlt = 0; quad.maxSpeed = 0; quad.t = 0;
}

function drawFlightMenu(P) {
  const q = quad; if (!q) return;
  let y = 120;
  P.text('Drone built from ' + Object.keys(droneFrame.slots).length + ' parts', 40, y, { size: 28, bold: true }); y += 50;
  const rows = [
    ['Take-off mass', (q.p.mass_kg * 1000).toFixed(0) + ' g'],
    ['Max thrust', `${q.p.motors} × ${q.p.max_thrust_n} N = ${(q.p.motors * q.p.max_thrust_n / 9.81).toFixed(2)} kgf`],
    ['Thrust-to-weight', q.twr.toFixed(1) + ' : 1'],
    ['Hover throttle', (q.hoverThrottle() * 100).toFixed(0) + ' %'],
    ['Battery', `${q.p.cells}S ${q.p.capacity_mah} mAh`],
    ['Hover (estimate)', estHover(q)],
  ];
  for (const [k, v] of rows) { P.text(k, 40, y, { size: 26, color: '#9fb3c8' }); P.text(v, 984, y, { size: 26, align: 'right' }); y += 46; }
  y += 20;
  P.text('Flight mode (as in ArduPilot):', 40, y, { size: 26, bold: true }); y += 50;
  MODES.forEach((m, i) => P.button(30 + i * 325, y, 315, 76, m, () => { q.mode = m; if (m === 'ALT_HOLD') q.altTarget = q.pos.y; P.redraw(); }, { active: q.mode === m }));
  y += 100;
  P.button(30, y, 470, 80, q.armed ? 'DISARM' : 'ARM', () => { q.arm(sticks.thr); P.redraw(); }, { active: q.armed, color: '#c0392b' });
  P.button(524, y, 470, 80, 'Reset to bench', () => { resetFlight(); P.redraw(); });
  y += 100;
  if (!renderer.xr.isPresenting) {
    P.text('Camera:', 40, y + 38, { size: 26 });
    [['los', 'Pilot view'], ['chase', 'Chase'], ['fpv', 'FPV']].forEach(([k, l], i) => P.button(200 + i * 265, y, 250, 76, l, () => { flightCam = k; P.redraw(); }, { active: flightCam === k }));
    y += 100;
  }
  P.button(30, y, 470, 76, 'Input: ' + GP_MAPS[gpMap], () => { gpMap = (gpMap + 1) % GP_MAPS.length; P.redraw(); }, { size: 22 });
  P.button(524, y, 470, 76, '◀ Back to assembly', () => exitFlight());
  y += 100;
  P.wrap(renderer.xr.isPresenting
    ? 'VR: A arm/disarm. Left stick: throttle (climb rate in ALT_HOLD) and yaw, right stick: pitch and roll. B reset.'
    : 'PC: Space arm, W/S throttle, A/D yaw, arrows pitch/roll, M mode, C camera, R reset, Esc back.', 40, y, 940, { size: 24, color: '#9fb3c8' });
}
function estHover(q) {
  const thrust = q.p.mass_kg * 9.81, i = 0.48 * Math.pow(thrust, 1.5) + q.p.extra_current_a;
  const min = q.p.capacity_mah * 0.8 / 1000 / i * 60;
  return `${i.toFixed(1)} A → ~${min.toFixed(1)} min to 20 %`;
}

function drawHud(P) {
  if (mode !== 'flight' || !quad) return;
  const q = quad;
  P.bg('rgba(10,14,20,0.72)', 24);
  const alt = q.pos.y - (q.groundY ?? 0);
  const cell = q.voltage / q.p.cells;
  const cols = [
    ['THR', (q.throttle * 100).toFixed(0) + '%'], ['ALT', (q.pos.y).toFixed(2) + ' m'], ['SPD', q.vel.length().toFixed(1) + ' m/s'],
    ['BAT', q.voltage.toFixed(1) + ' V'], ['CUR', q.current.toFixed(1) + ' A'], ['mAh', q.used_mah.toFixed(0)],
  ];
  cols.forEach(([k, v], i) => {
    const x = 30 + i * 178;
    P.text(k, x, 50, { size: 24, color: '#9fb3c8' });
    P.text(v, x, 100, { size: 38, bold: true, color: k === 'BAT' && cell < 3.5 ? '#ff8a80' : '#ffffff' });
  });
  P.text(q.mode, 30, 170, { size: 34, bold: true, color: '#8fb8ff' });
  P.text(q.crashed ? 'CRASH' : q.armed ? 'ARMED' : 'DISARMED', 330, 170, { size: 34, bold: true, color: q.crashed ? '#ff5252' : q.armed ? '#ffb74d' : '#6ee7a0' });
  P.text(`${fmtT(q.t)}   SoC ${(q.soc * 100).toFixed(0)}%   AGL ${alt.toFixed(2)} m`, 620, 170, { size: 26 });
  P.text(q.msg || '', 30, 240, { size: 30, color: '#ffd54f', maxW: 1040 });
  // stick indicators
  const st = (cx, x, y) => { const c = P.ctx; c.strokeStyle = '#506080'; c.lineWidth = 3; c.strokeRect(cx - 45, 270, 90, 70); c.fillStyle = '#8fb8ff'; c.beginPath(); c.arc(cx + x * 40, 305 - y * 30, 9, 0, 7); c.fill(); };
  st(900, sticks.yaw, q.mode === 'ALT_HOLD' ? sticks.thr : sticks.thr * 2 - 1); st(1010, sticks.roll, sticks.pitch);
  P.text(`T/W ${q.twr.toFixed(1)}  ·  max alt ${q.maxAlt.toFixed(1)} m  ·  max ${q.maxSpeed.toFixed(1)} m/s`, 30, 305, { size: 24, color: '#9fb3c8' });
}
function fmtT(t) { const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, '0')}`; }

// ---------------------------------------------------------------- input: desktop
const keys = {};
let rmb = false, lastMX = 0, lastMY = 0;
const mouse = new THREE.Vector2(-10, -10);
let camPitch = 0;
let stabThrottle = 0;

window.addEventListener('keydown', (ev) => {
  if (ev.target.tagName === 'INPUT') return;
  keys[ev.code] = true;
  if (mode === 'flight') {
    if (ev.code === 'Space') { quad.arm(stabThrottle); refreshMenu(); ev.preventDefault(); }
    if (ev.code === 'KeyM') { quad.mode = MODES[(MODES.indexOf(quad.mode) + 1) % MODES.length]; quad.altTarget = quad.pos.y; refreshMenu(); }
    if (ev.code === 'KeyC') { flightCam = { los: 'chase', chase: 'fpv', fpv: 'los' }[flightCam]; refreshMenu(); }
    if (ev.code === 'KeyR') resetFlight();
    if (ev.code === 'Escape') exitFlight();
    return;
  }
  if (ev.code === 'KeyQ') rotateCarried(15);
  if (ev.code === 'KeyE') rotateCarried(-15);
  if (ev.code === 'Delete' || ev.code === 'Backspace') { if (carry) cancelCarry(); else if (selected) { removePlaced(selected); saveLayout(); } }
  if (ev.code === 'Escape') { if (carry) cancelCarry(); else select(null); }
  if (ev.code === 'Tab') { menuVisible = !menuVisible; placePanels(renderer.xr.isPresenting); ev.preventDefault(); }
});
window.addEventListener('keyup', (ev) => { keys[ev.code] = false; });
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
renderer.domElement.addEventListener('mousedown', (ev) => {
  if (ev.button === 2) { rmb = true; lastMX = ev.clientX; lastMY = ev.clientY; return; }
  if (ev.button === 0) { mouseRay(); clickRay(deskRay); }
});
window.addEventListener('mouseup', (ev) => { if (ev.button === 2) rmb = false; });
renderer.domElement.addEventListener('mousemove', (ev) => {
  mouse.set(ev.clientX / window.innerWidth * 2 - 1, -(ev.clientY / window.innerHeight) * 2 + 1);
  if (rmb) {
    rig.rotation.y -= (ev.clientX - lastMX) * 0.004;
    camPitch = THREE.MathUtils.clamp(camPitch - (ev.clientY - lastMY) * 0.004, -1.4, 1.4);
    lastMX = ev.clientX; lastMY = ev.clientY;
  }
});
renderer.domElement.addEventListener('wheel', (ev) => { if (carry) rotateCarried(ev.deltaY > 0 ? -15 : 15); });

const deskRay = new THREE.Raycaster();
function mouseRay() { camera.updateMatrixWorld(true); deskRay.setFromCamera(mouse, camera); return deskRay; }

// ---------------------------------------------------------------- ray interaction (shared)
let hoverEntry = null;
function panelsList() { return [menu?.mesh, card?.mesh, hud?.mesh].filter((m) => m && m.visible && isVisibleChain(m)); }
function isVisibleChain(o) { while (o) { if (!o.visible) return false; o = o.parent; } return true; }
function rayPanels(ray) {
  const h = ray.intersectObjects(panelsList(), false);
  return h.length ? h[0] : null;
}
function hoverRay(ray) {
  const hp = rayPanels(ray);
  for (const p of [menu, card, hud]) if (p && (!hp || hp.object !== p.mesh) && p.hover !== -1) p.setHover(-1);
  if (hp) { const p = hp.object.userData.panel; p.setHover(p.hitIndex(hp.uv)); return { panel: true, dist: hp.distance }; }
  if (carry) { updateCarry(ray); return { dist: 3 }; }
  if (mode === 'flight') return null;
  const hits = ray.intersectObjects(placed.map((e) => e.group), true);
  const e = hits.length ? hits[0].object.userData.entry : null;
  if (e !== hoverEntry) { hoverEntry = e; if (!selected) refreshCard(); }
  return hits.length ? { dist: hits[0].distance } : null;
}
async function clickRay(ray) {
  const hp = rayPanels(ray);
  if (hp) { hp.object.userData.panel.click(hp.uv); return; }
  if (mode === 'flight') return;
  if (carry) { await dropCarry(); return; }
  const hits = ray.intersectObjects(placed.map((e) => e.group), true);
  if (!hits.length) { select(null); return; }
  const o = hits[0].object, e = o.userData.entry;
  // click on an assembled part takes it off the frame
  if (o.userData.slot && e === droneFrame && selected === droneFrame) {
    const id = detachSlot(o.userData.slot);
    const ne = await makeEntry(id); startCarry(ne); toast('Removed from frame: ' + items[id].name);
    return;
  }
  select(e);
}

// ---------------------------------------------------------------- input: VR controllers
const ctrls = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  const grip = renderer.xr.getControllerGrip(i);
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0x8fb8ff }));
  line.scale.z = 3; c.add(line);
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.03, 0.11), new THREE.MeshStandardMaterial({ color: 0x30343c, roughness: 0.6 }));
  body.position.z = 0.03; grip.add(body);
  const st = { c, grip, line, hand: null, gp: null, prevBtn: [], snapReady: true, ray: new THREE.Raycaster() };
  c.addEventListener('connected', (ev) => {
    st.hand = ev.data.handedness; st.gp = ev.data.gamepad;
    if (st.hand === 'left') { leftGrip = grip; if (!pinned) grip.add(handMenu); line.visible = false; }
  });
  c.addEventListener('disconnected', () => { st.gp = null; });
  c.addEventListener('selectstart', () => { if (st.hand === 'left' && mode !== 'flight' && !pinned) return; activeCtrl = st; clickRay(ctrlRay(st)); });
  c.addEventListener('squeezestart', () => squeezeStart(st));
  c.addEventListener('squeezeend', () => squeezeEnd(st));
  rig.add(c); rig.add(grip);
  return st;
});
let activeCtrl = null;
function ctrlRay(st) {
  const m = new THREE.Matrix4().extractRotation(st.c.matrixWorld);
  st.ray.ray.origin.setFromMatrixPosition(st.c.matrixWorld);
  st.ray.ray.direction.set(0, 0, -1).applyMatrix4(m);
  st.ray.far = 20;
  return st.ray;
}
function pressed(st, i) { const b = st.gp?.buttons[i]?.pressed; const was = st.prevBtn[i]; st.prevBtn[i] = b; return b && !was; }

renderer.xr.addEventListener('sessionstart', () => {
  camera.position.set(0, 0, 0); camera.rotation.set(0, 0, 0);
  placePanels(true);
});
renderer.xr.addEventListener('sessionend', () => {
  camera.position.set(0, EYE, 0); placePanels(false);
});

// ---------------------------------------------------------------- grab with the hand (grip button)
let panelDrag = null;
function squeezeStart(st) {
  if (mode === 'flight' || st.held) return;
  scene.updateMatrixWorld();
  const ray = ctrlRay(st);
  // grab the menu (handle or any panel) to move it, it stays where you let go
  const ph = ray.intersectObjects([handle, menu.mesh, card.mesh, guide.mesh].filter((m) => m.visible && isVisibleChain(m)), false);
  if (ph.length && renderer.xr.isPresenting) { pinned = true; st.c.attach(handMenu); panelDrag = st; menu.redraw(); return; }
  // grab an object: nearest under the ray within arm's reach + a bit
  ray.far = 3;
  const hits = ray.intersectObjects(placed.map((e) => e.group), true);
  if (!hits.length) return;
  const o = hits[0].object; let e = o.userData.entry;
  if (!e || e.item.kind === 'robot' && false) return;
  (async () => {
    if (o.userData.slot && e === droneFrame) {
      // take an installed part off the frame, in place
      const slot = o.userData.slot, wm = new THREE.Matrix4().copy(droneFrame.inner.matrixWorld).multiply(slotMatrixG(droneFrame.slots[slot].id, slot));
      const id = detachSlot(slot); e = await makeEntry(id);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(); wm.decompose(p, q, sc);
      e.group.position.copy(p).sub(new THREE.Vector3(0, e.inner.position.y, 0).applyQuaternion(q)); e.group.quaternion.copy(q);
      scene.add(e.group);
      toast('Removed from frame: ' + items[id].name);
    } else {
      const i = placed.indexOf(e); if (i >= 0) placed.splice(i, 1);
      if (e === droneFrame && e.group) { /* frame moves with everything on it */ }
    }
    e.group.traverse((m) => { if (m.isMesh) m.userData.carrying = true; });
    st.c.attach(e.group); st.held = { e, snap: null };
    select(e);
  })();
}
function updateHeld(st) {
  const h = st.held, e = h.e;
  h.snap = null;
  if (!isDrone(e.item) || !droneFrame || e === droneFrame) return;
  const p = e.group.getWorldPosition(new THREE.Vector3());
  let best = null, bd = 0.06;
  for (const s of freeSlots(e.id)) { const d = slotWorldPos(e.id, s).distanceTo(p); if (d < bd) { bd = d; best = s; } }
  h.snap = best;
  if (best) {
    if (!h.ghost || h.ghostSlot !== best) {
      if (h.ghost) scene.remove(h.ghost);
      const g = e.src.clone(true); g.traverse((m) => { if (m.isMesh) { m.material = MAT_GHOST; m.userData.carrying = true; } });
      g.matrixAutoUpdate = false; h.ghost = g; h.ghostSlot = best; scene.add(g);
    }
    droneFrame.inner.updateMatrixWorld(true);
    h.ghost.matrix.copy(droneFrame.inner.matrixWorld).multiply(slotMatrixG(e.id, best)); h.ghost.visible = true;
    const pulse = st.gp?.hapticActuators?.[0]; if (pulse && !h.buzzed) { pulse.pulse?.(0.3, 30); h.buzzed = true; }
  } else { if (h.ghost) h.ghost.visible = false; h.buzzed = false; }
}
async function squeezeEnd(st) {
  if (panelDrag === st) { scene.attach(handMenu); panelDrag = null; return; }
  const h = st.held; if (!h) return;
  st.held = null;
  const e = h.e;
  if (h.ghost) scene.remove(h.ghost);
  e.group.traverse((m) => { if (m.isMesh) m.userData.carrying = false; });
  if (h.snap && droneFrame) {
    st.c.remove(e.group);
    await attachToSlot(e.id, h.snap);
    st.gp?.hapticActuators?.[0]?.pulse?.(0.8, 80);
    toast('Installed: ' + e.item.name + ' → ' + h.snap + '. ' + (STEP_TIP[h.snap] || ''));
    select(droneFrame); refreshMenu(); saveLayout();
    return;
  }
  // let go: keep only the yaw and drop it onto whatever is below
  scene.attach(e.group);
  const yaw = new THREE.Euler().setFromQuaternion(e.group.quaternion, 'YXZ').y;
  e.group.quaternion.setFromEuler(new THREE.Euler(0, yaw, 0));
  const p = e.group.position;
  tmpRay.set(p.clone().add(new THREE.Vector3(0, 0.02, 0)), new THREE.Vector3(0, -1, 0)); tmpRay.far = 10;
  const d = tmpRay.intersectObjects(placementTargets(), true).filter((x) => !x.object.userData.carrying && !e.group.getObjectById(x.object.id));
  p.y = d.length ? d[0].point.y : 0;
  clampInRoom(p, 0.05);
  placed.push(e);
  if (e.item.kind === 'frame' && !droneFrame) droneFrame = e;
  select(e); saveLayout(); refreshMenu();
}

// ---------------------------------------------------------------- assembly guide
const STEPS = [
  { slots: ['FRAME'], t: 'Frame', d: 'Put the Source One V6 frame on the bench ("Bench + frame"). Front = the side with the camera plates, facing away from you.' },
  { slots: ['ESC'], t: 'ESC (bottom of the stack)', d: 'T-Hobby F55A 4in1 goes first on the 30.5 mm stack, battery pads to the rear. Real build: silicone grommets, 4x M3 nylon nuts; solder the 4 motor wires later.' },
  { slots: ['FC'], t: 'Flight controller (top of the stack)', d: 'Matek H743-SLIM V3 above the ESC, arrow pointing forward. Connect the 10->8 pin ESC cable before you tighten it.' },
  { slots: ['M1', 'M2', 'M3', 'M4'], t: 'Motors M1-M4', d: '4x M3x8 per motor (M3x6 is too short for 6 mm arms, longer than M3x10 hits the windings). M1 front-right, M2 rear-left, M3 front-left, M4 rear-right. Then solder the wires to the ESC pads.' },
  { slots: ['RX'], t: 'ELRS receiver', d: 'BetaFPV Nano 868 to UART6 (CRSF). Antenna out of the props.' },
  { slots: ['GPS'], t: 'GPS + compass (optional)', d: 'HGLRC M100 on the rear mast, arrow forward, away from power wires.' },
  { slots: ['TLM', 'PI', 'DCDC', 'FLOW', 'XT60'], t: 'Telemetry, Pi, DC-DC, flow, XT60 (optional)', d: 'SiK in the nose bay, Pi Zero 2 W with the 5 V DC-DC, optical flow under the nose, XT60 pigtail at the rear.' },
  { slots: ['P1', 'P2', 'P3', 'P4'], t: 'Props (always last)', d: 'CCW props on M1/M2, CW props on M3/M4, M5 nylock nuts. In real life fit props only right before flying.' },
  { slots: ['BAT'], t: 'Battery', d: 'CNHL 1300 6S on top, strap through the front slots, lead to the XT60 at the rear. Then TAKE OFF.' },
];
const STEP_TIP = {};
for (const st of STEPS) for (const sl of st.slots) STEP_TIP[sl] = 'Next: ' + (STEPS[STEPS.indexOf(st) + (st.slots.length === 1 ? 1 : 0)]?.t || 'TAKE OFF');
function stepDone(st) {
  if (st.slots[0] === 'FRAME') return !!droneFrame;
  const opt = st.slots.every((sl) => catalog.drone_assembly.optional.includes(sl));
  return droneFrame && (st.slots.every((sl) => droneFrame.slots[sl]) || (opt && STEPS.indexOf(st) < STEPS.indexOf(currentStep())));
}
function currentStep() {
  for (const st of STEPS) {
    if (st.slots[0] === 'FRAME') { if (!droneFrame) return st; continue; }
    const req = st.slots.filter((sl) => !catalog.drone_assembly.optional.includes(sl));
    if (req.length && req.some((sl) => !droneFrame?.slots[sl])) return st;
  }
  return null;
}
function drawGuide(P) {
  P.bg('rgba(16,26,22,0.92)');
  P.text('Assembly guide', 40, 56, { size: 38, bold: true });
  const cur = currentStep();
  let y = 120;
  STEPS.forEach((st, i) => {
    const done = st.slots[0] === 'FRAME' ? !!droneFrame : droneFrame && st.slots.every((sl) => droneFrame.slots[sl]);
    const isCur = st === cur;
    P.text(`${done ? '✓' : isCur ? '▶' : '○'} ${i + 1}. ${st.t}`, 40, y, { size: 28, bold: isCur, color: done ? '#6ee7a0' : isCur ? '#ffd54f' : '#cfd8e3', maxW: 820 });
    y += 46;
    if (isCur) { const n = P.wrap(st.d, 70, y, 790, { size: 25, color: '#e8edf5', maxLines: 6 }); y += n * 33 + 14; }
  });
  P.wrap(cur ? 'Grip button: grab a part with your hand. A green ghost and a buzz show the right spot; let go to fix it.' : 'Drone complete: press TAKE OFF.', 40, Math.max(y + 10, 960), 820, { size: 24, color: '#9fb3c8', maxLines: 3 });
}

const guideMarkers = [];
let gmKey = '';
function updateGuideMarkers(t) {
  const cur = mode === 'build' && droneFrame ? currentStep() : null;
  const want = cur ? cur.slots.filter((sl) => sl !== 'FRAME' && !droneFrame.slots[sl]) : [];
  const key = want.join(',') + (droneFrame ? droneFrame.uid : '');
  if (key !== gmKey) {
    gmKey = key;
    for (const m of guideMarkers) scene.remove(m);
    guideMarkers.length = 0;
    for (const sl of want) {
      const p = partForSlot(sl); if (!p) continue;
      const m = new THREE.Mesh(new THREE.TorusGeometry(0.014, 0.0025, 8, 24), new THREE.MeshBasicMaterial({ color: 0xffd54f }));
      m.userData.slot = sl; m.userData.part = p.id; scene.add(m); guideMarkers.push(m);
    }
  }
  for (const m of guideMarkers) {
    m.position.copy(slotWorldPos(m.userData.part, m.userData.slot)).add(new THREE.Vector3(0, 0.012, 0));
    m.rotation.x = Math.PI / 2; m.scale.setScalar(1 + 0.25 * Math.sin(t * 6));
    m.visible = !carry;
  }
}

// ---------------------------------------------------------------- toast
let toastT = 0;
function toast(s) { const el = $('toast'); if (!el) return; el.textContent = s; el.style.opacity = 1; toastT = performance.now() + 3500; }

// ---------------------------------------------------------------- save / load
function layoutJSON() {
  return JSON.stringify({
    v: 1, items: placed.map((e) => ({ id: e.id, p: e.group.position.toArray().map((v) => +v.toFixed(3)), r: +e.group.rotation.y.toFixed(4), anim: e.anim, slots: e === droneFrame ? Object.fromEntries(Object.entries(e.slots).map(([k, v]) => [k, v.id])) : undefined })),
  });
}
function saveLayout() { try { localStorage.setItem('vrlab_layout', layoutJSON()); } catch (e) { } }
function exportLayout() {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([layoutJSON()], { type: 'application/json' }));
  a.download = 'vrlab_layout.json'; a.click();
}
async function loadLayout(txt) {
  if (!txt) return;
  let d; try { d = JSON.parse(txt); } catch (e) { return; }
  for (const r of d.items || []) {
    if (!items[r.id]) continue;
    const e = await makeEntry(r.id);
    e.group.position.fromArray(r.p); e.group.rotation.y = r.r; e.anim = !!r.anim;
    addPlaced(e);
    if (r.slots && !droneFrame) { droneFrame = e; for (const [s, id] of Object.entries(r.slots)) if (items[id]) await attachToSlot(id, s); }
  }
  refreshMenu();
}
function clearAll() {
  if (carry) cancelCarry();
  for (const e of [...placed]) removePlaced(e);
  droneFrame = null; saveLayout(); refreshMenu(); refreshCard();
}
$('importFile')?.addEventListener('change', async (ev) => { const f = ev.target.files[0]; if (!f) return; clearAll(); await loadLayout(await f.text()); saveLayout(); });

// ---------------------------------------------------------------- per-frame
const clock = new THREE.Clock();
const tmpV = new THREE.Vector3();
function gamepadSticks() {
  const gps = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  if (!gps.length) return null;
  const g = gps[0], a = g.axes;
  const dz = (v) => (Math.abs(v) < 0.06 ? 0 : v);
  if (gpMap === 0) return { thr: -dz(a[1] || 0), yaw: dz(a[0] || 0), roll: dz(a[2] || 0), pitch: -dz(a[3] || 0), arm: g.buttons[0]?.pressed, raw: true };
  // RC transmitter in USB joystick mode, AETR: X=roll, Y=pitch, Z=throttle, rX=yaw (check in the radio's USB settings)
  return { thr: ((a[2] || 0) + 1) / 2, yaw: dz(a[3] || 0), roll: dz(a[0] || 0), pitch: dz(a[1] || 0), arm: g.buttons[0]?.pressed, raw: false, rc: true };
}
let gpArmPrev = false;

function update(dt, t) {
  const vr = renderer.xr.isPresenting;
  // --- locomotion
  if (!vr) {
    camera.rotation.set(camPitch, 0, 0);
    if (mode !== 'flight' || flightCam === 'los') {
      const sp = (keys.ShiftLeft ? 3.5 : 1.6) * dt;
      const f = new THREE.Vector3(-Math.sin(rig.rotation.y), 0, -Math.cos(rig.rotation.y));
      const r = new THREE.Vector3(-f.z, 0, f.x);
      if (mode !== 'flight') {
        if (keys.KeyW) rig.position.addScaledVector(f, sp);
        if (keys.KeyS) rig.position.addScaledVector(f, -sp);
        if (keys.KeyA) rig.position.addScaledVector(r, -sp);
        if (keys.KeyD) rig.position.addScaledVector(r, sp);
      }
    }
  } else {
    for (const st of ctrls) {
      if (!st.gp) continue;
      const ax = st.gp.axes; const x = ax[2] || 0, y = ax[3] || 0;
      if (mode !== 'flight') {
        if (st.hand === 'left' && (Math.abs(x) > 0.15 || Math.abs(y) > 0.15)) {
          const q = camera.getWorldQuaternion(new THREE.Quaternion());
          const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q); f.y = 0; f.normalize();
          const r = new THREE.Vector3(-f.z, 0, f.x);
          rig.position.addScaledVector(f, -y * 1.6 * dt).addScaledVector(r, x * 1.6 * dt);
        }
        if (st.hand === 'right') {
          if (Math.abs(x) > 0.7 && st.snapReady) { st.snapReady = false; if (carry) rotateCarried(x > 0 ? -15 : 15); else snapTurn(x > 0 ? -30 : 30); }
          if (Math.abs(x) < 0.3) st.snapReady = true;
        }
      }
      if (st.hand === 'left' && pressed(st, 5)) { menuVisible = !menuVisible; placePanels(true); }      // Y
      if (st.hand === 'right' && pressed(st, 5)) {                                                          // B
        if (mode === 'flight') resetFlight();
        else if (carry) cancelCarry(); else if (selected) { removePlaced(selected); saveLayout(); refreshMenu(); }
      }
      if (st.hand === 'right' && pressed(st, 4) && mode === 'flight') { quad.arm(sticks.thr); refreshMenu(); }   // A
    }
  }
  // --- hover / carry rays
  if (!vr) { mouseRay(); hoverRay(deskRay); }
  else {
    for (const st of ctrls) {
      if (!st.gp) continue;
      if (st.hand === 'left' && mode !== 'flight' && !pinned) { st.line.visible = false; continue; }
      if (st.held) { updateHeld(st); }
      const ray = ctrlRay(st);
      const isActive = activeCtrl ? st === activeCtrl : st.hand === 'right';
      if (!isActive && carry) continue;
      const h = hoverRay(ray);
      st.line.scale.z = h ? h.dist : 3; st.line.visible = true;
    }
  }
  // --- robots
  for (const e of placed) if (e.job) updateJob(e, dt);
  for (const e of placed) if (e.anim && e.joints) {
    e.joints.forEach((j, i) => {
      if (j.type === 'prismatic') return;
      const wheel = /wheel/.test(j.name);
      const a = wheel ? (t + e.t0) * 3 : THREE.MathUtils.clamp(j.home + 0.6 * Math.sin((t + e.t0) * (0.5 + 0.13 * i) + i * 1.3), j.lower ?? -9, j.upper ?? 9);
      setJoint(j, a);
    });
  }
  if (selected && !carry && (Math.floor(t * 10) % 3 === 0)) selBox.setFromObject(selected.group);
  updateGuideMarkers(t);
  // --- flight
  if (mode === 'flight' && quad) flightUpdate(dt, vr);
  if (toastT && performance.now() > toastT) { $('toast').style.opacity = 0; toastT = 0; }
}
function snapTurn(deg) {
  const head = camera.getWorldPosition(new THREE.Vector3());
  rig.rotation.y += deg * Math.PI / 180;
  rig.updateMatrixWorld(true);
  const head2 = camera.getWorldPosition(new THREE.Vector3());
  rig.position.add(head.sub(head2));
}

let hudT = 0;
function flightUpdate(dt, vr) {
  const q = quad;
  // sticks
  let s = { thr: 0, roll: 0, pitch: 0, yaw: 0 };
  const gp = !vr ? gamepadSticks() : null;
  if (vr) {
    for (const st of ctrls) {
      if (!st.gp) continue; const ax = st.gp.axes;
      if (st.hand === 'left') { s.thr = -(ax[3] || 0); s.yaw = ax[2] || 0; }
      if (st.hand === 'right') { s.roll = ax[2] || 0; s.pitch = -(ax[3] || 0); }
    }
    if (q.mode !== 'ALT_HOLD') s.thr = (s.thr + 1) / 2;   // spring-centred stick: centre = 50 %
  } else if (gp) {
    s = gp;
    if (q.mode === 'ALT_HOLD' && gp.rc) s.thr = s.thr * 2 - 1;
    if (q.mode !== 'ALT_HOLD' && !gp.rc) s.thr = (s.thr + 1) / 2;
    if (gp.arm && !gpArmPrev) q.arm(s.thr); gpArmPrev = gp.arm;
  } else {
    const k = (a, b) => (keys[a] ? 1 : 0) - (keys[b] ? 1 : 0);
    s.yaw = k('KeyD', 'KeyA');
    s.pitch = k('ArrowUp', 'ArrowDown') || k('KeyI', 'KeyK');
    s.roll = k('ArrowRight', 'ArrowLeft') || k('KeyL', 'KeyJ');
    if (q.mode === 'ALT_HOLD') s.thr = k('KeyW', 'KeyS');
    else { stabThrottle = THREE.MathUtils.clamp(stabThrottle + k('KeyW', 'KeyS') * dt * 0.6, 0, 1); s.thr = stabThrottle; }
  }
  Object.assign(sticks, s);
  // fixed-step physics
  const n = Math.max(1, Math.ceil(dt / 0.004));
  for (let i = 0; i < n; i++) q.step(dt / n, s, world);
  // pose the drone
  droneFrame.group.position.copy(q.pos);
  droneFrame.group.quaternion.copy(q.q);
  // spin props around motor axis
  for (const v of droneVisual) {
    const a = q.propAngle * v.dir;
    const m = new THREE.Matrix4().makeTranslation(v.axisPt.x, 0, v.axisPt.z)
      .multiply(new THREE.Matrix4().makeRotationY(a))
      .multiply(new THREE.Matrix4().makeTranslation(-v.axisPt.x, 0, -v.axisPt.z));
    v.obj.matrix.copy(m).multiply(v.base);
  }
  // camera
  if (!vr) {
    if (flightCam === 'chase') {
      const back = new THREE.Vector3(0, 0, -1).applyAxisAngle(new THREE.Vector3(0, 1, 0), q.yaw);
      const target = q.pos.clone().addScaledVector(back, 1.2).add(new THREE.Vector3(0, 0.45, 0));
      const local = rig.worldToLocal(target.clone());
      camera.position.lerp(local, Math.min(1, dt * 5));
      camera.lookAt(q.pos); camPitch = camera.rotation.x;
      camera.fov = 75;
    } else if (flightCam === 'fpv') {
      const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(-25 * Math.PI / 180, Math.PI, 0, 'YXZ'));
      const camW = q.pos.clone().add(new THREE.Vector3(0, 0.04, 0.06).applyQuaternion(q.q));
      camera.position.copy(rig.worldToLocal(camW));
      const rigQ = rig.getWorldQuaternion(new THREE.Quaternion()).invert();
      camera.quaternion.copy(rigQ.multiply(q.q.clone().multiply(tilt)));
      camera.fov = 100;
    } else {
      camera.position.set(0, EYE, 0); camera.fov = 70;
      if (keys.KeyF || !rmb) {   // keep the drone in view
        const head = camera.getWorldPosition(new THREE.Vector3());
        const d = q.pos.clone().sub(head);
        const yaw = Math.atan2(-d.x, -d.z), pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
        rig.rotation.y += angleDiff(yaw, rig.rotation.y) * Math.min(1, dt * 2);
        camPitch += (pitch - camPitch) * Math.min(1, dt * 2);
      }
      camera.rotation.set(camPitch, 0, 0);
    }
    camera.updateProjectionMatrix();
  }
  hudT += dt; if (hudT > 0.1) { hudT = 0; hud.redraw(); }
}
function angleDiff(a, b) { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; }

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (window.__READY__) update(dt, clock.elapsedTime);
  renderer.render(scene, camera);
});

// expose for tests
window.__RC = THREE.Raycaster;
window.__lab = { startJob,  updateHeld, squeezeStart, squeezeEnd, pinMenu, currentStep, guide: () => guide,  hoverRay, clickRay, slotWorldPos, get droneFrame() { return droneFrame; }, get carry() { return carry; }, detachSlot, spawn, enterFlight, exitFlight, autoAssemble, ensureBench, placed, items: () => items, get quad() { return quad; }, get mode() { return mode; }, dropCarry, select, camera, rig, renderer, scene, keys, update, assemblyStatus, droneMass, hud: () => hud, menu: () => menu, card: () => card, setTab: (t) => { tab = t; menu.redraw(); }, setCam: (c) => { flightCam = c; } };


// ---------------------------------------------------------------- auto-enter VR when launched as an installed app (TWA / PWA)
const APP_MODE = /[?&](vr|app)=1/.test(location.search) || document.referrer.startsWith('android-app://') ||
  ['standalone', 'fullscreen', 'minimal-ui'].some((m) => window.matchMedia?.(`(display-mode: ${m})`).matches);
let autoTried = false;
async function enterVR() {
  if (renderer.xr.isPresenting || !navigator.xr) return false;
  try {
    if (!(await navigator.xr.isSessionSupported('immersive-vr'))) return false;
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'] });
    await renderer.xr.setSession(session);
    $('tapvr')?.remove();
    return true;
  } catch (e) { console.warn('enterVR', e); return false; }
}
async function autoEnter() {
  if (!APP_MODE || autoTried) return;
  autoTried = true;
  if (await enterVR()) return;
  // browsers usually want a user gesture first: any click / trigger on the page enters VR
  const d = document.createElement('div'); d.id = 'tapvr';
  d.textContent = 'Press the trigger (or click) to enter VR';
  d.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;font:600 28px Segoe UI,Arial,sans-serif;color:#fff;background:rgba(15,20,28,.75);z-index:50;cursor:pointer';
  document.body.appendChild(d);
  const go = async () => { if (await enterVR()) { for (const ev of ['pointerdown', 'click', 'keydown']) window.removeEventListener(ev, go, true); } };
  for (const ev of ['pointerdown', 'click', 'keydown']) window.addEventListener(ev, go, true);
}
renderer.xr.addEventListener('sessionend', () => { if (APP_MODE) { autoTried = false; setTimeout(autoEnter, 300); } });

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
init().catch((e) => { console.error(e); status('Error: ' + e.message + ' (run start.bat, do not double-click index.html)'); });
