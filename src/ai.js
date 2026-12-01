export function aiInput(car, track, sampleIndex, lateral, allCars = []) {
  const n = track.samples.length;
  const sample = track.samples[sampleIndex];
  const state = car.state;
  const spacing = track.length / n;
  const speed = Math.max(0, state.vx);

  // Steering look-ahead stays closer when drifting off-line so the car aims smoothly back to centerline
  const edge = sample.width * 0.36;
  const offCenter = Math.abs(lateral) > edge;
  const steerLook = offCenter ? 8 + speed * 0.22 : 11 + speed * 0.34;
  const steerSteps = Math.max(3, Math.round(steerLook / spacing));
  const ahead = track.samples[(sampleIndex + steerSteps) % n];

  // Braking look-ahead scans the braking zone ahead and uses max curvature
  const brakeHorizon = Math.max(12, Math.round((24 + speed * 1.15) / spacing));
  let maxCurv = sample.curvature;
  for (let k = 1; k <= brakeHorizon; k += 1) {
    const s = track.samples[(sampleIndex + k) % n];
    if (s.curvature > maxCurv) maxCurv = s.curvature;
  }

  const mu = state.spec.mu * car.skill;
  const corner = Math.sqrt((mu * 9.81 * 0.76) / Math.max(maxCurv, 0.0022));
  let target = Math.min((state.spec.topKmh / 3.6) * 0.96, corner);

  // When off-center near the edge, steer toward the centerline ahead rather than the far apex
  const targetX = offCenter ? ahead.x - ahead.rx * Math.sign(lateral) * 1.2 : ahead.x;
  const targetZ = offCenter ? ahead.z - ahead.rz * Math.sign(lateral) * 1.2 : ahead.z;
  const desired = Math.atan2(targetX - state.x, targetZ - state.z);
  let error = desired - state.yaw;
  error = Math.atan2(Math.sin(error), Math.cos(error));
  let steer = clamp(error * 2.4, -1, 1);

  let throttle = 0;
  let brake = 0;

  // Collision avoidance & overtaking logic against other cars
  for (const other of allCars) {
    if (other === car) continue;
    const dx = other.state.x - state.x;
    const dz = other.state.z - state.z;
    const forwardDist = Math.sin(state.yaw) * dx + Math.cos(state.yaw) * dz;
    const sideDist = Math.cos(state.yaw) * dx - Math.sin(state.yaw) * dz;

    if (forwardDist > 0.5 && forwardDist < 22 && Math.abs(sideDist) < 3.2) {
      const overtakeDir = sideDist >= 0 ? -1 : 1;
      const avoidUrgency = 1 - forwardDist / 22;
      steer = clamp(steer + overtakeDir * avoidUrgency * 0.55, -1, 1);

      if (forwardDist < 12 && state.vx > other.state.vx) {
        target = Math.min(target, other.state.vx * 0.95);
      }
    }
  }

  if (state.vx > target + 1.0) {
    brake = clamp((state.vx - target) / 10, 0, 1);
  } else {
    throttle = clamp(0.32 + (target - state.vx) / 7, 0, 1);
  }

  // Modulate speed when recovering from near track edge
  if (offCenter) {
    if (state.vx > 24) brake = Math.max(brake, 0.35);
    throttle = Math.min(throttle, 0.6);
  }

  return { throttle, brake, steer, handbrake: false, tc: true };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
