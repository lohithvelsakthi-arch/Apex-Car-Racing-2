import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { gridOrder } from "./cars.js";
import { createState, stepVehicle } from "./physics.js";
import { createTrack, nearestSample, poseOnTrack } from "./track.js";
import { createCarVisual, updateCarVisual } from "./carVisual.js";
import { aiInput } from "./ai.js";
import { createAudio } from "./audio.js";

const LAPS = 2;
const DRIVERS = ["Adler", "Costa", "Berg", "Iyer", "Nwosu", "Sato"];
const SKILL = [0.95, 0.93, 0.94, 0.92, 0.91, 0.9];

const menu = document.querySelector("#menu");
const hud = document.querySelector("#hud");
const roster = document.querySelector("#roster");
const dossier = document.querySelector("#dossier");
const startBtn = document.querySelector("#start");
const raceAgainBtn = document.querySelector("#race-again");
const againBtn = document.querySelector("#again");
const countdownEl = document.querySelector("#countdown");
const pauseEl = document.querySelector("#pause");
const finishEl = document.querySelector("#finish");
const bootEl = document.querySelector("#boot");
const mapCanvas = document.querySelector("#map");
const mapCtx = mapCanvas.getContext("2d");

const keys = new Set();
const audio = createAudio();
let selected = 0;
let mode = "menu";
let traction = true;
let muted = false;
let cameraMode = 0;
let menuAngle = 0.8;
let raceTime = 0;
let countdown = 0;
let countdownBeepStage = -1;
let racers = [];
let track;
let mapProj;
let ring;
let sun;
let camera;
let renderer;
let scene;

const rosterCars = gridOrder();

try {
  boot();
} catch (error) {
  bootEl.textContent = `The circuit failed to start: ${error.message}`;
  console.error(error);
}

function boot() {
  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xc5d4e4, 140, 980);
  camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.1, 2800);
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  document.body.prepend(renderer.domElement);

  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(1900, 28, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: "varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
      fragmentShader: "varying vec3 vP; void main(){ float h=normalize(vP).y; vec3 top=vec3(0.31,0.52,0.78); vec3 hor=vec3(0.93,0.78,0.64); gl_FragColor=vec4(mix(hor, top, smoothstep(-0.02,0.45,h)),1.0); }",
    }),
  );
  scene.add(sky);

  scene.add(new THREE.HemisphereLight(0xd5e4f5, 0x3d5c34, 0.9));
  scene.add(new THREE.AmbientLight(0xffffff, 0.22));
  sun = new THREE.DirectionalLight(0xfff3df, 3.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -70;
  sun.shadow.camera.right = 70;
  sun.shadow.camera.top = 70;
  sun.shadow.camera.bottom = -70;
  sun.shadow.camera.near = 8;
  sun.shadow.camera.far = 260;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  track = createTrack(scene);
  mapProj = mapProjection(track);

  const slots = [
    { back: 18, lane: -2.35 },
    { back: 18, lane: 2.35 },
    { back: 28, lane: -2.35 },
    { back: 28, lane: 2.35 },
    { back: 38, lane: -2.35 },
    { back: 38, lane: 2.35 },
  ];
  racers = rosterCars.map((spec, index) => {
    const pose = poseOnTrack(track, track.length - slots[index].back, slots[index].lane);
    const visual = createCarVisual(spec, index + 1);
    scene.add(visual.root);
    return {
      spec,
      driver: DRIVERS[index],
      skill: SKILL[index],
      number: index + 1,
      backOffset: slots[index].back,
      pose,
      state: createState(spec, pose),
      visual,
      hint: pose.index,
      progress: pose.dist,
      raceDistance: -slots[index].back,
      travel: 0,
      canLap: false,
      laps: 0,
      lapTimes: [],
      lastLap: null,
      bestLap: Infinity,
      lapStart: 0,
      finishTime: null,
      topSpeedKmh: 0,
      acc: 0,
      isPlayer: false,
    };
  });

  ring = new THREE.Mesh(
    new THREE.TorusGeometry(2.5, 0.045, 8, 40),
    new THREE.MeshBasicMaterial({ color: 0xf0a202 }),
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.08;
  scene.add(ring);

  buildMenu();
  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", () => keys.clear());
  renderer.domElement.addEventListener("click", () => window.focus());
  startBtn.addEventListener("click", () => beginRace());
  raceAgainBtn.addEventListener("click", () => beginRace());
  againBtn.addEventListener("click", returnToGarage);
  renderer.setAnimationLoop(frame);
  bootEl.classList.add("done");
}

function buildMenu() {
  roster.innerHTML = "";
  rosterCars.forEach((car, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `car-card${index === selected ? " selected" : ""}`;
    button.innerHTML = `<i class="swatch" style="background:#${car.color.toString(16).padStart(6, "0")}"></i>
      <span><strong>${car.make} ${car.model}</strong><span>${car.layout}</span></span>
      <em>P${index + 1}</em>`;
    button.addEventListener("click", () => {
      selected = index;
      buildMenu();
    });
    roster.appendChild(button);
  });
  const car = rosterCars[selected];
  const rows = [
    ["Power", car.powerLabel],
    ["Torque", `${car.torqueNm} Nm`],
    ["Mass", `${car.mass.toLocaleString()} kg ${car.massNote}`],
    ["0–100", `${car.zeroToHundred.toFixed(1)} s published`],
    ["Top speed", `${car.topKmh} km/h`],
    ["Layout", car.layout],
    ["Size", `${car.length.toFixed(2)} × ${car.width.toFixed(2)} × ${car.height.toFixed(2)} m`],
    ["Wheelbase", `${car.wheelbase.toFixed(2)} m`],
  ];
  dossier.innerHTML = rows
    .map(([label, value], index) => `<div class="${index > 5 ? "wide" : ""}"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
}

function registerKey(code, key, active) {
  if (code) {
    if (active) keys.add(code);
    else keys.delete(code);
  }
  if (key) {
    if (active) {
      keys.add(key);
      keys.add(key.toLowerCase());
    } else {
      keys.delete(key);
      keys.delete(key.toLowerCase());
    }
  }
}

function onKeyDown(event) {
  registerKey(event.code, event.key, true);
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(event.code)) event.preventDefault();
  audio.unlock();
  if ((event.code === "Enter" || event.key === "Enter") && mode === "menu") beginRace();
  if ((event.code === "KeyC" || event.key === "c" || event.key === "C") && mode !== "menu") cameraMode = (cameraMode + 1) % 3;
  if ((event.code === "KeyT" || event.key === "t" || event.key === "T") && mode !== "menu") {
    traction = !traction;
    document.querySelector("#tc").classList.toggle("off", !traction);
  }
  if (event.code === "KeyM" || event.key === "m" || event.key === "M") muted = !audio.toggle();
  if ((event.code === "KeyR" || event.key === "r" || event.key === "R") && (mode === "race" || mode === "countdown")) resetPlayer();
  if ((event.code === "Escape" || event.key === "Escape") && (mode === "race" || mode === "paused")) togglePause();
  if (mode === "menu" && /^Digit[1-6]$/.test(event.code)) {
    selected = Number(event.code.slice(5)) - 1;
    buildMenu();
  }
}

function onKeyUp(event) {
  registerKey(event.code, event.key, false);
}

function beginRace() {
  audio.unlock();
  window.focus();
  racers.forEach((car, index) => {
    placeCar(car, car.pose);
    car.isPlayer = index === selected;
    car.driver = car.isPlayer ? "You" : DRIVERS[index];
  });
  mode = "countdown";
  countdown = 3.0;
  countdownBeepStage = -1;
  raceTime = 0;
  menu.hidden = true;
  hud.hidden = false;
  finishEl.hidden = true;
  pauseEl.hidden = true;
  countdownEl.hidden = false;
  ring.visible = false;

  // Immediately place camera behind the player car on the grid
  const player = racers[selected];
  if (player) {
    const fx = Math.sin(player.state.yaw);
    const fz = Math.cos(player.state.yaw);
    camera.position.set(player.state.x - fx * 7.4, 2.45, player.state.z - fz * 7.4);
    camera.lookAt(player.state.x + fx * 7, 0.85, player.state.z + fz * 7);
    updateHud(player);
  }
}

function returnToGarage() {
  mode = "menu";
  audio.silence();
  racers.forEach((car) => placeCar(car, car.pose));
  menu.hidden = false;
  hud.hidden = true;
  finishEl.hidden = true;
  pauseEl.hidden = true;
  ring.visible = true;
  buildMenu();
}

function placeCar(car, pose) {
  car.state = createState(car.spec, pose);
  car.hint = pose.index;
  car.progress = pose.dist;
  car.raceDistance = -car.backOffset;
  car.travel = 0;
  car.canLap = false;
  car.laps = 0;
  car.lapTimes = [];
  car.lastLap = null;
  car.bestLap = Infinity;
  car.lapStart = 0;
  car.finishTime = null;
  car.topSpeedKmh = 0;
  car.acc = 0;
}

function resetPlayer() {
  const car = racers.find((entry) => entry.isPlayer);
  const index = nearestSample(track, car.state.x, car.state.z, car.hint);
  const sample = track.samples[index];
  car.state.x = sample.x;
  car.state.z = sample.z;
  car.state.yaw = Math.atan2(sample.tx, sample.tz);
  car.state.vx *= 0.25;
  car.state.vy = 0;
  car.state.yawRate = 0;
  car.hint = index;
  car.progress = sample.dist;
}

function togglePause() {
  if (mode === "race") {
    mode = "paused";
    pauseEl.hidden = false;
    audio.silence();
  } else {
    mode = "race";
    pauseEl.hidden = true;
  }
}

function finishRace() {
  mode = "finished";
  audio.silence();
  audio.playFinish();
  hud.hidden = true;
  pauseEl.hidden = true;
  countdownEl.hidden = true;

  const ranked = standings();
  const place = ranked.findIndex((car) => car.isPlayer) + 1;
  const player = racers.find((car) => car.isPlayer);
  const ordinals = ["1ST", "2ND", "3RD", "4TH", "5TH", "6TH"];
  const headline = place === 1 ? "Victory!" : place <= 3 ? "Podium Finish" : "Race Complete";

  document.querySelector("#finish-title").textContent = `P${place} — ${headline}`;
  document.querySelector("#finish-badge").textContent = ordinals[place - 1] || `P${place}`;
  document.querySelector("#finish-detail").textContent =
    `${player.spec.make} ${player.spec.model} · ${LAPS} Laps · ${(track.length * LAPS / 1000).toFixed(2)} km`;

  const lap1 = formatTime(player.lapTimes[0]);
  const lap2 = formatTime(player.lapTimes[1]);
  document.querySelector("#finish-stats").innerHTML = [
    ["Total Time", formatTime(raceTime)],
    ["Best Lap", formatTime(player.bestLap)],
    ["Lap Splits", `${lap1} / ${lap2}`],
    ["Top Speed", `${Math.round(player.topSpeedKmh)} km/h`],
  ]
    .map(([label, value]) => `<div class="finish-stat"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");

  const leaderDist = ranked[0].raceDistance;
  document.querySelector("#results").innerHTML = ranked
    .map((car, index) => {
      const pos = index + 1;
      const swatch = `#${car.spec.color.toString(16).padStart(6, "0")}`;
      const bestText = formatTime(car.bestLap);
      let timeText;
      if (car.finishTime != null) {
        timeText = formatTime(car.finishTime);
      } else {
        const gapMeters = Math.max(0, leaderDist - car.raceDistance);
        const speedMps = Math.max(20, Math.abs(car.state.vx));
        timeText = `+${(gapMeters / speedMps).toFixed(2)}s`;
      }
      const cls = `result-row${car.isPlayer ? " me" : ""}${pos <= 3 ? ` p${pos}` : ""}`;
      return `<div class="${cls}">
        <span class="col-pos">P${pos}</span>
        <span class="result-driver">
          <i class="swatch" style="background:${swatch}"></i>
          <span><strong>${car.driver}</strong><small>${car.spec.make} ${car.spec.model}</small></span>
        </span>
        <span class="col-lap">${bestText}</span>
        <span class="col-time">${timeText}</span>
      </div>`;
    })
    .join("");

  finishEl.hidden = false;
}

function frame(now) {
  const dt = Math.min(0.033, clockDelta(now));
  if (mode === "menu") {
    menuAngle += dt * 0.28;
    const car = racers[selected];
    camera.position.set(car.state.x + Math.sin(menuAngle) * 8.5, 2.15, car.state.z + Math.cos(menuAngle) * 8.5);
    camera.lookAt(car.state.x, 0.7, car.state.z);
    ring.position.x = car.state.x;
    ring.position.z = car.state.z;
  } else if (mode === "countdown") {
    countdown -= dt;
    const numeral = Math.min(3, Math.ceil(countdown));
    countdownEl.textContent = numeral > 0 ? String(numeral) : "GO";
    if (numeral !== countdownBeepStage && numeral >= 0 && numeral <= 3) {
      countdownBeepStage = numeral;
      audio.playCountdown(numeral);
    }
    // Allow player to rev engine at the start line
    const throttle = playerThrottle();
    const player = racers.find((car) => car.isPlayer);
    if (player) {
      const targetRpm = throttle ? player.spec.redline * 0.72 : 900;
      player.state.rpm += (targetRpm - player.state.rpm) * Math.min(1, dt * 8);
    }
    audio.update(player ? player.state.rpm : 1500, throttle, 0, player ? player.spec.redline : 8500);
    if (countdown <= -0.55) {
      mode = "race";
      countdownEl.hidden = true;
      raceTime = 0;
      racers.forEach((car) => { car.lapStart = 0; });
    }
  } else if (mode === "race") {
    raceTime += dt;
    simulate(dt);
  } else if (mode === "finished") {
    menuAngle += dt * 0.22;
    const player = racers.find((car) => car.isPlayer) || racers[selected];
    camera.position.set(player.state.x + Math.sin(menuAngle) * 9.5, 2.6, player.state.z + Math.cos(menuAngle) * 9.5);
    camera.lookAt(player.state.x, 0.75, player.state.z);
  }

  const focus = (mode === "menu" ? racers[selected] : racers.find((car) => car.isPlayer)) || racers[selected] || racers[0];
  if (mode !== "menu" && mode !== "finished") chaseCamera(focus.state, dt);
  racers.forEach((car) => updateCarVisual(car.visual, car.state, dt));
  aimSun(focus.state.x, focus.state.z);
  if (mode !== "menu" && mode !== "finished") {
    updateHud(focus);
    if (mode === "race") {
      audio.update(focus.state.rpm, playerThrottle(), focus.state.slip, focus.spec.redline);
    }
  }
  renderer.render(scene, camera);
}

let previous = performance.now();
function clockDelta(now) {
  const dt = (now - previous) / 1000;
  previous = now;
  return dt;
}

function simulate(dt) {
  for (const car of racers) {
    const index = nearestSample(track, car.state.x, car.state.z, car.hint);
    car.hint = index;
    const sample = track.samples[index];
    const lateral = (car.state.x - sample.x) * sample.rx + (car.state.z - sample.z) * sample.rz;
    const off = Math.abs(lateral) > sample.width / 2 + 0.15;
    const input = car.isPlayer ? playerInput() : aiInput(car, track, index, lateral, racers);
    car.acc += dt;
    const step = 1 / 120;
    let guard = 0;
    while (car.acc >= step && guard < 8) {
      stepVehicle(car.state, input, step, off ? 0.58 : 1);
      car.acc -= step;
      guard += 1;
      if (car.isPlayer && car.state.justShifted) {
        audio.playShift();
      }
    }
    const postIdx = nearestSample(track, car.state.x, car.state.z, car.hint);
    car.hint = postIdx;
    const postSample = track.samples[postIdx];
    const postLateral = (car.state.x - postSample.x) * postSample.rx + (car.state.z - postSample.z) * postSample.rz;
    contain(car, postSample, postLateral);
    car.topSpeedKmh = Math.max(car.topSpeedKmh, Math.abs(car.state.vx) * 3.6);
    noteLap(car, postIdx);
  }
  separateCars();
}

function isDown(...names) {
  for (const n of names) {
    if (keys.has(n)) return true;
  }
  return false;
}

function playerInput() {
  let steer = 0;
  if (isDown("KeyA", "ArrowLeft", "a", "A")) steer += 1;
  if (isDown("KeyD", "ArrowRight", "d", "D")) steer -= 1;
  return {
    throttle: isDown("KeyW", "ArrowUp", "w", "W") ? 1 : 0,
    brake: isDown("KeyS", "ArrowDown", "s", "S") ? 1 : 0,
    steer,
    handbrake: isDown("Space", " "),
    tc: traction,
  };
}

function playerThrottle() {
  return isDown("KeyW", "ArrowUp", "w", "W") ? 1 : 0;
}

function contain(car, sample, lateral) {
  const wall = sample.width / 2 + 0.7;
  if (Math.abs(lateral) <= wall) return;
  const sign = Math.sign(lateral) || 1;
  const nx = sample.rx * sign;
  const nz = sample.rz * sign;
  // Pull slightly inside `wall` so floating-point precision cannot keep the car pinned to the boundary
  car.state.x = sample.x + nx * (wall - 0.04);
  car.state.z = sample.z + nz * (wall - 0.04);
  const { yaw } = car.state;
  const worldX = Math.sin(yaw) * car.state.vx + Math.cos(yaw) * car.state.vy;
  const worldZ = Math.cos(yaw) * car.state.vx - Math.sin(yaw) * car.state.vy;
  const outward = worldX * nx + worldZ * nz;
  if (outward > 0) {
    const bounce = outward * 1.35;
    const rx = (worldX - bounce * nx) * 0.88;
    const rz = (worldZ - bounce * nz) * 0.88;
    // Gently deflect heading away from the barrier so cars glance off instead of wedging nose-first
    const trackYaw = Math.atan2(sample.tx, sample.tz);
    const yawDiff = Math.atan2(Math.sin(trackYaw - yaw), Math.cos(trackYaw - yaw));
    const newYaw = yaw + yawDiff * 0.22;
    car.state.yaw = newYaw;
    car.state.vx = rx * Math.sin(newYaw) + rz * Math.cos(newYaw);
    car.state.vy = rx * Math.cos(newYaw) - rz * Math.sin(newYaw);
    car.state.yawRate *= 0.2;
    if (car.isPlayer && outward > 1.8) {
      audio.playCrash(Math.min(1.4, outward / 12));
    }
  }
}

function noteLap(car, index) {
  const sample = track.samples[index];
  let ds = sample.dist - car.progress;
  let wrapped = false;
  if (ds < -track.length / 2) {
    ds += track.length;
    wrapped = true;
  } else if (ds > track.length / 2) {
    ds -= track.length;
  }
  car.progress = sample.dist;
  car.raceDistance += ds;
  if (ds > 0) car.travel += ds;
  // Ignore the initial start-line crossing right off the grid
  if (wrapped && !car.canLap) {
    car.travel = 0;
  }
  if (!car.canLap && car.travel > track.length * 0.6) {
    car.canLap = true;
  }
  if (car.canLap && wrapped) {
    car.canLap = false;
    car.travel = 0;
    car.laps += 1;
    const lapTime = raceTime - car.lapStart;
    if (lapTime > 2) {
      car.lapTimes.push(lapTime);
      car.lastLap = lapTime;
      car.bestLap = Math.min(car.bestLap, lapTime);
    }
    if (car.laps >= LAPS && car.finishTime == null) {
      car.finishTime = raceTime;
    }
    car.lapStart = raceTime;
    if (car.isPlayer && car.laps >= LAPS) finishRace();
  }
}

function separateCars() {
  const minReq = 2.16;
  for (let i = 0; i < racers.length; i += 1) {
    for (let j = i + 1; j < racers.length; j += 1) {
      const carA = racers[i];
      const carB = racers[j];
      const a = carA.state;
      const b = carB.state;

      const fAx = Math.sin(a.yaw);
      const fAz = Math.cos(a.yaw);
      const rAx = Math.cos(a.yaw);
      const rAz = -Math.sin(a.yaw);

      const fBx = Math.sin(b.yaw);
      const fBz = Math.cos(b.yaw);
      const rBx = Math.cos(b.yaw);
      const rBz = -Math.sin(b.yaw);

      // Model each car as front and rear discs along chassis center line
      const discsA = [
        { x: a.x + fAx * 1.35, z: a.z + fAz * 1.35 },
        { x: a.x - fAx * 1.35, z: a.z - fAz * 1.35 },
      ];
      const discsB = [
        { x: b.x + fBx * 1.35, z: b.z + fBz * 1.35 },
        { x: b.x - fBx * 1.35, z: b.z - fBz * 1.35 },
      ];

      let minD = Infinity;
      let pairA = null;
      let pairB = null;

      for (const da of discsA) {
        for (const db of discsB) {
          const d = Math.hypot(db.x - da.x, db.z - da.z);
          if (d < minD) {
            minD = d;
            pairA = da;
            pairB = db;
          }
        }
      }

      if (minD >= minReq) continue;

      let dist = minD;
      let dx = pairB.x - pairA.x;
      let dz = pairB.z - pairA.z;
      if (dist < 0.001) {
        dx = 1;
        dz = 0;
        dist = 1;
      }

      const overlap = minReq - dist;
      const nx = dx / dist;
      const nz = dz / dist;

      // Position separation - push both cars cleanly apart
      a.x -= nx * overlap * 0.52;
      a.z -= nz * overlap * 0.52;
      b.x += nx * overlap * 0.52;
      b.z += nz * overlap * 0.52;

      // World velocities (F = (fx, fz), L = (rx, rz))
      let vAx = fAx * a.vx + rAx * a.vy;
      let vAz = fAz * a.vx + rAz * a.vy;
      let vBx = fBx * b.vx + rBx * b.vy;
      let vBz = fBz * b.vx + rBz * b.vy;

      // Relative velocity along collision normal
      const relV = (vAx - vBx) * nx + (vAz - vBz) * nz;
      if (relV > 0) {
        const e = 0.52; // energetic elastic restitution
        const mA = carA.spec.mass;
        const mB = carB.spec.mass;
        const impulse = ((1 + e) * relV) / (1 / mA + 1 / mB);

        vAx -= (impulse / mA) * nx;
        vAz -= (impulse / mA) * nz;
        vBx += (impulse / mB) * nx;
        vBz += (impulse / mB) * nz;

        a.vx = vAx * fAx + vAz * fAz;
        a.vy = vAx * rAx + vAz * rAz;
        b.vx = vBx * fBx + vBz * fBz;
        b.vy = vBx * rBx + vBz * rBz;

        // Glancing torque scaled to impact speed so cars deflect without spinning wildly
        if (relV > 1.2) {
          const scale = Math.min(0.18, relV * 0.015);
          const torque = (nx * fAz - nz * fAx) * scale;
          a.yawRate = Math.max(-2.5, Math.min(2.5, a.yawRate - torque));
          b.yawRate = Math.max(-2.5, Math.min(2.5, b.yawRate + torque));
        }

        if ((carA.isPlayer || carB.isPlayer) && relV > 1.2) {
          audio.playCrash(Math.min(1.6, Math.max(0.3, relV / 10)));
        }
      }
    }
  }
}

function standings() {
  return [...racers].sort((a, b) => b.raceDistance - a.raceDistance);
}

function updateHud(player) {
  const speed = Math.abs(player.state.vx) * 3.6;
  document.querySelector("#speed").textContent = String(Math.round(speed));
  document.querySelector("#gear").textContent = player.state.vx < -0.3 ? "R" : (Math.abs(player.state.vx) < 0.4 ? "N" : String(player.state.gear));
  document.querySelector("#rpmbar").style.width = `${Math.min(100, (player.state.rpm / player.spec.redline) * 100)}%`;
  document.querySelector("#lap").textContent = `${Math.min(LAPS, player.laps + 1)}/${LAPS}`;
  document.querySelector("#last").textContent = formatTime(player.lastLap);
  document.querySelector("#best").textContent = formatTime(player.bestLap);
  document.querySelector("#total").textContent = formatTime(raceTime);
  const ranked = standings();
  document.querySelector("#board").innerHTML = ranked
    .map((car, index) => `<div class="${car.isPlayer ? "me" : ""}"><span>P${index + 1} ${car.driver}</span><span>${car.number}</span></div>`)
    .join("");
  drawMap();
}

function drawMap() {
  mapCtx.clearRect(0, 0, 210, 210);
  mapCtx.drawImage(mapProj.canvas, 0, 0);
  for (const car of racers) {
    const [x, y] = mapProj.project(car.state.x, car.state.z);
    mapCtx.fillStyle = car.isPlayer ? "#f0a202" : "#f4f1ea";
    mapCtx.beginPath();
    mapCtx.arc(x, y, car.isPlayer ? 4.5 : 3, 0, Math.PI * 2);
    mapCtx.fill();
  }
}

function mapProjection(source) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const sample of source.samples) {
    minX = Math.min(minX, sample.x);
    maxX = Math.max(maxX, sample.x);
    minZ = Math.min(minZ, sample.z);
    maxZ = Math.max(maxZ, sample.z);
  }
  const canvas = document.createElement("canvas");
  canvas.width = 210;
  canvas.height = 210;
  const ctx = canvas.getContext("2d");
  const project = (x, z) => [
    ((x - minX) / (maxX - minX)) * 186 + 12,
    ((z - minZ) / (maxZ - minZ)) * 186 + 12,
  ];
  ctx.strokeStyle = "#d9d3c7";
  ctx.lineWidth = 5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  source.samples.forEach((sample, index) => {
    const [x, y] = project(sample.x, sample.z);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.stroke();
  return { canvas, project };
}

const camTarget = new THREE.Vector3();
const lookTarget = new THREE.Vector3();
function chaseCamera(state, dt) {
  const fx = Math.sin(state.yaw);
  const fz = Math.cos(state.yaw);
  const rx = Math.cos(state.yaw);
  const rz = -Math.sin(state.yaw);
  if (cameraMode === 1) {
    camTarget.set(state.x + fx * 0.55 + rx * 0.32, 1.02, state.z + fz * 0.55 + rz * 0.32);
    lookTarget.set(state.x + fx * 14, 0.95, state.z + fz * 14);
  } else if (cameraMode === 2) {
    camTarget.set(state.x - fx * 14 + rx * 5, 6.4, state.z - fz * 14 + rz * 5);
    lookTarget.set(state.x + fx * 10, 1, state.z + fz * 10);
  } else {
    camTarget.set(state.x - fx * 7.4, 2.45, state.z - fz * 7.4);
    lookTarget.set(state.x + fx * 7, 0.85, state.z + fz * 7);
  }
  const rate = cameraMode === 1 ? 16 : 4.2;
  camera.position.lerp(camTarget, 1 - Math.exp(-rate * dt));
  camera.lookAt(lookTarget);
  const fov = cameraMode === 0 ? 68 + Math.min(12, Math.abs(state.vx) * 0.12) : 70;
  if (Math.abs(camera.fov - fov) > 0.2) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
}

function aimSun(x, z) {
  sun.position.set(x + 55, 95, z + 28);
  sun.target.position.set(x, 0, z);
}

function formatTime(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "--:--.---";
  const mins = Math.floor(seconds / 60);
  const rem = seconds - mins * 60;
  return `${mins}:${rem.toFixed(3).padStart(6, "0")}`;
}
