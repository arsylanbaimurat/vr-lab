import puppeteer from 'puppeteer';
const b = await puppeteer.launch({ headless: 'new', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
const p = await b.newPage(); await p.setViewport({ width: 1400, height: 850 });
p.on('pageerror', e => console.log('pageerror', e.message));
await p.evaluateOnNewDocument(() => { window.__TEST__ = true; localStorage.clear(); });
await p.goto('http://localhost:8123/index.html');
await p.waitForFunction('window.__READY__', { timeout: 120000 });
const r = await p.evaluate(async () => {
  const L = window.__lab; const T = L.camera.constructor; 
  L.rig.position.set(0, 0, 3); await L.ensureBench();
  const out = [];
  const THREEray = (o, d) => { const rc = new (L.scene.constructor.__rc || Object)(); return rc; };
  // build a raycaster from the scene's three instance via the hover API: reuse camera
  for (const [id, n] of [['motor_xing2_2207_1855kv', 4], ['prop_gemfan_51433_ccw', 2], ['prop_gemfan_51433_cw', 2], ['esc_thobby_f55a_proii', 1], ['fc_matek_h743_slim_v3', 1], ['battery_cnhl_1300_6s', 1], ['rx_elrs_betafpv_nano_868', 1]]) {
    for (let k = 0; k < n; k++) {
      await L.spawn(id);
      const slot = L.carry && Object.keys(L.items()[id].slots).find(s => !L.droneFrame.slots[s]);
      const target = L.slotWorldPos(id, slot);
      const ray = new window.__RC();
      ray.set(target.clone().add(target.clone().set(0, 0.6, 0)), target.clone().set(0, -1, 0));
      L.hoverRay(ray);
      out.push(slot + ':' + L.carry.snapSlot);
      await L.clickRay(ray);
    }
  }
  return { out, st: L.assemblyStatus(), mass: L.droneMass() };
});
console.log(JSON.stringify(r));
await new Promise(r => setTimeout(r, 500));
await p.evaluate(() => { const L = window.__lab; const f = L.droneFrame.group.position; L.camera.position.set(0, 0, 0); L.rig.position.set(f.x + 0.35, f.y + 0.25, f.z + 0.35); L.rig.rotation.y = Math.PI / 4; L.camera.rotation.set(-0.5, 0, 0); document.querySelector('#toast').remove(); });
await p.keyboard.press('Tab');
await new Promise(r => setTimeout(r, 800));
await p.screenshot({ path: '/tmp/w/s7_snap.jpg', type: 'jpeg', quality: 85 });
await b.close();
