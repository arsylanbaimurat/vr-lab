// Canvas-texture panels that work the same with a mouse and with a VR controller ray.
import * as THREE from 'three';

export class Panel {
  constructor(wPx, hPx, wM, name) {
    this.W = wPx; this.H = hPx;
    this.canvas = document.createElement('canvas');
    this.canvas.width = wPx; this.canvas.height = hPx;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: true, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(wM, wM * hPx / wPx), mat);
    this.mesh.name = name || 'panel';
    this.mesh.userData.panel = this;
    this.mesh.renderOrder = 10;
    this.regions = [];
    this.hover = -1;
    this.drawFn = null;
  }
  setDraw(fn) { this.drawFn = fn; this.redraw(); }
  redraw() {
    const c = this.ctx;
    c.clearRect(0, 0, this.W, this.H);
    this.regions = [];
    if (this.drawFn) this.drawFn(this);
    this.tex.needsUpdate = true;
  }
  bg(color = 'rgba(18,22,30,0.92)', r = 28) {
    const c = this.ctx; c.fillStyle = color; rr(c, 0, 0, this.W, this.H, r); c.fill();
  }
  text(s, x, y, { size = 28, color = '#e8edf5', bold = false, align = 'left', maxW } = {}) {
    const c = this.ctx;
    c.font = `${bold ? '700' : '400'} ${size}px "Segoe UI", Roboto, Arial, sans-serif`;
    c.fillStyle = color; c.textAlign = align; c.textBaseline = 'middle';
    if (maxW) s = fit(c, s, maxW);
    c.fillText(s, x, y);
  }
  wrap(s, x, y, w, { size = 24, color = '#cfd8e3', lh = 1.3, maxLines = 6 } = {}) {
    const c = this.ctx;
    c.font = `400 ${size}px "Segoe UI", Roboto, Arial, sans-serif`;
    c.fillStyle = color; c.textAlign = 'left'; c.textBaseline = 'middle';
    const words = String(s).split(' '); let line = ''; let n = 0;
    for (const wd of words) {
      const t = line ? line + ' ' + wd : wd;
      if (c.measureText(t).width > w && line) { c.fillText(line, x, y + n * size * lh); n++; line = wd; if (n >= maxLines) return n; }
      else line = t;
    }
    if (line) { c.fillText(line, x, y + n * size * lh); n++; }
    return n;
  }
  button(x, y, w, h, label, cb, { active = false, disabled = false, size = 26, color } = {}) {
    const c = this.ctx; const idx = this.regions.length;
    const hov = idx === this.hover && !disabled;
    c.fillStyle = disabled ? 'rgba(70,76,88,0.6)' : active ? (color || '#2f7de1') : hov ? '#3a4558' : 'rgba(48,56,72,0.95)';
    rr(c, x, y, w, h, 12); c.fill();
    if (hov) { c.strokeStyle = '#8fb8ff'; c.lineWidth = 3; rr(c, x, y, w, h, 12); c.stroke(); }
    this.text(label, x + w / 2, y + h / 2 + 1, { size, color: disabled ? '#8a93a3' : '#ffffff', align: 'center', maxW: w - 16 });
    this.regions.push({ x, y, w, h, cb: disabled ? null : cb });
  }
  hitIndex(uv) {
    const px = uv.x * this.W, py = (1 - uv.y) * this.H;
    for (let i = this.regions.length - 1; i >= 0; i--) {
      const r = this.regions[i];
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return i;
    }
    return -1;
  }
  setHover(i) { if (i !== this.hover) { this.hover = i; this.redraw(); } }
  click(uv) {
    const i = this.hitIndex(uv);
    if (i >= 0 && this.regions[i].cb) { this.regions[i].cb(); return true; }
    return false;
  }
}

function rr(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}
function fit(c, s, w) {
  s = String(s);
  if (c.measureText(s).width <= w) return s;
  while (s.length > 1 && c.measureText(s + '…').width > w) s = s.slice(0, -1);
  return s + '…';
}
