import puppeteer from 'puppeteer';
const b = await puppeteer.launch({ headless: 'new', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
const p = await b.newPage(); await p.setViewport({ width: 1400, height: 850 });
p.on('pageerror', e => console.log('pageerror', e.message));
p.on('console', m => { if (m.type() === 'error') console.log('console', m.text()); });
await p.evaluateOnNewDocument(() => { window.__TEST__ = true; localStorage.clear(); });
await p.goto('http://localhost:8123/index.html');
await p.waitForFunction('window.__READY__', { timeout: 120000 });
const ids = ['kuka_kr6_r900_sixx','ur5e','franka_fr3','fanuc_lrmate200id','kinova_gen3_7dof','kuka_lbr_iiwa_14_r820','fanuc_crx10ia_l','turtlebot3_waffle_pi'];
await p.evaluate(async (ids) => {
  const L = window.__lab;
  for (let k = 0; k < ids.length; k++) {
    await L.spawn(ids[k]);
    const g = L.scene.children.find(o => o.name === 'placed_' + ids[k] && !L.placed.includes(o.userData.entry));
    g.position.set(-2.8 + k * 0.8, 0, -1.5); g.rotation.y = 0.3;
    window.__noRay = true; await L.dropCarry();
  }
  L.select(null);
  L.rig.position.set(0, 0, 1.6);
  document.dispatchEvent(new KeyboardEvent('keydown', {code: 'Tab'}));
}, ids);
await p.keyboard.press('Tab');
await new Promise(r => setTimeout(r, 1200));
await p.screenshot({ path: '/tmp/w/s3_robots.jpg', type: 'jpeg', quality: 80 });
await b.close();
