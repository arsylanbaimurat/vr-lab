// Quadcopter flight model driven by the parts the user assembled.
// Body axes (glTF, as exported from the Blender model): front = +Z, up = +Y, right = -X.
import * as THREE from 'three';

const G = 9.81;
const D2R = Math.PI / 180;

export const MODES = ['ALT_HOLD', 'STABILIZE', 'ACRO'];

export class Quad {
  constructor(params) {
    this.p = params;              // {mass_kg, motors, max_thrust_n, max_current_a, cells, capacity_mah, v_full, v_empty, extra_current_a}
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.q = new THREE.Quaternion();
    this.yaw = 0; this.pitch = 0; this.roll = 0;   // used by self-levelling modes
    this.rates = new THREE.Vector3();             // body rates (acro)
    this.armed = false; this.crashed = false; this.landed = true;
    this.mode = 'ALT_HOLD';
    this.throttle = 0;            // 0..1 actual motor command
    this.used_mah = 0; this.t = 0; this.current = 0; this.voltage = params.v_full;
    this.maxAlt = 0; this.maxSpeed = 0; this.msg = '';
    this.propAngle = 0;
  }
  get soc() { return Math.max(0, 1 - this.used_mah / this.p.capacity_mah); }
  get twr() { return this.p.motors * this.p.max_thrust_n / (this.p.mass_kg * G); }
  hoverThrottle() { return Math.sqrt(this.p.mass_kg * G / (this.p.motors * this.p.max_thrust_n * this.sagFactor())); }
  sagFactor() { return Math.pow(Math.max(this.voltage, 1) / this.p.v_full, 2); }

  reset(pos, yaw) {
    this.pos.copy(pos); this.vel.set(0, 0, 0); this.yaw = yaw; this.pitch = 0; this.roll = 0;
    this.q.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ'));
    this.rates.set(0, 0, 0); this.armed = false; this.crashed = false; this.landed = true; this.throttle = 0;
    this.altTarget = pos.y; this.msg = '';
  }
  arm(stickThrottle) {
    if (this.crashed) { this.msg = 'Crashed: press Reset'; return; }
    if (this.armed) { this.armed = false; this.msg = ''; return; }
    if (this.voltage <= this.p.v_empty) { this.msg = 'Battery empty'; return; }
    if (this.mode !== 'ALT_HOLD' && stickThrottle > 0.08) { this.msg = 'Lower the throttle first'; return; }
    this.armed = true; this.altTarget = this.pos.y; this.msg = '';
  }

  // sticks: thr (-1..1 for ALT_HOLD climb rate, 0..1 for others), roll, pitch, yaw (-1..1)
  step(dt, s, world) {
    const P = this.p;
    this.t += dt;
    // --- attitude
    if (this.mode === 'ACRO') {
      const rmax = 500 * D2R, ymax = 300 * D2R;
      const w = new THREE.Vector3(s.pitch * rmax, -s.yaw * ymax, s.roll * rmax); // body x=pitch, y=yaw, z=roll
      if (!this.armed) w.set(0, 0, 0);
      const dq = new THREE.Quaternion().setFromAxisAngle(w.clone().normalize(), w.length() * dt);
      if (w.lengthSq() > 0) this.q.multiply(dq).normalize();
      const e = new THREE.Euler().setFromQuaternion(this.q, 'YXZ');
      this.yaw = e.y; this.pitch = e.x; this.roll = e.z;
    } else {
      const amax = 35 * D2R, tau = 0.09;
      const tp = this.armed ? s.pitch * amax : 0, tr = this.armed ? s.roll * amax : 0;
      this.pitch += (tp - this.pitch) * Math.min(1, dt / tau);
      this.roll += (tr - this.roll) * Math.min(1, dt / tau);
      if (this.armed && !this.landed) this.yaw -= s.yaw * 200 * D2R * dt;
      else if (this.armed) this.yaw -= s.yaw * 120 * D2R * dt;
      this.q.setFromEuler(new THREE.Euler(this.pitch, this.yaw, this.roll, 'YXZ'));
    }
    // --- throttle
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.q);
    let cmd = 0;
    if (this.armed) {
      if (this.mode === 'ALT_HOLD') {
        const climb = Math.abs(s.thr) < 0.08 ? 0 : s.thr * 2.5;       // m/s
        if (this.landed && s.thr < 0.1) { this.altTarget = this.pos.y; cmd = 0.12; }
        else {
          this.altTarget += climb * dt;
          const err = this.altTarget - this.pos.y;
          const accDes = 4.0 * err - 2.8 * this.vel.y;                // PD on altitude
          const thrustDes = this.p.mass_kg * (G + accDes) / Math.max(0.5, up.y);
          const tmax = P.motors * P.max_thrust_n * this.sagFactor();
          cmd = Math.sqrt(THREE.MathUtils.clamp(thrustDes / tmax, 0, 1));
          if (climb !== 0 && Math.abs(err) > 1.5) this.altTarget = this.pos.y + Math.sign(err) * 1.5;
        }
      } else {
        cmd = THREE.MathUtils.clamp(s.thr, 0, 1);
      }
      cmd = Math.max(cmd, 0.06);   // idle spin when armed
    }
    this.throttle += (cmd - this.throttle) * Math.min(1, dt / 0.03);   // motor lag
    // --- battery
    const thrust = this.armed ? P.motors * P.max_thrust_n * this.throttle * this.throttle * this.sagFactor() : 0;
    const iMotors = Math.min(P.motors * P.max_current_a, 0.48 * Math.pow(thrust, 1.5));
    this.current = iMotors + P.extra_current_a;
    this.used_mah += this.current * dt / 3.6;
    const cells = P.cells, vCellFull = P.v_full / cells, vCellEmpty = P.v_empty / cells;
    const ocv = cells * (vCellEmpty - 0.2 + (vCellFull - vCellEmpty + 0.2) * Math.pow(this.soc, 0.55));
    this.voltage = ocv - this.current * 0.012 * cells;
    if (this.armed && ocv < P.v_empty) { this.armed = false; this.msg = 'Battery cut-off ' + P.v_empty.toFixed(1) + ' V'; }
    // --- translation
    const acc = up.clone().multiplyScalar(thrust / P.mass_kg);
    acc.y -= G;
    const sp = this.vel.length();
    acc.addScaledVector(this.vel, -(0.05 + 0.035 * sp) / P.mass_kg * 1.0);
    this.vel.addScaledVector(acc, dt);
    const prev = this.pos.clone();
    this.pos.addScaledVector(this.vel, dt);
    // --- collisions
    this.collide(prev, world);
    this.maxAlt = Math.max(this.maxAlt, this.pos.y - world.floorY);
    this.maxSpeed = Math.max(this.maxSpeed, this.vel.length());
    this.propAngle += this.throttle * 9000 * D2R * dt;
  }

  collide(prev, world) {
    const r = 0.14;
    const impact = (n) => {
      const vn = -this.vel.dot(n);
      if (vn > 3.0 && this.armed) { this.crash('Impact ' + vn.toFixed(1) + ' m/s'); }
      if (vn > 0) this.vel.addScaledVector(n, vn * 1.25);   // small bounce
    };
    const b = world.bounds;
    // walls / ceiling
    if (this.pos.x < b.min.x + r) { this.pos.x = b.min.x + r; impact(new THREE.Vector3(1, 0, 0)); }
    if (this.pos.x > b.max.x - r) { this.pos.x = b.max.x - r; impact(new THREE.Vector3(-1, 0, 0)); }
    if (this.pos.z < b.min.z + r) { this.pos.z = b.min.z + r; impact(new THREE.Vector3(0, 0, 1)); }
    if (this.pos.z > b.max.z - r) { this.pos.z = b.max.z - r; impact(new THREE.Vector3(0, 0, -1)); }
    if (this.pos.y > b.max.y - 0.08) { this.pos.y = b.max.y - 0.08; impact(new THREE.Vector3(0, -1, 0)); }
    // obstacles (axis-aligned boxes of placed objects)
    let ground = world.floorY;
    for (const box of world.boxes) {
      const inXZ = this.pos.x > box.min.x - 0.02 && this.pos.x < box.max.x + 0.02 && this.pos.z > box.min.z - 0.02 && this.pos.z < box.max.z + 0.02;
      if (inXZ && prev.y >= box.max.y - 0.02) { ground = Math.max(ground, box.max.y); continue; }
      const ex = box.clone().expandByScalar(r * 0.7);
      if (ex.containsPoint(this.pos) && !(prev.y >= box.max.y - 0.02)) {
        // push out along the smallest penetration axis
        const d = [this.pos.x - ex.min.x, ex.max.x - this.pos.x, this.pos.z - ex.min.z, ex.max.z - this.pos.z, ex.max.y - this.pos.y];
        const i = d.indexOf(Math.min(...d));
        const n = [new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)][i];
        this.pos.addScaledVector(n, d[i] + 0.001);
        impact(n);
      }
    }
    // ground / table tops
    this.landed = false;
    if (this.pos.y <= ground) {
      const vd = -this.vel.y;
      if (vd > 3.5 && this.armed) this.crash('Hard landing ' + vd.toFixed(1) + ' m/s');
      this.pos.y = ground; if (this.vel.y < 0) this.vel.y = 0;
      this.vel.x *= 0.85; this.vel.z *= 0.85;
      this.landed = true;
      if (!this.armed || this.crashed) { this.pitch *= 0.8; this.roll *= 0.8; this.q.setFromEuler(new THREE.Euler(this.pitch, this.yaw, this.roll, 'YXZ')); }
      if (this.mode === 'ACRO' && this.armed) { /* keep attitude */ }
    }
    this.groundY = ground;
  }
  crash(why) { this.crashed = true; this.armed = false; this.msg = 'CRASH: ' + why; }
}
