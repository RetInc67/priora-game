import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {PRIORA_PHYSICS, type GearId} from '../config/prioraPhysics';
import {
  QUALITY_PRESETS,
  type DeviceProfile,
  type QualityPresetId,
} from '../config/qualityPresets';
import {type WorldModel} from '../world/model';
import {type WorldSurfaceIndex} from '../world/surface';
import {loadPrioraModel, type PrioraVehicleAsset} from '../render/prioraLoader';
import {
  loadGlbCityVisual,
  createContactShadowDisc,
  type GlbCityVisual,
  type SpawnPose,
} from '../render/cityTestScene';
import {PrioraAudioEngine} from '../audio/prioraAudio';
import {
  createCarChassisState,
  type CarChassisState,
  type CarPhysicsTelemetry,
} from '../physics/carChassis';
import {
  createDrivetrainState,
  setIgnitionPower,
  stepCoupledPowertrain,
  type DrivetrainState,
  type DrivetrainTelemetry,
} from '../physics/drivetrain';

import {
  combineInputSources,
  createGamepadButtonTracker,
  createTouchInputState,
  sampleGamepadList,
  stepTouchSteerSelfCenter,
  type TouchInputState,
} from '../input/inputManager';
import {triggerHaptic} from '../input/haptics';

export type CameraPresetId = 'chase' | 'interior' | 'orbit34' | 'front' | 'side' | 'rear';
export type ChaseDistance = 'near' | 'medium' | 'far';

export interface EngineTelemetry {
  fps: number;
  fixedHz: number;
  drawCalls: number;
  triangles: number;
  prioraTris: number;
  streetName: string;
  activePreset: QualityPresetId;
  dynamicScale: number;
  canReach60Fps: boolean;
  lowFpsNotice: boolean;
  gamepadConnected: boolean;
  gamepadName: string;
  physics: CarPhysicsTelemetry | null;
  drivetrain: DrivetrainTelemetry | null;
}

export interface EngineCallbacks {
  onLoadProgress: (stage: string, pct: number) => void;
  onReady: (spawn: SpawnPose) => void;
  onTelemetry: (stats: EngineTelemetry) => void;
  onCameraChange?: (cam: CameraPresetId) => void;
  onChaseDistanceChange?: (distance: ChaseDistance) => void;
  onHeadlightsChange?: (on: boolean) => void;
  onPauseRequest?: () => void;
  onError: (msg: string) => void;
}

export interface GameEngineHandle {
  setPreset: (preset: QualityPresetId) => void;
  setCameraPreset: (camPreset: CameraPresetId) => void;
  setChaseDistance: (distance: ChaseDistance) => void;
  setInteriorCamOffset: (offsetM: number) => void;
  setInteriorCamHeightOffset: (offsetM: number) => void;
  setChaseCamOffsets: (distanceOffsetM: number, heightOffsetM: number) => void;
  setDrawDistance: (meters: number) => void;
  setHeadlights: (on: boolean) => void;
  setMouseLook: (enabled: boolean) => void;
  setMuted: (muted: boolean) => void;
  unlockAudio: () => void;
  setPaused: (paused: boolean) => void;
  setHapticsEnabled: (enabled: boolean) => void;
  setSteerSensitivity: (sensitivity: number) => void;
  setThrottleOverride: (throttle: number | null) => void;
  setClutchOverride: (clutch: number | null) => void;
  requestGear: (gear: GearId) => void;
  triggerIgnitionAction: () => void;
  resetCar: (dropHeightM?: number) => void;
  dispose: () => void;
}

const DRIVING_CAMERA_CYCLE: CameraPresetId[] = ['chase', 'interior', 'orbit34'];
const SHIFT_SEQUENCE: readonly GearId[] = ['R', 'N', '1', '2', '3', '4', '5'];
const CHASE_DISTANCE_IDS: readonly ChaseDistance[] = ['near', 'medium', 'far'];

// ---- Third-person camera tuning ----
const CHASE_VIEWS = [
  {distance: 4.3, height: 1.85}, // near
  {distance: 5.45, height: 2.28}, // medium
  {distance: 7.6, height: 3.05}, // far
] as const;
const CAM = {
  pivotHeight: 1.04,
  lookAhead: 0, // centered squarely on the car body (not shifted forward onto the hood)
  returnDelaySec: 1.8,
  dragSensitivity: 0.0052, // rad per CSS pixel
  minElevation: -0.04,
  maxElevation: 1.25,
  cabinMaxPitchUp: 0.65,
  cabinMaxPitchDown: 0.6,
  fovBase: 60,
  fovMaxChase: 68,
  fovMaxCabin: 70,
  fovFullSpeedKmh: 140,
  shakeStartKmh: 90,
  shakeFullKmh: 170,
  shakeAmplitudeM: 0.008,
  collisionPadM: 0.3,
  probeHalfWidthM: 0.28,
  colliderCellM: 24,
} as const;

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Frame-rate independent lerp factor. */
const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

/** Жёсткость/демпфирование инерционной пружины камеры (ζ = c / (2·√k) ≈ 0.98). */
const SURGE_STIFFNESS = 68;
const SURGE_DAMPING = 16.2;
/** 1:1 синхронизация с реальным максимальным углом поворота передних колёс из PRIORA_PHYSICS. */
const STEER_VISUAL_FULL_LOCK_RAD = PRIORA_PHYSICS.steering.maxWheelSteerRad;
/** Доля крена/дифферента кузова, которую «видит» голова водителя в салоне (0 = горизонт заморожен, 1 = жёстко с кузовом). */
const CABIN_HORIZON_FOLLOW = 0.35;

export async function mountGameEngine(
  container: HTMLElement,
  device: DeviceProfile,
  initialPreset: QualityPresetId,
  initialCamera: CameraPresetId,
  callbacks: EngineCallbacks,
  touchStateRef?: {current: TouchInputState},
): Promise<GameEngineHandle> {
  let disposed = false;
  let frameId = 0;
  let paused = false;
  let hapticsEnabled = true;
  let steerSensitivity = 1.0;
  let interiorCamOffsetM = 0.0;
  let interiorHeightOffsetM = 0.0;
  let chaseDistanceOffsetM = 0.0;
  let chaseHeightOffsetM = 0.0;
  let headlightsOn = false;
  let drawDistanceM = QUALITY_PRESETS[initialPreset].drawDistance;
  let lastCullTick = 0;

  const isSoftwareGl = device.isSoftwareGl;
  let activePresetId: QualityPresetId = initialPreset;
  let activeCamPreset: CameraPresetId = initialCamera;
  let dynamicRenderScale = QUALITY_PRESETS[activePresetId].renderScale;

  const renderer = new THREE.WebGLRenderer({
    antialias: !isSoftwareGl && QUALITY_PRESETS[activePresetId].antialias,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.86;
  renderer.shadowMap.enabled = !isSoftwareGl && QUALITY_PRESETS[activePresetId].shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.innerHTML = '';
  container.appendChild(renderer.domElement);
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';

  const scene = new THREE.Scene();
  const skyHorizonHex = 0xb2cae4;
  scene.background = new THREE.Color(skyHorizonHex);
  const linearFog = new THREE.Fog(skyHorizonHex, drawDistanceM * 0.42, drawDistanceM);
  scene.fog = linearFog;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  pmrem.dispose();
  // Natural daylight environment reflections (prevents washed-out interior/glass)
  (scene as THREE.Scene & {environmentIntensity?: number}).environmentIntensity = 0.42;

  const camera = new THREE.PerspectiveCamera(
    56,
    Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
    0.12,
    drawDistanceM + 180,
  );

  // Sky gradient dome (rendered behind all geometry without clipping against camera.far)
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(360, 20, 10),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: {
        topColor: {value: new THREE.Color(0x3b6fb0)},
        bottomColor: {value: new THREE.Color(skyHorizonHex)},
        sunDir: {value: new THREE.Vector3(0.55, 0.62, 0.45).normalize()},
      },
      vertexShader: `varying vec3 vPos; void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 topColor, bottomColor, sunDir; varying vec3 vPos;
        void main() {
          vec3 d = normalize(vPos);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(bottomColor, topColor, pow(h, 0.58));
          float s = max(dot(d, sunDir), 0.0);
          col += vec3(1.0, 0.94, 0.82) * smoothstep(0.9985, 0.9996, s);
          col += vec3(1.0, 0.90, 0.75) * 0.22 * pow(s, 36.0);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    }),
  );
  sky.renderOrder = -1000;
  sky.frustumCulled = false;
  scene.add(sky);

  const ambient = new THREE.AmbientLight(0x5c6d82, 0.15);
  scene.add(ambient);

  const hemi = new THREE.HemisphereLight(0x9ec6f2, 0x454a3e, 0.72);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff1d6, 2.25);
  sun.castShadow = !isSoftwareGl && QUALITY_PRESETS[activePresetId].shadows;
  const sunShadowSize = Math.max(2048, QUALITY_PRESETS[activePresetId].shadowMapSize);
  sun.shadow.mapSize.set(sunShadowSize, sunShadowSize);
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 210;
  const shadowSpan = 58;
  sun.shadow.camera.left = -shadowSpan;
  sun.shadow.camera.right = shadowSpan;
  sun.shadow.camera.top = shadowSpan;
  sun.shadow.camera.bottom = -shadowSpan;
  sun.shadow.bias = -0.00045;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = !isSoftwareGl;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 0.5;
  controls.maxDistance = 42;
  controls.enabled = activeCamPreset !== 'chase' && activeCamPreset !== 'interior';

  const applyRendererSize = () => {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const preset = QUALITY_PRESETS[activePresetId];
    const baseDpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, preset.maxDpr);
    const effectiveDpr = Math.max(0.65, baseDpr * dynamicRenderScale);
    renderer.setPixelRatio(effectiveDpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.far = drawDistanceM + 180;
    linearFog.near = drawDistanceM * 0.42;
    linearFog.far = drawDistanceM;
    camera.updateProjectionMatrix();
  };
  applyRendererSize();

  const onResize = () => applyRendererSize();
  window.addEventListener('resize', onResize);

  // Unified input state (Keyboard + Multi-Touch + Gamepad API + HUD overrides)
  const keysPressed = new Set<string>();
  const fallbackTouchState = createTouchInputState();
  const getTouchState = () => touchStateRef?.current ?? fallbackTouchState;
  const gamepadTracker = createGamepadButtonTracker();
  let throttleOverride: number | null = null;
  let clutchOverride: number | null = null;
  let clutchCurrent = 0; // 0 = released, 1 = pressed
  let smoothClutchActive = false;
  let pendingGearRequest: GearId | null = null;
  let autoCrankTimerSec = 0;

  let cityVisual: GlbCityVisual | null = null;
  let prioraAsset: PrioraVehicleAsset | null = null;
  let world: WorldModel | null = null;
  let surfaceIndex: WorldSurfaceIndex | null = null;
  let chassis: CarChassisState | null = null;
  let drivetrain: DrivetrainState | null = null;
  let contactShadow: THREE.Mesh | null = null;
  const audio = new PrioraAudioEngine();
  let vibPhase = 0;
  let vibOffsetY = 0;
  let vibRoll = 0;
  let prevGearForHaptics: GearId = 'N';
  let prevIgnitionForHaptics: string = 'off';
  let prevGearErrorForHaptics: string | null = null;
  let lastGamepadConnected = false;
  let lastGamepadName = '';

  const isDriveKey = (code: string) =>
    code === 'KeyW' ||
    code === 'KeyS' ||
    code === 'KeyA' ||
    code === 'KeyD' ||
    code === 'ArrowUp' ||
    code === 'ArrowDown' ||
    code === 'ArrowLeft' ||
    code === 'ArrowRight' ||
    code === 'Space' ||
    code === 'ShiftLeft' ||
    code === 'ShiftRight' ||
    code === 'KeyQ' ||
    code === 'KeyK' ||
    code === 'KeyI';

  const triggerIgnition = () => {
    if (!drivetrain) return;
    if (drivetrain.ignition === 'running') {
      setIgnitionPower(drivetrain, 'off');
      autoCrankTimerSec = 0;
    } else if (drivetrain.ignition !== 'crank') {
      autoCrankTimerSec = 2.0;
    }
  };

  const stepGearSequential = (delta: 1 | -1) => {
    if (!drivetrain) return;
    const idx = SHIFT_SEQUENCE.indexOf(drivetrain.gear);
    const nextIdx = Math.max(0, Math.min(SHIFT_SEQUENCE.length - 1, idx + delta));
    if (nextIdx !== idx) pendingGearRequest = SHIFT_SEQUENCE[nextIdx];
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (paused) return;
    audio.unlock();
    if (isDriveKey(e.code)) {
      keysPressed.add(e.code);
      if (e.code === 'KeyQ') smoothClutchActive = true;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') smoothClutchActive = false;
    }
    if ((e.code === 'KeyK' || e.code === 'KeyI') && !e.repeat) {
      if (drivetrain?.ignition === 'running') {
        setIgnitionPower(drivetrain, 'off');
        autoCrankTimerSec = 0;
      } else {
        autoCrankTimerSec = 2.0;
      }
    }
    if (e.code === 'KeyC' && !e.repeat) {
      const idx = DRIVING_CAMERA_CYCLE.indexOf(activeCamPreset);
      const next = DRIVING_CAMERA_CYCLE[(idx + 1) % DRIVING_CAMERA_CYCLE.length];
      setCameraPresetInternal(next);
      callbacks.onCameraChange?.(next);
    }
    if (e.code === 'KeyL' && !e.repeat) {
      headlightsOn = !headlightsOn;
      prioraAsset?.setHeadlights(headlightsOn);
      callbacks.onHeadlightsChange?.(headlightsOn);
    }
    if (e.code === 'KeyV' && !e.repeat) cycleCameraView();
    if (!e.repeat) {
      if (e.code === 'Digit1') pendingGearRequest = '1';
      else if (e.code === 'Digit2') pendingGearRequest = '2';
      else if (e.code === 'Digit3') pendingGearRequest = '3';
      else if (e.code === 'Digit4') pendingGearRequest = '4';
      else if (e.code === 'Digit5') pendingGearRequest = '5';
      else if (e.code === 'Digit0' || e.code === 'KeyN') pendingGearRequest = 'N';
      else if (e.code === 'KeyR') pendingGearRequest = 'R';
      else if (e.code === 'KeyE') stepGearSequential(1);
      else if (e.code === 'KeyZ' || e.code === 'KeyX') stepGearSequential(-1);
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keysPressed.delete(e.code);
  };

  const clearInputs = () => {
    keysPressed.clear();
    const t = getTouchState();
    t.steerActive = false;
    t.throttle = 0;
    t.brake = 0;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', clearInputs);
  document.addEventListener('visibilitychange', clearInputs);

  let spawnPose: SpawnPose = {
    mapX: 0,
    mapY: 0,
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    streetName: 'Luxembourg',
    normal: {x: 0, y: 1, z: 0},
  };

  // Pre-allocated camera & shadow scratch vectors (zero per-frame allocations)
  const _carPos = new THREE.Vector3();
  const _prevCarPos = new THREE.Vector3();
  const _carDelta = new THREE.Vector3();
  const _carQuat = new THREE.Quaternion();
  const _fwd = new THREE.Vector3();
  const _UP_Y = new THREE.Vector3(0, 1, 0);
  const _shadowNormal = new THREE.Vector3();
  const _shadowQuat = new THREE.Quaternion();
  const _shadowYaw = new THREE.Quaternion();
  const _SHADOW_FLAT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const _right = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const _camUp = new THREE.Vector3();
  const _desiredCamPos = new THREE.Vector3();
  const _desiredCamTarget = new THREE.Vector3();
  const _headOffset = new THREE.Vector3();
  const _lookLocal = new THREE.Vector3();
  const _smoothAccelLong = {v: 0};
  const _smoothAccelLat = {v: 0};
  /** Пружина инерции: + камера отстаёт при разгоне, - догоняет при торможении. */
  const _surge = {x: 0, v: 0};
  let camTransitioning = false;
  let orbitUserInteracting = false;

  controls.addEventListener('start', () => {
    camTransitioning = false;
    orbitUserInteracting = true;
  });
  controls.addEventListener('end', () => {
    orbitUserInteracting = false;
  });

  const snapOrbitView = (preset: CameraPresetId) => {
    if (!prioraAsset) return;
    _carPos.copy(prioraAsset.root.position);
    _carQuat.copy(prioraAsset.root.quaternion);
    _fwd.set(0, 0, 1).applyQuaternion(_carQuat);
    _right.set(-1, 0, 0).applyQuaternion(_carQuat);
    _up.set(0, 1, 0).applyQuaternion(_carQuat);

    if (preset === 'orbit34') {
      _desiredCamPos
        .copy(_carPos)
        .addScaledVector(_fwd, 4.6)
        .addScaledVector(_right, 2.7)
        .addScaledVector(_up, 1.85);
      _desiredCamTarget.copy(_carPos).addScaledVector(_up, 0.72);
    } else if (preset === 'front') {
      _desiredCamPos
        .copy(_carPos)
        .addScaledVector(_fwd, 4.9)
        .addScaledVector(_right, 1.1)
        .addScaledVector(_up, 1.35);
      _desiredCamTarget.copy(_carPos).addScaledVector(_up, 0.65);
    } else if (preset === 'side') {
      _desiredCamPos
        .copy(_carPos)
        .addScaledVector(_right, 5.1)
        .addScaledVector(_up, 1.25);
      _desiredCamTarget.copy(_carPos).addScaledVector(_up, 0.7);
    } else if (preset === 'rear') {
      _desiredCamPos
        .copy(_carPos)
        .addScaledVector(_fwd, -5.0)
        .addScaledVector(_up, 1.55);
      _desiredCamTarget.copy(_carPos).addScaledVector(_up, 0.72);
    }
  };

  // ---- Third-person rig state (no per-frame allocations) ----
  const _pivot = new THREE.Vector3();
  const _lookDir = new THREE.Vector3();
  const _camRight = new THREE.Vector3();
  const _rayDir = new THREE.Vector3();
  const _rayOrigin = new THREE.Vector3();

  let chaseViewIndex = 1;
  let rigReady = false;
  let rigYaw = 0;
  let lastStableYaw = 0;
  let rigDistance: number = CHASE_VIEWS[1].distance;
  let rigHeight: number = CHASE_VIEWS[1].height;
  let rigPivotY = 0;
  let rigBoom = 0; // collision-limited boom length
  let shakeTime = 0;

  // Free look: *Target follows the pointer, the plain value is the smoothed one
  let lookYaw = 0;
  let lookPitch = 0;
  let lookYawTarget = 0;
  let lookPitchTarget = 0;
  let lookIdleSec: number = CAM.returnDelaySec;
  let lookPointerId: number | null = null;
  let lookLastX = 0;
  let lookLastY = 0;
  // Middle mouse button (СКМ) toggles fixed free-look without holding any button
  let lookLocked = false;
  let lookPointerLockActive = false;
  let lockLastValid = false;
  let lockLastX = 0;
  let lockLastY = 0;

  const resetFreeLook = () => {
    lookYaw = lookPitch = lookYawTarget = lookPitchTarget = 0;
    lookIdleSec = CAM.returnDelaySec;
  };

  let mouseLookEnabled = true;

  const unlockMouseLook = () => {
    lookLocked = false;
    lockLastValid = false;
    renderer.domElement.style.cursor = '';
    if (document.pointerLockElement === renderer.domElement && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock();
      } catch {
        // ignore
      }
    }
    lookPointerLockActive = false;
  };

  const lockMouseLook = () => {
    endLook();
    lookLocked = true;
    lockLastValid = false;
    lookIdleSec = 0;
    renderer.domElement.style.cursor = 'crosshair';
    if (typeof renderer.domElement.requestPointerLock === 'function') {
      try {
        const res = renderer.domElement.requestPointerLock() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            // Pointer Lock denied (e.g. sandboxed iframe): stay in fallback delta mode
          });
        }
      } catch {
        // Fallback delta mode remains active
      }
    }
  };

  const onPointerLockChange = () => {
    const isNowLocked = document.pointerLockElement === renderer.domElement;
    if (lookPointerLockActive && !isNowLocked) {
      // User pressed Esc (or browser dropped lock) -> exit СКМ look cleanly
      lookLocked = false;
      lockLastValid = false;
      renderer.domElement.style.cursor = '';
    }
    lookPointerLockActive = isNowLocked;
  };

  const onAuxClick = (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  };

  const onLockedMouseMove = (e: MouseEvent) => {
    if (!lookLocked || paused || !mouseLookEnabled) return;
    if (activeCamPreset !== 'chase' && activeCamPreset !== 'interior') return;
    let dx = 0;
    let dy = 0;
    if (document.pointerLockElement === renderer.domElement) {
      dx = e.movementX;
      dy = e.movementY;
    } else {
      if (!lockLastValid) {
        lockLastX = e.clientX;
        lockLastY = e.clientY;
        lockLastValid = true;
        return;
      }
      dx = e.clientX - lockLastX;
      dy = e.clientY - lockLastY;
      lockLastX = e.clientX;
      lockLastY = e.clientY;
    }
    // Guard against huge synthetic spikes when acquiring/releasing pointer lock
    if (Math.abs(dx) > 400 || Math.abs(dy) > 400) return;
    lookYawTarget -= dx * CAM.dragSensitivity;
    lookPitchTarget += dy * CAM.dragSensitivity;
    lookIdleSec = 0;
  };

  // Pedals and wheel are separate DOM elements, so only pointers that start on the canvas rotate the view
  const endLook = () => {
    const id = lookPointerId;
    lookPointerId = null;
    if (id !== null && renderer.domElement.hasPointerCapture(id)) {
      renderer.domElement.releasePointerCapture(id);
    }
  };
  const onLookDown = (e: PointerEvent) => {
    audio.unlock();
    if (paused) return;
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      if (!mouseLookEnabled) return;
      if (activeCamPreset !== 'chase' && activeCamPreset !== 'interior') return;
      if (lookLocked) unlockMouseLook();
      else lockMouseLook();
      return;
    }
    if (lookLocked) return;
    if (lookPointerId !== null || e.button !== 0) return;
    if (e.pointerType === 'mouse' && !mouseLookEnabled) return;
    if (activeCamPreset !== 'chase' && activeCamPreset !== 'interior') return;
    lookPointerId = e.pointerId;
    lookLastX = e.clientX;
    lookLastY = e.clientY;
    lookIdleSec = 0;
    renderer.domElement.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onLookMove = (e: PointerEvent) => {
    if (lookLocked || e.pointerId !== lookPointerId) return;
    lookYawTarget -= (e.clientX - lookLastX) * CAM.dragSensitivity;
    lookPitchTarget += (e.clientY - lookLastY) * CAM.dragSensitivity;
    lookLastX = e.clientX;
    lookLastY = e.clientY;
    lookIdleSec = 0;
  };
  const onLookUp = (e: PointerEvent) => {
    if (e.pointerId === lookPointerId) endLook();
  };
  const onLookBlur = () => {
    endLook();
    if (lookLocked) unlockMouseLook();
  };
  renderer.domElement.style.touchAction = 'none';
  renderer.domElement.addEventListener('pointerdown', onLookDown);
  renderer.domElement.addEventListener('pointermove', onLookMove);
  renderer.domElement.addEventListener('pointerup', onLookUp);
  renderer.domElement.addEventListener('pointercancel', onLookUp);
  renderer.domElement.addEventListener('lostpointercapture', onLookUp);
  renderer.domElement.addEventListener('auxclick', onAuxClick);
  window.addEventListener('mousemove', onLockedMouseMove);
  document.addEventListener('pointerlockchange', onPointerLockChange);
  window.addEventListener('blur', onLookBlur);

  const stepFreeLook = (dt: number) => {
    if (lookLocked || lookPointerId !== null) {
      lookIdleSec = 0;
    } else {
      lookIdleSec += dt;
      if (lookIdleSec >= CAM.returnDelaySec) {
        // Return along the shortest arc, even after several full turns
        const wrapped = wrapAngle(lookYawTarget);
        lookYaw += wrapped - lookYawTarget;
        lookYawTarget = wrapped;
        const back = damp(2.8, dt);
        lookYawTarget -= lookYawTarget * back;
        lookPitchTarget -= lookPitchTarget * back;
      }
    }
    const k = damp(18, dt);
    lookYaw += (lookYawTarget - lookYaw) * k;
    lookPitch += (lookPitchTarget - lookPitch) * k;
  };

  // ---- Camera colliders: wall triangles and instanced props, bucketed in a grid ----
  const colliderCells = new Map<number, THREE.Mesh[]>();
  const colliderMeshes: THREE.Mesh[] = [];
  const instancedColliders: THREE.Object3D[] = [];
  const colliderMaterial = new THREE.MeshBasicMaterial({side: THREE.DoubleSide});
  const raycaster = new THREE.Raycaster();
  const rayCandidates: THREE.Object3D[] = [];
  const rayHits: THREE.Intersection[] = [];
  const cellKey = (ix: number, iz: number) => (ix + 4096) * 8192 + (iz + 4096);

  const buildCameraColliders = (root: THREE.Object3D) => {
    const buckets = new Map<number, number[]>();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const tri = new THREE.Triangle();
    const size = CAM.colliderCellM;

    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (/^(RussianStreetsCity|BigCityRussian|BigCityPhoto|BigCityRoad|BigCitySidewalk|BigCityCurb|BigCityHub|BigCityYard|BigCityDecal|BigCityGrass|ConcreteIsland|ConcreteEmbankment|IntersectionAprons|ParkingYard|BusBayMarkings|WhiteLines|CityWaterBlue|IslandConcreteGround|DoubleWhiteLine|FlatConcreteAsphaltBase|ParkingLotAsphalt|Roads_|Road_|Roundabout|JunctionHubs|PackDetails|Crosswalks|crosswalk_|hub_|water_|dw_|parking_pad|tile-low|road-|asph|1?grass|ocean__|Object865|alpha|Object1041|material_1$|material_3$|material_93$|material_34|material_31|CitySeaBackdrop|CityGroundBackdrop|bg\.001|CENTER_ROUTE|dir_light|traffic_|Material__2459)/i.test(obj.name) ||
          /hav_asphalt|hav_stoneroad|hav_road_park|hav_tiledfloor|hav_grass|hav_ocean|hav_Sky|startLineDay|turnArrows|godrays|castle_bloom|Plane|Material\.002|Two_Lane|local_Lane|Crossing|Asphalt_Middle|Asphalt_Side|Pavement_Side|TrafficLights_White/i.test(obj.name)) {
        return;
      }
      if (obj instanceof THREE.InstancedMesh) {
        instancedColliders.push(obj);
        return;
      }
      const geo = obj.geometry as THREE.BufferGeometry;
      const pos = geo.getAttribute('position');
      if (!pos) return;
      const index = geo.getIndex();
      const count = index ? index.count : pos.count;
      for (let i = 0; i + 2 < count; i += 3) {
        a.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(obj.matrixWorld);
        b.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1).applyMatrix4(obj.matrixWorld);
        c.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2).applyMatrix4(obj.matrixWorld);
        // Keep steep faces only (walls), skip roads, roofs and curbs
        if (Math.abs(tri.set(a, b, c).getNormal(normal).y) > 0.6) continue;
        if (Math.max(a.y, b.y, c.y) - Math.min(a.y, b.y, c.y) < 0.5) continue;
        const x0 = Math.floor(Math.min(a.x, b.x, c.x) / size);
        const x1 = Math.floor(Math.max(a.x, b.x, c.x) / size);
        const z0 = Math.floor(Math.min(a.z, b.z, c.z) / size);
        const z1 = Math.floor(Math.max(a.z, b.z, c.z) / size);
        for (let ix = x0; ix <= x1; ix++) {
          for (let iz = z0; iz <= z1; iz++) {
            const key = cellKey(ix, iz);
            let list = buckets.get(key);
            if (!list) buckets.set(key, (list = []));
            list.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
          }
        }
      }
    });

    buckets.forEach((verts, key) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, colliderMaterial); // never added to the scene
      colliderMeshes.push(mesh);
      colliderCells.set(key, [mesh]);
    });
  };

  /** Returns the free boom length from `from` towards `to`, and the hard limit in `boomLimit`. */
  let boomLimit = 0;
  const probeBoom = (from: THREE.Vector3, to: THREE.Vector3) => {
    _rayDir.subVectors(to, from);
    const length = _rayDir.length();
    boomLimit = length;
    if (length < 1e-3) return length;
    _rayDir.divideScalar(length);
    _camRight.crossVectors(_rayDir, THREE.Object3D.DEFAULT_UP).normalize();

    const size = CAM.colliderCellM;
    const reach = CAM.probeHalfWidthM + CAM.collisionPadM;
    const x0 = Math.floor((Math.min(from.x, to.x) - reach) / size);
    const x1 = Math.floor((Math.max(from.x, to.x) + reach) / size);
    const z0 = Math.floor((Math.min(from.z, to.z) - reach) / size);
    const z1 = Math.floor((Math.max(from.z, to.z) + reach) / size);

    rayCandidates.length = 0;
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const cell = colliderCells.get(cellKey(ix, iz));
        if (cell) rayCandidates.push(cell[0]);
      }
    }
    for (let i = 0; i < instancedColliders.length; i++) rayCandidates.push(instancedColliders[i]);

    let free = length;
    for (let side = -1; side <= 1; side++) {
      _rayOrigin.copy(from).addScaledVector(_camRight, side * CAM.probeHalfWidthM);
      raycaster.set(_rayOrigin, _rayDir);
      raycaster.far = length + CAM.collisionPadM;
      rayHits.length = 0;
      raycaster.intersectObjects(rayCandidates, false, rayHits);
      if (rayHits.length > 0) {
        const d = rayHits[0].distance;
        boomLimit = Math.min(boomLimit, Math.max(0.2, d - 0.05));
        free = Math.min(free, Math.max(0.6, d - CAM.collisionPadM));
      }
    }
    return Math.min(free, boomLimit);
  };

  /** Heading of the car, blended towards the real velocity vector (drifts). Never flips upside down or in reverse. */
  const computeFollowYaw = () => {
    if (!prioraAsset || !chassis) return rigYaw;
    _up.set(0, 1, 0).applyQuaternion(prioraAsset.root.quaternion);
    // During heavy roll/inversion keep the last valid horizontal heading so camera never spins chaotically
    if (_up.y < 0.35) return lastStableYaw;

    _fwd.set(0, 0, 1).applyQuaternion(prioraAsset.root.quaternion);
    const flatLen = Math.hypot(_fwd.x, _fwd.z);
    if (flatLen > 0.25) {
      lastStableYaw = Math.atan2(_fwd.x, _fwd.z);
    }
    const heading = lastStableYaw;
    const vx = chassis.linearVel.x;
    const vz = chassis.linearVel.z;
    const speed = Math.hypot(vx, vz);
    if (speed < 2) return heading;
    const slip = wrapAngle(Math.atan2(vx, vz) - heading);
    const absSlip = Math.abs(slip);
    const speedWeight = THREE.MathUtils.smoothstep(speed, 2, 7);
    const driftWeight = THREE.MathUtils.lerp(0.35, 0.85, THREE.MathUtils.smoothstep(absSlip, 0.14, 0.48));
    // Fades to zero when the car moves backwards
    const forwardOnly = 1 - THREE.MathUtils.smoothstep(absSlip, 1.75, 2.35);
    return heading + slip * speedWeight * driftWeight * forwardOnly;
  };

  const speedRatio = () =>
    THREE.MathUtils.smoothstep(Math.abs(chassis?.telemetry.speedKmh ?? 0), 0, CAM.fovFullSpeedKmh);

  const portraitFovBoost = () => {
    const aspect = camera.aspect || 1;
    if (aspect >= 1) return 1;
    return Math.min(1.52, Math.pow(1 / aspect, 0.52));
  };

  const setFov = (target: number, k: number) => {
    const adjusted = Math.min(92, target * portraitFovBoost());
    if (Math.abs(camera.fov - adjusted) < 0.01) return;
    camera.fov += (adjusted - camera.fov) * k;
    camera.updateProjectionMatrix();
  };

  /** Continue from wherever the camera is now (returning from an orbit preset). */
  const seedRigFromCamera = () => {
    if (!prioraAsset) return;
    _pivot.copy(prioraAsset.root.position);
    _pivot.y += CAM.pivotHeight;
    _lookDir.subVectors(_pivot, camera.position);
    const flat = Math.hypot(_lookDir.x, _lookDir.z);
    const view = CHASE_VIEWS[chaseViewIndex];
    rigYaw = computeFollowYaw();
    rigDistance = view.distance;
    rigHeight = view.height;
    rigPivotY = _pivot.y;
    rigBoom = _lookDir.length();
    resetFreeLook();
    lookYaw = lookYawTarget = wrapAngle(Math.atan2(_lookDir.x, _lookDir.z) - rigYaw);
    lookPitch = lookPitchTarget =
      Math.atan2(-_lookDir.y, flat) - Math.atan2(view.height - CAM.pivotHeight, view.distance);
    rigReady = true;
  };

  const updateChaseCamera = (dt: number) => {
    if (!prioraAsset || !chassis) return;
    const snap = !rigReady;
    const k = (rate: number) => (snap ? 1 : damp(rate, dt));
    const view = CHASE_VIEWS[chaseViewIndex];
    const car = prioraAsset.root.position;
    const ratio = speedRatio();

    stepFreeLook(dt);

    rigYaw = wrapAngle(rigYaw + wrapAngle(computeFollowYaw() - rigYaw) * k(6.2));
    const distanceGoal = Math.max(2.6, view.distance + chaseDistanceOffsetM + ratio * 0.45);
    const heightGoal = Math.max(0.85, view.height + chaseHeightOffsetM + ratio * 0.12);
    rigDistance += (distanceGoal - rigDistance) * k(4.2);
    rigHeight += (heightGoal - rigHeight) * k(4.2);
    // X/Z stay locked to the car (no growing lag at speed), height damped calmly to absorb road bumps
    rigPivotY += (car.y + CAM.pivotHeight - rigPivotY) * k(7.5);
    _pivot.set(car.x, rigPivotY, car.z);

    const rise = rigHeight - CAM.pivotHeight;
    const baseElevation = Math.atan2(rise, rigDistance);
    const radius = Math.hypot(rise, rigDistance) + _surge.x;
    lookPitchTarget = THREE.MathUtils.clamp(
      lookPitchTarget,
      CAM.minElevation - baseElevation,
      CAM.maxElevation - baseElevation,
    );
    const elevation = THREE.MathUtils.clamp(
      baseElevation + lookPitch,
      CAM.minElevation,
      CAM.maxElevation,
    );

    const yaw = rigYaw + lookYaw;
    _lookDir.set(Math.sin(yaw), 0, Math.cos(yaw));
    _camRight.set(-Math.cos(yaw), 0, Math.sin(yaw));
    const lateral = THREE.MathUtils.clamp(_smoothAccelLat.v * 0.14, -0.16, 0.16);
    // Look ahead of the car only while the view is roughly behind it
    const ahead = CAM.lookAhead * (1 - Math.min(1, Math.abs(wrapAngle(lookYaw)) / 0.9));

    _desiredCamTarget
      .copy(_pivot)
      .addScaledVector(_lookDir, ahead)
      .addScaledVector(_camRight, lateral * 0.22);
    _desiredCamPos
      .copy(_pivot)
      .addScaledVector(_lookDir, -radius * Math.cos(elevation))
      .addScaledVector(_camRight, lateral);
    _desiredCamPos.y += radius * Math.sin(elevation);

    // Obstacles: fast pull-in, slow release
    const free = probeBoom(_pivot, _desiredCamPos);
    rigBoom = snap ? free : rigBoom + (free - rigBoom) * damp(free < rigBoom ? 22 : 3, dt);
    rigBoom = Math.min(rigBoom, boomLimit);
    _rayDir.subVectors(_desiredCamPos, _pivot).normalize();
    _desiredCamPos.copy(_pivot).addScaledVector(_rayDir, rigBoom);

    if (surfaceIndex) {
      const ground = surfaceIndex.sample(_desiredCamPos.x, _desiredCamPos.z, car.y).height;
      if (_desiredCamPos.y < ground + 0.55) _desiredCamPos.y = ground + 0.55;
    }

    camera.up.set(0, 1, 0);
    camera.position.copy(_desiredCamPos);
    controls.target.copy(_desiredCamTarget);
    camera.lookAt(_desiredCamTarget);
    setFov(
      CAM.fovBase + (CAM.fovMaxChase - CAM.fovBase) * ratio + _surge.x * 4,
      k(8),
    );

    // Procedural shake, applied after aiming so it never accumulates
    if (!paused) shakeTime += dt;
    const shake =
      paused || lookPointerId !== null
        ? 0
        : THREE.MathUtils.smoothstep(
            Math.abs(chassis.telemetry.speedKmh),
            CAM.shakeStartKmh,
            CAM.shakeFullKmh,
          ) * CAM.shakeAmplitudeM;
    if (shake > 0) {
      camera.translateX((Math.sin(shakeTime * 37) + Math.sin(shakeTime * 61) * 0.5) * shake * 0.6);
      camera.translateY((Math.sin(shakeTime * 43) + Math.sin(shakeTime * 71) * 0.5) * shake * 0.6);
    }
    rigReady = true;
  };

  const computeInteriorPose = (outPos: THREE.Vector3, outTarget: THREE.Vector3) => {
    if (!prioraAsset || !chassis) return;
    _carPos.copy(prioraAsset.root.position);
    _carQuat.copy(prioraAsset.root.quaternion);

    // Subtle physical head lean responding to acceleration/braking/cornering G + user forward/back adjustment
    _headOffset
      .copy(prioraAsset.anchors.driverEyeLocal)
      .add(
        _lookLocal.set(
          THREE.MathUtils.clamp(-_smoothAccelLat.v * 0.02, -0.03, 0.03),
          interiorHeightOffsetM +
            THREE.MathUtils.clamp(-Math.abs(_smoothAccelLong.v) * 0.008, -0.015, 0.015) +
            vibOffsetY * 0.35,
          interiorCamOffsetM + THREE.MathUtils.clamp(-_surge.x * 0.06, -0.05, 0.05),
        ),
      )
      .applyQuaternion(_carQuat)
      .add(_carPos);
    outPos.copy(_headOffset);

    outTarget
      .copy(prioraAsset.anchors.dashAnchorLocal)
      .add(_lookLocal.set(0, -0.02, 4.5))
      .applyQuaternion(_carQuat)
      .add(_carPos);
  };

  const setCameraPresetInternal = (preset: CameraPresetId) => {
    const previous = activeCamPreset;
    activeCamPreset = preset;
    controls.enabled = preset !== 'chase' && preset !== 'interior';
    if (!prioraAsset) return;
    // A repeated call (e.g. from a UI effect) must not reset the view
    if (preset === previous && preset === 'chase' && rigReady) return;
    if (preset === previous && preset === 'interior') return;

    endLook();
    if (preset !== 'chase' && preset !== 'interior' && lookLocked) {
      unlockMouseLook();
    }
    resetFreeLook();
    camTransitioning = false;

    if (preset === 'chase') {
      rigReady = false;
      if (previous !== 'chase' && previous !== 'interior') seedRigFromCamera();
      updateChaseCamera(0);
    } else if (preset === 'interior') {
      rigReady = false;
      updateInteriorCamera(0, true);
    } else {
      rigReady = false;
      camera.up.set(0, 1, 0);
      camera.fov = 56;
      camera.updateProjectionMatrix();
      _prevCarPos.copy(prioraAsset.root.position);
      snapOrbitView(preset);
      camTransitioning = true;
    }
  };

  const updateInteriorCamera = (dt: number, snap: boolean) => {
    if (!prioraAsset) return;
    stepFreeLook(dt);
    lookPitchTarget = THREE.MathUtils.clamp(
      lookPitchTarget,
      -CAM.cabinMaxPitchUp,
      CAM.cabinMaxPitchDown,
    );
    computeInteriorPose(_desiredCamPos, _desiredCamTarget);
    camera.position.copy(_desiredCamPos);
    controls.target.copy(_desiredCamTarget);
    // Subtle horizon/roll tilt follow in cabin
    _up.set(0, 1, 0).applyQuaternion(prioraAsset.root.quaternion);
    // Голова водителя частично компенсирует крен/дифферент: горизонт следует за кузовом, но не «дёргается» с ним.
    _camUp.set(0, 1, 0).lerp(_up, CABIN_HORIZON_FOLLOW).normalize();
    camera.up.lerp(_camUp, snap ? 1 : damp(16, dt)).normalize();
    camera.lookAt(_desiredCamTarget);
    camera.rotateOnWorldAxis(_up, lookYaw);
    // Голова водителя откидывается при разгоне и клюёт при торможении
    camera.rotateX(-lookPitch + _surge.x * 0.035);
    setFov(
      CAM.fovBase + (CAM.fovMaxCabin - CAM.fovBase) * speedRatio(),
      snap ? 1 : damp(3, dt),
    );
  };

  /** V: near -> medium -> far -> interior -> near. */
  const cycleCameraView = () => {
    let next: CameraPresetId = 'chase';
    if (activeCamPreset === 'chase') {
      if (chaseViewIndex < CHASE_VIEWS.length - 1) chaseViewIndex++;
      else next = 'interior';
    } else if (activeCamPreset === 'interior') {
      chaseViewIndex = 0;
    }
    setCameraPresetInternal(next);
    callbacks.onCameraChange?.(next);
    if (next === 'chase') {
      callbacks.onChaseDistanceChange?.(CHASE_DISTANCE_IDS[chaseViewIndex]);
    }
  };

  const updateShadowAndContact = () => {
    if (!prioraAsset || !chassis || !contactShadow || !surfaceIndex) return;
    const pos = chassis.rootPosition;
    const surf = surfaceIndex.sample(pos.x, pos.z, pos.y);
    contactShadow.position.set(pos.x, surf.height + 0.025, pos.z);
    const clearance = Math.max(0, pos.y - surf.height);
    const shadowMat = contactShadow.material as THREE.MeshBasicMaterial;
    shadowMat.opacity = THREE.MathUtils.clamp(0.72 - clearance * 1.1, 0.12, 0.72);

    // Align contact shadow yaw with car horizontal heading
    _fwd.set(0, 0, 1).applyQuaternion(prioraAsset.root.quaternion);
    const yaw = Math.atan2(_fwd.x, _fwd.z);
    // Lie flat on the sampled (physical) surface instead of a horizontal plane, otherwise the
    // 4.9 m long disc dips under the asphalt on any slope and its ends clip/flicker.
    _shadowNormal.set(surf.normal.x, surf.normal.y, surf.normal.z).normalize();
    _shadowQuat.setFromUnitVectors(_UP_Y, _shadowNormal);
    _shadowYaw.setFromAxisAngle(_UP_Y, yaw);
    contactShadow.quaternion
      .copy(_shadowQuat)
      .multiply(_shadowYaw)
      .multiply(_SHADOW_FLAT);

    // Follow directional sun frustum smoothly around the Priora
    sun.position.set(pos.x + 38, pos.y + 62, pos.z + 24);
    sun.target.position.set(pos.x, pos.y, pos.z);
    sun.target.updateMatrixWorld();
  };

  const noopHandle = (): GameEngineHandle => ({
    setPreset: () => {},
    setCameraPreset: () => {},
    setChaseDistance: () => {},
    setInteriorCamOffset: () => {},
    setInteriorCamHeightOffset: () => {},
    setChaseCamOffsets: () => {},
    setDrawDistance: () => {},
    setHeadlights: () => {},
    setMouseLook: () => {},
    setMuted: () => {},
    unlockAudio: () => {},
    setPaused: () => {},
    setHapticsEnabled: () => {},
    setSteerSensitivity: () => {},
    setThrottleOverride: () => {},
    setClutchOverride: () => {},
    requestGear: () => {},
    triggerIgnitionAction: () => {},
    resetCar: () => {},
    dispose: () => {},
  });

  try {
    callbacks.onLoadProgress('Загрузка 3D-карты города...', 0.14);
    cityVisual = await loadGlbCityVisual(renderer.capabilities.getMaxAnisotropy(), {
      isSoftwareGl,
    });
    if (disposed) {
      cityVisual.dispose();
      return noopHandle();
    }

    const initPreset = QUALITY_PRESETS[activePresetId];
    cityVisual.setShadows(initPreset.shadows, initPreset.shadows);
    scene.add(cityVisual.group);
    surfaceIndex = cityVisual.surfaceIndex;
    world = cityVisual.obstacleWorld;
    spawnPose = cityVisual.spawnPose;
    buildCameraColliders(cityVisual.group);

    callbacks.onLoadProgress('Загрузка Lada Priora (23 МБ)...', 0.42);
    prioraAsset = await loadPrioraModel({
      manifestUrl: '/models/priora.manifest.json',
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
      isSoftwareGl,
      onProgress: (frac) => {
        callbacks.onLoadProgress(
          `Загрузка Lada Priora (${Math.round(frac * 100)}%)...`,
          0.42 + frac * 0.48,
        );
      },
    });

    if (disposed) {
      prioraAsset.dispose();
      cityVisual.dispose();
      return noopHandle();
    }

    prioraAsset.setLod(QUALITY_PRESETS[activePresetId].prioraLod);
    prioraAsset.setShadows(!isSoftwareGl && QUALITY_PRESETS[activePresetId].shadows);

    chassis = createCarChassisState({
      x: spawnPose.x,
      y: spawnPose.y,
      z: spawnPose.z,
      heading: spawnPose.heading,
      normal: spawnPose.normal,
    });
    drivetrain = createDrivetrainState({running: false, gear: 'N'});
    prioraAsset.applyChassisPose(chassis);
    _prevCarPos.copy(prioraAsset.root.position);
    scene.add(prioraAsset.root);

    contactShadow = createContactShadowDisc();
    scene.add(contactShadow);
    updateShadowAndContact();

    setCameraPresetInternal(activeCamPreset);
    if (activeCamPreset !== 'chase' && activeCamPreset !== 'interior') {
      camera.position.copy(_desiredCamPos);
      controls.target.copy(_desiredCamTarget);
      camTransitioning = false;
      controls.update();
    }

    cityVisual.updateDrawDistance(camera.position.x, camera.position.z, drawDistanceM);
    if (!isSoftwareGl) {
      callbacks.onLoadProgress('Компиляция шейдеров...', 0.96);
      renderer.compile(scene, camera);
    }

    sky.position.copy(camera.position);
    renderer.render(scene, camera);
    callbacks.onReady(spawnPose);
  } catch (err) {
    callbacks.onError(err instanceof Error ? err.message : String(err));
  }

  const FIXED_DT = PRIORA_PHYSICS.simulation.fixedDt;
  const MAX_FRAME_DT = PRIORA_PHYSICS.simulation.maxFrameDt;
  let lastNow = performance.now();
  let accumulator = 0;
  let fpsTimer = 0;
  let frameCounter = 0;
  let currentFps = 60;
  let telemetryEmitTimer = 0;
  let currentStreetName = spawnPose.streetName;
  let streetCheckTimer = 0;

  const sampleControls = (stepDt: number) => {
    const kThrottle = keysPressed.has('KeyW') || keysPressed.has('ArrowUp') ? 1 : 0;
    const kBrake = keysPressed.has('KeyS') || keysPressed.has('ArrowDown') ? 1 : 0;
    const kLeft = keysPressed.has('KeyA') || keysPressed.has('ArrowLeft') ? 1 : 0;
    const kRight = keysPressed.has('KeyD') || keysPressed.has('ArrowRight') ? 1 : 0;
    const kHandbrake = keysPressed.has('Space');

    const clutchKeyHeld =
      keysPressed.has('ShiftLeft') ||
      keysPressed.has('ShiftRight') ||
      keysPressed.has('KeyQ');
    if (clutchKeyHeld) {
      clutchCurrent = Math.min(1, clutchCurrent + 10 * stepDt);
    } else {
      // Shift drops the clutch realistically (~0.15s) so dumping without gas stalls.
      // Hold KeyQ to feather smoothly through the bite point (~0.42 /s).
      const releaseRate = smoothClutchActive ? 0.42 : 6.5;
      clutchCurrent = Math.max(0, clutchCurrent - releaseRate * stepDt);
      if (clutchCurrent === 0) smoothClutchActive = false;
    }

    const touch = getTouchState();
    stepTouchSteerSelfCenter(touch, chassis?.telemetry.speedKmh ?? 0, stepDt);

    const rawPads =
      typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
        ? navigator.getGamepads()
        : [];
    const gamepad = sampleGamepadList(rawPads, gamepadTracker);
    lastGamepadConnected = gamepad.connected;
    lastGamepadName = gamepad.name;

    if (gamepad.shiftUpEdge) stepGearSequential(1);
    if (gamepad.shiftDownEdge) stepGearSequential(-1);
    if (gamepad.ignitionEdge) triggerIgnition();
    if (gamepad.cameraEdge) {
      const idx = DRIVING_CAMERA_CYCLE.indexOf(activeCamPreset);
      const next = DRIVING_CAMERA_CYCLE[(idx + 1) % DRIVING_CAMERA_CYCLE.length];
      setCameraPresetInternal(next);
      callbacks.onCameraChange?.(next);
    }
    if (gamepad.pauseEdge) {
      callbacks.onPauseRequest?.();
    }

    const keyHeldCrank = keysPressed.has('KeyK') || keysPressed.has('KeyI');
    if (autoCrankTimerSec > 0) {
      autoCrankTimerSec = Math.max(0, autoCrankTimerSec - stepDt);
      if (drivetrain?.ignition === 'running') autoCrankTimerSec = 0;
    }
    const keyCranking =
      (keyHeldCrank && drivetrain?.ignition !== 'running') || autoCrankTimerSec > 0;

    const gearReq = pendingGearRequest;
    pendingGearRequest = null;

    const combined = combineInputSources({
      keyboardSteer: kLeft - kRight,
      keyboardThrottle: kThrottle,
      keyboardBrake: kBrake,
      keyboardClutchCurrent: clutchCurrent,
      keyboardHandbrake: kHandbrake,
      keyboardCranking: keyCranking,
      touch,
      gamepad,
      throttleOverride,
      clutchOverride,
      pendingGearRequest: gearReq,
    });
    combined.steer = THREE.MathUtils.clamp(combined.steer * steerSensitivity, -1, 1);
    return combined;
  };

  const afterDraw = (cb: () => void) => {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (!gl.fenceSync) {
      frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  };

  const tick = () => {
    if (disposed) return;
    const now = performance.now();
    const rawDt = Math.max(0, (now - lastNow) / 1000);
    lastNow = now;
    const dt = Math.min(rawDt, MAX_FRAME_DT);

    if (!paused && chassis && drivetrain && surfaceIndex) {
      accumulator += dt;
      let steps = 0;
      while (accumulator >= FIXED_DT && steps < 8) {
        const ctrl = sampleControls(FIXED_DT);

        stepCoupledPowertrain(
          chassis,
          drivetrain,
          {
            throttle: ctrl.throttle,
            clutchPedal: ctrl.clutchPedal,
            keyCranking: ctrl.keyCranking,
            gearRequest: ctrl.gearRequest,
          },
          {
            brake: ctrl.brake,
            steer: ctrl.steer,
            handbrake: ctrl.handbrake,
          },
          FIXED_DT,
          {
            sampler: surfaceIndex.sample,
            world,
          },
        );

        // Haptic triggers tied strictly to live drivetrain state transitions
        if (drivetrain.gear !== prevGearForHaptics) {
          triggerHaptic('shiftOk', hapticsEnabled);
          prevGearForHaptics = drivetrain.gear;
        }
        if (
          drivetrain.telemetry.gearError &&
          drivetrain.telemetry.gearError !== prevGearErrorForHaptics
        ) {
          triggerHaptic('shiftGrind', hapticsEnabled);
        }
        prevGearErrorForHaptics = drivetrain.telemetry.gearError;

        if (drivetrain.ignition !== prevIgnitionForHaptics) {
          if (drivetrain.ignition === 'stalled') {
            triggerHaptic('stall', hapticsEnabled);
          } else if (prevIgnitionForHaptics === 'crank' && drivetrain.ignition === 'running') {
            triggerHaptic('crankCatch', hapticsEnabled);
          }
          prevIgnitionForHaptics = drivetrain.ignition;
        }

        accumulator -= FIXED_DT;
        steps++;
      }

      // Physical chassis shudder only during heavy high-gear lugging while rolling (never at idle/clutch press)
      const isLugShudder =
        drivetrain.telemetry.vibrationEvent === 'lug' && chassis.telemetry.speedKmh > 3;
      const vibAmp = isLugShudder ? drivetrain.telemetry.vibrationIntensity : 0;
      const vibFreq = isLugShudder ? drivetrain.telemetry.vibrationFreqHz : 0;
      if (vibAmp > 0.05 && vibFreq > 0) {
        vibPhase = (vibPhase + vibFreq * 2 * Math.PI * dt) % (Math.PI * 20);
        vibOffsetY = Math.sin(vibPhase) * vibAmp * 0.0028;
        vibRoll = Math.sin(vibPhase * 1.3) * vibAmp * 0.0022;
      } else {
        vibOffsetY = 0;
        vibRoll = 0;
      }

      if (prioraAsset) {
        _prevCarPos.copy(prioraAsset.root.position);
        prioraAsset.applyChassisPose(chassis);
        const invStageScale = 1 / Math.max(1e-4, prioraAsset.bodyGroup.parent?.scale.y ?? 1);
        prioraAsset.bodyGroup.position.y = vibOffsetY * invStageScale;
        prioraAsset.bodyGroup.rotation.z = vibRoll;
        updateShadowAndContact();
      }

      // Smooth G-force cues for chase & interior cameras (deadzone when stationary so parked car never jitters)
      const movingEnoughForG = Math.abs(chassis.telemetry.speedKmh) > 1.2;
      const rawLongG = movingEnoughForG ? chassis.telemetry.accelLongG : 0;
      const rawLatG = movingEnoughForG ? chassis.telemetry.accelLatG : 0;
      const kG = 1 - Math.exp(-8 * dt);
      _smoothAccelLong.v += (rawLongG - _smoothAccelLong.v) * kG;
      _smoothAccelLat.v += (rawLatG - _smoothAccelLat.v) * kG;

      // Инерционная пружина камеры (ТОЛЬКО вид, физика кузова не затрагивается).
      // Раньше: k=85, c=10 -> ζ≈0.54, т.е. ~13% перелёта и «качели» после каждого разгона/торможения.
      // Теперь: ω≈9 рад/с, ζ≈0.95 -> камера мягко доезжает до цели без отскока.
      const surgeGoal = THREE.MathUtils.clamp(rawLongG * 1.0, -0.55, 0.6);
      const surgeDt = Math.min(dt, 1 / 30); // устойчивость явного шага при просадках FPS
      _surge.v += ((surgeGoal - _surge.x) * SURGE_STIFFNESS - _surge.v * SURGE_DAMPING) * surgeDt;
      _surge.x += _surge.v * surgeDt;

      // Реальный угол передних колёс -> виджет руля (без дополнительной фильтрации = без запаздывания).
      // Знак как в prioraLoader: steerAngleRad > 0 = поворот влево = +steer.
      const touchVis = getTouchState();
      const frontSteerRad = (chassis.wheels[0].steerAngleRad + chassis.wheels[1].steerAngleRad) * 0.5;
      const steerNorm = THREE.MathUtils.clamp(frontSteerRad / STEER_VISUAL_FULL_LOCK_RAD, -1, 1);
      touchVis.steerVisual = steerNorm;

      // Drive 3D steering wheel (exact column axis, ±540°), 5+R H-gate shifter animation & brake/headlights
      if (prioraAsset) {
        prioraAsset.updateInteriorControls(
          steerNorm,
          drivetrain?.gear ?? 'N',
          dt,
          drivetrain?.telemetry.vibrationIntensity ?? 0,
        );
        prioraAsset.setBrakeLights(chassis.telemetry.brake);
      }
    }

    audio.update(dt, {
      paused,
      drivetrain: drivetrain?.telemetry ?? null,
      physics: chassis?.telemetry ?? null,
    });

    // Update active camera rig
    if (prioraAsset && chassis) {
      if (activeCamPreset === 'chase') {
        updateChaseCamera(dt);
      } else if (activeCamPreset === 'interior') {
        updateInteriorCamera(dt, false);
      } else {
        camera.up.set(0, 1, 0);
        // Follow moving Priora cleanly in orbit/inspection views
        _carDelta.subVectors(prioraAsset.root.position, _prevCarPos);
        _prevCarPos.copy(prioraAsset.root.position);
        if (_carDelta.lengthSq() > 1e-8) {
          camera.position.add(_carDelta);
          controls.target.add(_carDelta);
          _desiredCamPos.add(_carDelta);
          _desiredCamTarget.add(_carDelta);
        }
        if (camTransitioning && !orbitUserInteracting) {
          if (isSoftwareGl) {
            camera.position.copy(_desiredCamPos);
            controls.target.copy(_desiredCamTarget);
            camTransitioning = false;
          } else {
            const k = damp(8, dt);
            camera.position.lerp(_desiredCamPos, k);
            controls.target.lerp(_desiredCamTarget, k);
            if (camera.position.distanceTo(_desiredCamPos) < 0.03) {
              camTransitioning = false;
            }
          }
        }
        controls.update();
      }
    }

    sky.position.copy(camera.position);
    lastCullTick++;
    if (cityVisual && lastCullTick >= 6) {
      lastCullTick = 0;
      cityVisual.updateDrawDistance(camera.position.x, camera.position.z, drawDistanceM);
    }
    renderer.render(scene, camera);

    frameCounter++;
    fpsTimer += rawDt;
    telemetryEmitTimer += rawDt;
    streetCheckTimer += rawDt;

    if (streetCheckTimer >= 0.45 && chassis && surfaceIndex) {
      streetCheckTimer = 0;
      currentStreetName = surfaceIndex.streetNameAt(
        chassis.rootPosition.x,
        chassis.rootPosition.z,
      );
    }

    if (fpsTimer >= 0.5) {
      currentFps = Math.round(frameCounter / fpsTimer);
      frameCounter = 0;
      fpsTimer = 0;
      // Graphics preset and renderScale stay strictly fixed to user choice (no automatic downgrades)
    }

    // Emit HUD telemetry at ~10 Hz (decoupled from 120 Hz physics)
    if (telemetryEmitTimer >= 0.1) {
      telemetryEmitTimer = 0;
      callbacks.onTelemetry({
        fps: currentFps,
        fixedHz: PRIORA_PHYSICS.simulation.fixedHz,
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        prioraTris: prioraAsset?.triangleCountActive ?? 0,
        streetName: currentStreetName,
        activePreset: activePresetId,
        dynamicScale: dynamicRenderScale,
        canReach60Fps: true,
        lowFpsNotice: false,
        gamepadConnected: lastGamepadConnected,
        gamepadName: lastGamepadName,
        physics: chassis ? {...chassis.telemetry} : null,
        drivetrain: drivetrain ? {...drivetrain.telemetry} : null,
      });
    }

    if (isSoftwareGl) afterDraw(tick);
    else frameId = requestAnimationFrame(tick);
  };

  const applyPreset = (id: QualityPresetId) => {
    activePresetId = id;
    const preset = QUALITY_PRESETS[id];
    dynamicRenderScale = preset.renderScale;
    renderer.shadowMap.enabled = !isSoftwareGl && preset.shadows;
    sun.castShadow = !isSoftwareGl && preset.shadows;
    cityVisual?.setShadows(preset.shadows, id === 'high' || id === 'ultra');
    if (prioraAsset) {
      prioraAsset.setLod(preset.prioraLod);
      prioraAsset.setShadows(!isSoftwareGl && preset.shadows);
    }
    applyRendererSize();
  };

  if (isSoftwareGl) afterDraw(tick);
  else frameId = requestAnimationFrame(tick);

  return {
    setPreset: applyPreset,
    setCameraPreset: setCameraPresetInternal,
    setChaseDistance: (distance: ChaseDistance) => {
      const idx = CHASE_DISTANCE_IDS.indexOf(distance);
      if (idx >= 0) chaseViewIndex = idx;
    },
    setInteriorCamOffset: (offsetM: number) => {
      interiorCamOffsetM = THREE.MathUtils.clamp(Number.isFinite(offsetM) ? offsetM : 0, -0.22, 0.22);
      if (activeCamPreset === 'interior') updateInteriorCamera(0, true);
    },
    setInteriorCamHeightOffset: (offsetM: number) => {
      interiorHeightOffsetM = THREE.MathUtils.clamp(Number.isFinite(offsetM) ? offsetM : 0, -0.14, 0.16);
      if (activeCamPreset === 'interior') updateInteriorCamera(0, true);
    },
    setChaseCamOffsets: (distanceOffsetM: number, heightOffsetM: number) => {
      chaseDistanceOffsetM = THREE.MathUtils.clamp(
        Number.isFinite(distanceOffsetM) ? distanceOffsetM : 0,
        -1.5,
        3.0,
      );
      chaseHeightOffsetM = THREE.MathUtils.clamp(
        Number.isFinite(heightOffsetM) ? heightOffsetM : 0,
        -0.7,
        1.8,
      );
      if (activeCamPreset === 'chase') {
        rigReady = false;
        updateChaseCamera(0);
      }
    },
    setDrawDistance: (meters: number) => {
      drawDistanceM = THREE.MathUtils.clamp(Number.isFinite(meters) ? meters : 680, 280, 1400);
      applyRendererSize();
      cityVisual?.updateDrawDistance(camera.position.x, camera.position.z, drawDistanceM);
    },
    setHeadlights: (on: boolean) => {
      headlightsOn = Boolean(on);
      prioraAsset?.setHeadlights(headlightsOn);
    },
    setMouseLook: (enabled: boolean) => {
      mouseLookEnabled = enabled;
      if (!enabled) {
        if (lookPointerId !== null) endLook();
        if (lookLocked) unlockMouseLook();
      }
    },
    setMuted: (muted: boolean) => {
      audio.setMuted(muted);
    },
    unlockAudio: () => {
      audio.unlock();
    },
    setPaused: (next) => {
      paused = next;
      if (next) {
        clearInputs();
        if (lookLocked) unlockMouseLook();
      }
    },
    setHapticsEnabled: (enabled) => {
      hapticsEnabled = enabled;
    },
    setSteerSensitivity: (val) => {
      steerSensitivity = THREE.MathUtils.clamp(Number.isFinite(val) ? val : 1.0, 0.4, 2.2);
    },
    setThrottleOverride: (val) => {
      throttleOverride = val;
    },
    setClutchOverride: (val) => {
      clutchOverride = val;
    },
    requestGear: (gear) => {
      audio.unlock();
      pendingGearRequest = gear;
    },
    triggerIgnitionAction: () => {
      audio.unlock();
      triggerIgnition();
    },
    resetCar: (dropHeightM = 0) => {
      if (!chassis || !prioraAsset) return;
      chassis = createCarChassisState({
        x: spawnPose.x,
        y: spawnPose.y,
        z: spawnPose.z,
        heading: spawnPose.heading,
        normal: spawnPose.normal,
        dropHeightM,
      });
      drivetrain = createDrivetrainState({running: false, gear: 'N'});
      pendingGearRequest = null;
      autoCrankTimerSec = 0;
      prevGearForHaptics = 'N';
      prevIgnitionForHaptics = 'off';
      prevGearErrorForHaptics = null;
      const t = getTouchState();
      t.steerActive = false;
      t.steerValue = 0;
      t.steerVisual = 0;
      t.throttle = 0;
      t.brake = 0;
      t.clutchSticky = 0;
      t.handbrakeLatch = false;
      vibPhase = 0;
      vibOffsetY = 0;
      vibRoll = 0;
      prioraAsset.bodyGroup.position.y = 0;
      prioraAsset.bodyGroup.rotation.z = 0;
      prioraAsset.applyChassisPose(chassis);
      _prevCarPos.copy(prioraAsset.root.position);
      updateShadowAndContact();
      rigReady = false; // the car teleported: snap the camera with it
      _surge.x = _surge.v = 0;
      resetFreeLook();
      if (activeCamPreset === 'chase') updateChaseCamera(0);
      else setCameraPresetInternal(activeCamPreset);
    },
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', clearInputs);
      document.removeEventListener('visibilitychange', clearInputs);
      controls.dispose();
      endLook();
      unlockMouseLook();
      renderer.domElement.removeEventListener('pointerdown', onLookDown);
      renderer.domElement.removeEventListener('pointermove', onLookMove);
      renderer.domElement.removeEventListener('pointerup', onLookUp);
      renderer.domElement.removeEventListener('pointercancel', onLookUp);
      renderer.domElement.removeEventListener('lostpointercapture', onLookUp);
      renderer.domElement.removeEventListener('auxclick', onAuxClick);
      window.removeEventListener('mousemove', onLockedMouseMove);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      window.removeEventListener('blur', onLookBlur);
      colliderMeshes.forEach((m) => m.geometry.dispose());
      colliderMaterial.dispose();
      colliderCells.clear();
      audio.dispose();
      prioraAsset?.dispose();
      cityVisual?.dispose();
      envTex.dispose();
      renderer.dispose();
    },
  };
}
