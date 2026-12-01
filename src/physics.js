const WHEEL_R = 0.34;
const G = 9.81;

function buildGearRatios(topMps, redline, finalDrive) {
  const topGear = (redline / 9.549296) * WHEEL_R / topMps / finalDrive;
  const relative = [3.55, 2.28, 1.66, 1.29, 1.05, 0.88, 0.74];
  const scale = topGear / relative[relative.length - 1];
  return relative.map((ratio) => ratio * scale);
}

// Deprecated: Use torque curve interpolation when available.
function torqueMul(rpmFraction, lowEnd) {
  const u = Math.max(0, Math.min(1, rpmFraction));
  let mul = 0.7 + 0.3 * Math.sin(Math.min(1, u * 1.12) * Math.PI);
  if (u < 0.3) mul *= 1 + (lowEnd - 1) * (1 - u / 0.3);
  return mul;
}

// Interpolates torque (Nm) from a torque curve table defined in spec.torqueCurve.
// torqueCurve is an array of { rpm: number, torque: number } sorted by rpm.
function getTorque(spec, rpm) {
  if (!spec.torqueCurve || spec.torqueCurve.length === 0) {
    return spec.torqueNm;
  }
  const curve = spec.torqueCurve;
  // If rpm is below first point, clamp to first torque.
  if (rpm <= curve[0].rpm) return curve[0].torque;
  // If above last point, clamp to last torque.
  if (rpm >= curve[curve.length - 1].rpm) return curve[curve.length - 1].torque;
  // Find surrounding points.
  for (let i = 0; i < curve.length - 1; i++) {
    const p1 = curve[i];
    const p2 = curve[i + 1];
    if (rpm >= p1.rpm && rpm <= p2.rpm) {
      const t = (rpm - p1.rpm) / (p2.rpm - p1.rpm);
      return p1.torque + t * (p2.torque - p1.torque);
    }
  }
  return spec.torqueNm; // fallback safety
}

export function createState(spec, pose) {
  const wheelbase = spec.wheelbase;
  return {
    spec,
    x: pose.x,
    z: pose.z,
    yaw: pose.yaw,
    vx: 0,
    vy: 0,
    yawRate: 0,
    gear: 1,
    gears: buildGearRatios(spec.topKmh / 3.6, spec.redline, spec.finalDrive),
    shiftTimer: 0,
    justShifted: false,
    rpm: 900,
    wheelAngle: 0,
    ax: 0,
    ay: 0,
    slip: 0,
    a: (1 - spec.frontBias) * wheelbase,
    b: spec.frontBias * wheelbase,
    inertia: spec.mass * (wheelbase * 0.42) ** 2,
    topMps: spec.topKmh / 3.6,
  };
}

export function stepVehicle(state, input, dt, muScale = 1) {
  state.justShifted = false;
  const spec = state.spec;
  const throttle = input.throttle;
  const brake = input.brake;
  const handbrake = input.handbrake;
  const tc = input.tc && !handbrake;
  state.shiftTimer = Math.max(0, state.shiftTimer - dt);

  const speed = Math.abs(state.vx);
  if (speed < 1.6) state.gear = 1;
  const ratio = state.gears[state.gear - 1];
  let rpm = (speed / WHEEL_R) * ratio * spec.finalDrive * 9.549296;
  if (state.shiftTimer <= 0 && speed > 2) {
    if (state.gear < state.gears.length && rpm > spec.redline * 0.96 && throttle > 0.4) {
      state.gear += 1;
      state.shiftTimer = 0.18;
      state.justShifted = true;
      rpm = (speed / WHEEL_R) * state.gears[state.gear - 1] * spec.finalDrive * 9.549296;
    } else if (state.gear > 1 && rpm < spec.redline * 0.34) {
      state.gear -= 1;
      state.shiftTimer = 0.14;
      state.justShifted = true;
      rpm = (speed / WHEEL_R) * state.gears[state.gear - 1] * spec.finalDrive * 9.549296;
    }
  }
  state.rpm = Math.max(900, Math.min(rpm, spec.redline));

  const liveRatio = state.gears[state.gear - 1];
  const mu = spec.mu * muScale * (handbrake ? 0.92 : 1);
  const maxSteer = 0.52 / (1 + speed * 0.038);
  const delta = input.steer * maxSteer;
  state.wheelAngle = delta;

  const af = Math.atan2(state.vy + state.yawRate * state.a, Math.max(1.2, state.vx)) - delta;
  const ar = Math.atan2(state.vy - state.yawRate * state.b, Math.max(1.2, state.vx));
  state.slip = Math.max(Math.abs(af), Math.abs(ar));

  const nFront = spec.mass * G * spec.frontBias;
  const nRear = spec.mass * G * (1 - spec.frontBias);
  const cf = (nFront * mu) / 0.11;
  const cr = (nRear * mu) / (handbrake ? 0.45 : 0.11);
  let fyFront = -cf * af;
  let fyRear = -cr * ar;
  const rearMu = handbrake ? mu * 0.28 : mu;
  fyFront = clamp(fyFront, -mu * nFront, mu * nFront);
  fyRear = clamp(fyRear, -rearMu * nRear, rearMu * nRear);

  const currentRpm = state.rpm;
  const mul = torqueMul(Math.max(currentRpm, 1100) / spec.redline, spec.lowEnd);
  let drive = 0;
  if (throttle > 0) {
    const engineTorque = getTorque(spec, currentRpm);
    drive = (throttle * engineTorque * mul * liveRatio * spec.finalDrive * 0.92) / WHEEL_R;
    if (state.shiftTimer > 0.08) drive *= 0.45;
    if (state.vx > state.topMps) drive = 0;
  } else if (brake > 0 && state.vx <= 0.3) {
    // Reverse gear when stopped or rolling backwards
    const revTorque = spec.torqueNm * 0.85;
    drive = -(brake * revTorque * 3.4 * spec.finalDrive * 0.9) / WHEEL_R;
    if (state.vx < -10) drive = 0;
  }
  const rearGrip = nRear * (tc ? mu * 1.02 : mu * 1.28);
  drive = clamp(drive, -rearGrip, rearGrip);

  let fx = drive - fyFront * Math.sin(delta);
  const dragK = 0.5 * 1.225 * spec.cd * spec.area;
  fx -= dragK * state.vx * Math.abs(state.vx);
  if (Math.abs(state.vx) > 0.25) fx -= spec.mass * G * 0.012 * Math.sign(state.vx);
  if (throttle === 0 && brake === 0 && state.vx > 3) {
    fx -= (spec.torqueNm * 0.16 * liveRatio * spec.finalDrive) / WHEEL_R;
  }
  if (state.vx > 0.35 && brake > 0) {
    fx -= brake * spec.mass * G * spec.brakeG;
  } else if (state.vx < -0.35 && throttle > 0) {
    fx += throttle * spec.mass * G * spec.brakeG;
  }
  if (handbrake && state.vx > 1) fx -= spec.mass * 5.5;
  if (state.vx < -9) fx = Math.max(0, fx);
  fx = clamp(fx, -mu * spec.mass * G, mu * spec.mass * G);

  const fy = fyFront * Math.cos(delta) + fyRear;
  let ax = fx / spec.mass + state.yawRate * state.vy;
  let ay = fy / spec.mass - state.yawRate * state.vx;
  ax = clamp(ax, -40, 40);
  ay = clamp(ay, -40, 40);
  const yawAcc = (state.a * fyFront * Math.cos(delta) - state.b * fyRear) / state.inertia;

  state.vx += ax * dt;
  state.vy += ay * dt;
  state.yawRate += yawAcc * dt;
  if (Math.abs(state.vx) < 3.5) {
    const blend = Math.abs(state.vx) / 3.5;
    const kinematic = (state.vx / spec.wheelbase) * Math.tan(delta);
    state.yawRate = state.yawRate * blend + kinematic * (1 - blend);
    state.vy *= blend;
  }
  if (Math.abs(state.vx) < 0.08 && throttle === 0 && brake === 0) state.vx = 0;
  state.yaw += state.yawRate * dt;
  state.x += (Math.sin(state.yaw) * state.vx + Math.cos(state.yaw) * state.vy) * dt;
  state.z += (Math.cos(state.yaw) * state.vx - Math.sin(state.yaw) * state.vy) * dt;
  state.ax = ax;
  state.ay = ay;

  if (!Number.isFinite(state.vx) || !Number.isFinite(state.x)) {
    state.vx = 0;
    state.vy = 0;
    state.yawRate = 0;
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
