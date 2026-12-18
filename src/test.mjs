import puppeteer from 'puppeteer';
const b = await puppeteer.launch({ headless: 'new', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--window-size=1400,850'] });
const p = await b.newPage(); await p.setViewport({ width: 1400, height: 850 });
p.on('console', m => console.log('console:', m.type(), m.text().slice(0, 300)));
p.on('pageerror', e => console.log('pageerror', e.message));
await p.evaluateOnNewDocument(() => { window.__TEST__ = true; localStorage.clear(); });
await p.goto('http://localhost:8123/index.html');
await p.waitForFunction('window.__READY__', { timeout: 120000 });
await new Promise(r => setTimeout(r, 1500));
await p.screenshot({ path: '/tmp/w/s1_empty.jpg', type: 'jpeg', quality: 80 });
const step = process.argv[2] || 'all';
await p.evaluate(async () => {
  const L = window.__lab;
  // place a few things programmatically
  const put = async (id, x, z, r = 0) => { await L.spawn(id); const e = L.placed.length; const c = window.__lab; };
});
// spawn via the API then drop at positions
async function place(id, x, z, r = 0, y = 0) {
  await p.evaluate(async (id, x, z, r, y) => {
    const L = window.__lab; await L.spawn(id);
    // simulate pointing: directly set position, then drop
    const st = L; await new Promise(res => setTimeout(res, 50));
    const carryEntry = L.scene.children.find(o => o.name === 'placed_' + id && !L.placed.includes(o.userData.entry));
    carryEntry.position.set(x, y, z); carryEntry.rotation.y = r;
    window.__noRay = true;
    await L.dropCarry();
  }, id, x, z, r, y);
}
await p.evaluate(() => { window.__lab.rig.position.set(0, 0, 3.5); });
await place('table_white', -1.2, 0.5);
await place('kuka_kr6_r900_sixx', 1.2, 0.3, -0.6);
await place('ur5e', 0.0, -0.8);
await place('rack_blue_bins', -3.4, -1);
const res = await p.evaluate(async () => { const L = window.__lab; await L.autoAssemble(); return { st: L.assemblyStatus(), mass: L.droneMass(), n: L.placed.length }; });
console.log(JSON.stringify(res));
await new Promise(r => setTimeout(r, 800));
await p.screenshot({ path: '/tmp/w/s2_layout.jpg', type: 'jpeg', quality: 80 });
await b.close();
