import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {raycastWallMesh} from '../world/wallMesh';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {PRIORA_PHYSICS, type GearId} from '../config/prioraPhysics';
import {QUALITY_PRESETS, type DeviceProfile, type QualityPresetId} from '../config/qualityPresets';
import {type WorldModel} from '../world/model';
import {disposeTree} from '../render/dispose';
import {createSurfaceSample, type WorldSurfaceIndex} from '../world/surface';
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
  WHEEL_MOUNTS,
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
  type CombineInputsParams,
} from '../input/inputManager';
import {haptics} from '../input/haptics';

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
  onMotion?: (longG: number, latG: number, steer: number) => void;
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
  setModel: (file: Blob | null, reverse?: boolean) => Promise<void>;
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
  cabinMaxYaw: 1.68,
  cabinMaxPitchUp: 0.52,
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

  let steerSensitivity = 1.0;
  let interiorCamOffsetM = 0.0;
  let interiorHeightOffsetM = 0.0;
  let chaseDistanceOffsetM = 0.0;
  let chaseHeightOffsetM = 0.0;
  let headlightsOn = false;
  let drawDistanceM = QUALITY_PRESETS[initialPreset].drawDistance;

  const isSoftwareGl = device.isSoftwareGl;
  let activePresetId: QualityPresetId = initialPreset;
  let activeCamPreset: CameraPresetId = initialCamera;
  let dynamicRenderScale = QUALITY_PRESETS[activePresetId].renderScale;

  const renderer = new THREE.WebGLRenderer({
    antialias: !device.hasTouch && !isSoftwareGl && QUALITY_PRESETS[activePresetId].antialias,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.16;
  renderer.shadowMap.enabled = !isSoftwareGl && QUALITY_PRESETS[activePresetId].shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.innerHTML = '';
  container.appendChild(renderer.domElement);
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';

  const scene = new THREE.Scene();
  const skyHorizonHex = 0xb6daf6;
  scene.background = new THREE.Color(skyHorizonHex);
  const linearFog = new THREE.Fog(skyHorizonHex, drawDistanceM * 0.42, drawDistanceM);
  scene.fog = linearFog;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  room.dispose();
  scene.environment = environment.texture;
  pmrem.dispose();
  // Natural daylight environment reflections (prevents washed-out interior/glass)
  (scene as THREE.Scene & {environmentIntensity?: number}).environmentIntensity = 0.78;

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
        topColor: {value: new THREE.Color(0x1762bf)},
        bottomColor: {value: new THREE.Color(skyHorizonHex)},
        sunDir: {value: new THREE.Vector3(0.55, 0.62, 0.45).normalize()},
      },
      vertexShader: `varying vec3 vPos; void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 topColor, bottomColor, sunDir; varying vec3 vPos;
        void main() {
          vec3 d = normalize(vPos);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(bottomColor, topColor, pow(h, 0.30));
          float s = max(dot(d, sunDir), 0.0);
          col += vec3(1.0, 0.94, 0.82) * smoothstep(0.9985, 0.9996, s);
          col += vec3(1.0, 0.90, 0.75) * 0.22 * pow(s, 36.0);
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }
      `,
    }),
  );
  sky.renderOrder = -1000;
  sky.frustumCulled = false;
  scene.add(sky);

  const ambient = new THREE.AmbientLight(0xd3e4ff, 0.44);
  scene.add(ambient);

  const hemi = new THREE.HemisphereLight(0xc0e2ff, 0x958271, 1.51);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff0d9, 3.08);
  sun.castShadow = !isSoftwareGl && QUALITY_PRESETS[activePresetId].shadows;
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

  // Город статичен: карту теней перерисовываем только когда тень-камера сдвинулась.
  // Машина в эту карту не попадает (кроме «Ультра»), под ней контактная тень.
  const SHADOW_SNAP_M = 8;
  const configureShadows = () => {
    const preset = QUALITY_PRESETS[activePresetId];
    if (sun.shadow.mapSize.x !== preset.shadowMapSize) {
      sun.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    renderer.shadowMap.autoUpdate = activePresetId === 'ultra';
    renderer.shadowMap.needsUpdate = true;
  };
  configureShadows();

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
    const cappedDpr = Math.min(window.devicePixelRatio || 1, 2);
    const baseDpr = isSoftwareGl ? 1 : Math.min(cappedDpr, preset.maxDpr);
    const effectiveDpr = Math.max(0.65, baseDpr * dynamicRenderScale);
    renderer.setPixelRatio(Math.min(effectiveDpr, 2));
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
    if (paused || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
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
    t.steerValue = 0;
    pendingGearRequest = null;
    // The touch clutch is a latched slider. Pausing must not dump it in gear.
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
  const cameraGround = createSurfaceSample();
  const shadowGround = createSurfaceSample();
  const wheelGround = createSurfaceSample();
  const contactPoint = new THREE.Vector3();
  const previousPos = new THREE.Vector3();
  const previousQuat = new THREE.Quaternion();
  const nextQuat = new THREE.Quaternion();
  let havePreviousPose = false;
  let previousFL = 0,
    previousFR = 0;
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
      _desiredCamPos.copy(_carPos).addScaledVector(_right, 5.1).addScaledVector(_up, 1.25);
      _desiredCamTarget.copy(_carPos).addScaledVector(_up, 0.7);
    } else if (preset === 'rear') {
      _desiredCamPos.copy(_carPos).addScaledVector(_fwd, -5.0).addScaledVector(_up, 1.55);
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
  let lookTime = 0,
    yawVelocity = 0,
    pitchVelocity = 0;
  const boundHead = () => {
    if (activeCamPreset !== 'interior') return;
    lookYawTarget = THREE.MathUtils.clamp(lookYawTarget, -CAM.cabinMaxYaw, CAM.cabinMaxYaw);
    lookPitchTarget = THREE.MathUtils.clamp(lookPitchTarget, -CAM.cabinMaxPitchUp, CAM.cabinMaxPitchDown);
  };
  // Middle mouse button (СКМ) toggles fixed free-look without holding any button
  let lookLocked = false;
  let lookPointerLockActive = false;
  let lockLastValid = false;
  let lockLastX = 0;
  let lockLastY = 0;

  const resetFreeLook = () => {
    yawVelocity = pitchVelocity = 0;
    lookYaw = lookPitch = lookYawTarget = lookPitchTarget = 0;
    lookIdleSec = CAM.returnDelaySec;
  };

  let mouseLookEnabled = true;

  const unlockMouseLook = () => {
    lookLocked = false;
    lockLastValid = false;
    renderer.domElement.style.cursor = '';
    if (
      document.pointerLockElement === renderer.domElement &&
      typeof document.exitPointerLock === 'function'
    ) {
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
    yawVelocity = pitchVelocity = 0;
    lookTime = e.timeStamp;
    lookPointerId = e.pointerId;
    lookLastX = e.clientX;
    lookLastY = e.clientY;
    lookIdleSec = 0;
    renderer.domElement.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onLookMove = (e: PointerEvent) => {
    if (lookLocked || e.pointerId !== lookPointerId) return;
    const elapsed = Math.max(0.008, (e.timeStamp - lookTime) / 1000);
    lookTime = e.timeStamp;
    const dx = (e.clientX - lookLastX) * CAM.dragSensitivity;
    const dy = (e.clientY - lookLastY) * CAM.dragSensitivity;
    lookYawTarget -= dx;
    lookPitchTarget += dy;
    boundHead();
    if (activeCamPreset === 'interior') {
      yawVelocity = THREE.MathUtils.clamp(-dx / elapsed, -3, 3);
      pitchVelocity = THREE.MathUtils.clamp(dy / elapsed, -1.7, 1.7);
    }
    lookLastX = e.clientX;
    lookLastY = e.clientY;
    lookIdleSec = 0;
  };
  const onLookUp = (e: PointerEvent) => {
    if (e.pointerId !== lookPointerId) return;
    if (e.type !== 'pointerup' || e.timeStamp - lookTime > 85) yawVelocity = pitchVelocity = 0;
    endLook();
  };
  const onLookBlur = () => {
    yawVelocity = pitchVelocity = 0;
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
      if (activeCamPreset === 'interior') {
        const decay = Math.exp(-12 * dt);
        lookYawTarget += (yawVelocity * (1 - decay)) / 12;
        lookPitchTarget += (pitchVelocity * (1 - decay)) / 12;
        yawVelocity *= decay;
        pitchVelocity *= decay;
      }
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
    boundHead();
    const k = damp(18, dt);
    lookYaw += (lookYawTarget - lookYaw) * k;
    lookPitch += (lookPitchTarget - lookPitch) * k;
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

    let free = length;
    for (let side = -1; side <= 1; side++) {
      _rayOrigin.copy(from).addScaledVector(_camRight, side * CAM.probeHalfWidthM);
      const walls = world?.wallMesh;
      if (!walls) continue;
      const far = length + CAM.collisionPadM;
      const d = raycastWallMesh(
        walls,
        _rayOrigin.x,
        _rayOrigin.y,
        _rayOrigin.z,
        _rayDir.x,
        _rayDir.y,
        _rayDir.z,
        far,
      );
      if (d < far) {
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

  const easeRig = (rate: number, dt: number, snap: boolean) => (snap ? 1 : damp(rate, dt));
  const updateChaseCamera = (dt: number) => {
    if (!prioraAsset || !chassis) return;
    const snap = !rigReady;
    const view = CHASE_VIEWS[chaseViewIndex];
    const car = prioraAsset.root.position;
    const ratio = speedRatio();

    stepFreeLook(dt);

    rigYaw = wrapAngle(rigYaw + wrapAngle(computeFollowYaw() - rigYaw) * easeRig(6.2, dt, snap));
    const distanceGoal = Math.max(2.6, view.distance + chaseDistanceOffsetM + ratio * 0.45);
    const heightGoal = Math.max(0.85, view.height + chaseHeightOffsetM + ratio * 0.12);
    rigDistance += (distanceGoal - rigDistance) * easeRig(4.2, dt, snap);
    rigHeight += (heightGoal - rigHeight) * easeRig(4.2, dt, snap);
    // X/Z stay locked to the car (no growing lag at speed), height damped calmly to absorb road bumps
    rigPivotY += (car.y + CAM.pivotHeight - rigPivotY) * easeRig(7.5, dt, snap);
    _pivot.set(car.x, rigPivotY, car.z);

    const rise = rigHeight - CAM.pivotHeight;
    const baseElevation = Math.atan2(rise, rigDistance);
    const radius = Math.hypot(rise, rigDistance) + _surge.x;
    lookPitchTarget = THREE.MathUtils.clamp(
      lookPitchTarget,
      CAM.minElevation - baseElevation,
      CAM.maxElevation - baseElevation,
    );
    const elevation = THREE.MathUtils.clamp(baseElevation + lookPitch, CAM.minElevation, CAM.maxElevation);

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
      const ground = surfaceIndex.sample(_desiredCamPos.x, _desiredCamPos.z, car.y, cameraGround).height;
      if (_desiredCamPos.y < ground + 0.55) _desiredCamPos.y = ground + 0.55;
    }

    camera.up.set(0, 1, 0);
    camera.position.copy(_desiredCamPos);
    controls.target.copy(_desiredCamTarget);
    camera.lookAt(_desiredCamTarget);
    setFov(CAM.fovBase + (CAM.fovMaxChase - CAM.fovBase) * ratio + _surge.x * 4, easeRig(8, dt, snap));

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
    prioraAsset?.setCabinLight(preset === 'interior');
    controls.enabled = preset !== 'chase' && preset !== 'interior';
    if (!prioraAsset) return;
    // A repeated call (e.g. from a UI effect) must not reset the view
    if (preset === previous && preset === 'chase' && rigReady) return;
    camera.near = preset === 'interior' ? 0.035 : 0.12;
    camera.updateProjectionMatrix();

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
    lookPitchTarget = THREE.MathUtils.clamp(lookPitchTarget, -CAM.cabinMaxPitchUp, CAM.cabinMaxPitchDown);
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
    setFov(68 + 5 * speedRatio(), snap ? 1 : damp(3, dt));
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

  // Interpolation may still place a tyre on the upper side of a curb
  // for one frame after the physics wheel has already crossed its edge.
  const seatRenderedWheels = (car: PrioraVehicleAsset, state: CarChassisState, index: WorldSurfaceIndex) => {
    const {root, wheels, anchors} = car;
    _up.set(0, 1, 0).applyQuaternion(root.quaternion);
    if (_up.y < 0.5) return;
    for (let i = 0; i < 4; i++) {
      const m = WHEEL_MOUNTS[i],
        tyre = state.wheels[i];
      contactPoint
        .set(m.x, tyre.visualTravelOffsetM, m.z)
        .applyQuaternion(root.quaternion)
        .add(root.position);
      const floor = index.sample(contactPoint.x, contactPoint.z, tyre.roadHeight, wheelGround, 0.65);
      const delta = floor.height - contactPoint.y;
      if (floor.missing || delta <= 0 || delta > 0.35) continue;
      const hub = i === 0 ? wheels.steerFL : i === 1 ? wheels.steerFR : i === 2 ? wheels.hubRL : wheels.hubRR;
      hub.position.y += delta / (_up.y * anchors.scaleToMeters);
    }
  };

  const updateShadowAndContact = () => {
    if (!prioraAsset || !chassis || !contactShadow || !surfaceIndex) return;
    const pos = prioraAsset.root.position;
    const surf = surfaceIndex.sample(pos.x, pos.z, pos.y, shadowGround);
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
    contactShadow.quaternion.copy(_shadowQuat).multiply(_shadowYaw).multiply(_SHADOW_FLAT);

    // Follow directional sun frustum smoothly around the Priora
    const snap = activePresetId === 'ultra' ? 0 : SHADOW_SNAP_M;
    const sx = snap ? Math.round(pos.x / snap) * snap : pos.x;
    const sy = snap ? Math.round(pos.y / 2) * 2 : pos.y;
    const sz = snap ? Math.round(pos.z / snap) * snap : pos.z;
    const t = sun.target.position;
    if (t.x !== sx || t.y !== sy || t.z !== sz) {
      sun.position.set(sx + 38, sy + 62, sz + 24);
      t.set(sx, sy, sz);
      sun.target.updateMatrixWorld();
      renderer.shadowMap.needsUpdate = true;
    }
  };

  function disposeEngine() {
    if (disposed) return;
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
    haptics.stop();
    audio.dispose();
    prioraAsset?.dispose();
    cityVisual?.dispose();
    if (contactShadow) disposeTree(contactShadow);
    disposeTree(sky);
    sun.dispose();
    scene.environment = null;
    environment.dispose();
    scene.clear();
    renderer.domElement.remove();
    renderer.dispose();
  }

  const noopHandle = (): GameEngineHandle => ({
    setModel: async () => {},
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
      mobile: device.hasTouch,
      lowMemory: activePresetId === 'low' || (device.memoryGb ?? 8) <= 4,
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

    callbacks.onLoadProgress('Загрузка Lada Priora…', 0.42);
    prioraAsset = await loadPrioraModel({
      manifestUrl: import.meta.env.BASE_URL + 'models/priora.manifest.json',
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
      isSoftwareGl,
      onProgress: (frac) => {
        callbacks.onLoadProgress(`Загрузка Lada Priora (${Math.round(frac * 100)}%)...`, 0.42 + frac * 0.48);
      },
    });

    if (disposed) {
      prioraAsset.dispose();
      cityVisual.dispose();
      return noopHandle();
    }

    prioraAsset.setLod(QUALITY_PRESETS[activePresetId].prioraLod);
    prioraAsset.setShadows(
      !isSoftwareGl && QUALITY_PRESETS[activePresetId].shadows,
      activePresetId === 'ultra',
    );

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

    cityVisual.updateDrawDistance(camera, drawDistanceM);
    if (!isSoftwareGl) {
      callbacks.onLoadProgress('Компиляция шейдеров...', 0.96);
      // Прогреваем варианты шейдеров (фары/салон), чтобы не было фриза при переключении
      for (const [cabin, head] of [
        [true, true],
        [false, true],
        [true, false],
        [false, false],
      ]) {
        prioraAsset.setCabinLight(cabin);
        prioraAsset.setHeadlights(head);
        await renderer.compileAsync(scene, camera);
      }
      prioraAsset.setHeadlights(headlightsOn);
      prioraAsset.setCabinLight(activeCamPreset === 'interior');
      renderer.shadowMap.needsUpdate = true;
    }

    sky.position.copy(camera.position);
    renderer.render(scene, camera);
    callbacks.onReady(spawnPose);
  } catch (err) {
    disposeEngine();
    callbacks.onError(err instanceof Error ? err.message : String(err));
    return noopHandle();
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

  const sources: CombineInputsParams = {
    keyboardSteer: 0,
    keyboardThrottle: 0,
    keyboardBrake: 0,
    keyboardClutchCurrent: 0,
    keyboardHandbrake: false,
    keyboardCranking: false,
    touch: getTouchState(),
    gamepad: sampleGamepadList([], gamepadTracker),
    throttleOverride: null,
    clutchOverride: null,
    pendingGearRequest: null,
  };
  const frameInput = combineInputSources(sources);
  let pollPads = true;
  const sampleControls = (stepDt: number) => {
    const kThrottle = keysPressed.has('KeyW') || keysPressed.has('ArrowUp') ? 1 : 0;
    const kBrake = keysPressed.has('KeyS') || keysPressed.has('ArrowDown') ? 1 : 0;
    const kLeft = keysPressed.has('KeyA') || keysPressed.has('ArrowLeft') ? 1 : 0;
    const kRight = keysPressed.has('KeyD') || keysPressed.has('ArrowRight') ? 1 : 0;
    const kHandbrake = keysPressed.has('Space');

    const clutchKeyHeld =
      keysPressed.has('ShiftLeft') || keysPressed.has('ShiftRight') || keysPressed.has('KeyQ');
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
    if (touch.steerActive) {
      const rate = touch.steerResponse;
      touch.steerValue += (touch.steerTarget - touch.steerValue) * (1 - Math.exp(-rate * stepDt));
    } else stepTouchSteerSelfCenter(touch, chassis?.telemetry.speedKmh ?? 0, stepDt);

    if (pollPads) {
      pollPads = false;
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

      sources.gamepad = gamepad;
    }
    const keyHeldCrank = keysPressed.has('KeyK') || keysPressed.has('KeyI');
    if (autoCrankTimerSec > 0) {
      autoCrankTimerSec = Math.max(0, autoCrankTimerSec - stepDt);
      if (drivetrain?.ignition === 'running') autoCrankTimerSec = 0;
    }
    const keyCranking = (keyHeldCrank && drivetrain?.ignition !== 'running') || autoCrankTimerSec > 0;

    const gearReq = pendingGearRequest;
    pendingGearRequest = null;

    sources.keyboardSteer = kLeft - kRight;
    sources.keyboardThrottle = kThrottle;
    sources.keyboardBrake = kBrake;
    sources.keyboardClutchCurrent = clutchCurrent;
    sources.keyboardHandbrake = kHandbrake;
    sources.keyboardCranking = keyCranking;
    sources.touch = touch;
    sources.throttleOverride = throttleOverride;
    sources.clutchOverride = clutchOverride;
    sources.pendingGearRequest = gearReq;
    const combined = combineInputSources(sources, frameInput);
    combined.steer = THREE.MathUtils.clamp(combined.steer * steerSensitivity, -1, 1);
    return combined;
  };

  let slowWindows = 0,
    fastWindows = 0;
  let wasHidden = false;
  const stepWorld = {sampler: surfaceIndex?.sample, world};
  const tick = () => {
    if (disposed) return;
    const now = performance.now();
    const rawDt = Math.max(0, (now - lastNow) / 1000);
    lastNow = now;
    if (document.hidden || paused) {
      if (!wasHidden)
        audio.update(0, {
          paused: true,
          drivetrain: drivetrain?.telemetry ?? null,
          physics: chassis?.telemetry ?? null,
        });
      wasHidden = true;
      frameId = requestAnimationFrame(tick);
      return;
    }
    const dt = wasHidden ? 0 : Math.min(rawDt, MAX_FRAME_DT);
    if (wasHidden) {
      accumulator = 0;
      havePreviousPose = false;
    }
    wasHidden = false;

    if (!paused && chassis && drivetrain && surfaceIndex) {
      pollPads = true;
      accumulator += dt;
      let steps = 0;
      while (accumulator >= FIXED_DT && steps < 8) {
        const ctrl = sampleControls(FIXED_DT);

        const pos = chassis.rootPosition,
          q = chassis.orientation;
        previousFL = chassis.wheels[0].steerAngleRad;
        previousFR = chassis.wheels[1].steerAngleRad;
        previousPos.set(pos.x, pos.y, pos.z);
        previousQuat.set(q.x, q.y, q.z, q.w);
        havePreviousPose = true;
        stepCoupledPowertrain(chassis, drivetrain, ctrl, ctrl, FIXED_DT, stepWorld);

        // Haptic triggers tied strictly to live drivetrain state transitions
        if (drivetrain.gear !== prevGearForHaptics) {
          haptics.cue('shiftOk');
          prevGearForHaptics = drivetrain.gear;
        }
        if (drivetrain.telemetry.gearError && drivetrain.telemetry.gearError !== prevGearErrorForHaptics) {
          haptics.cue('shiftGrind');
        }
        prevGearErrorForHaptics = drivetrain.telemetry.gearError;

        if (drivetrain.ignition !== prevIgnitionForHaptics) {
          if (drivetrain.ignition === 'stalled') {
            haptics.cue('stall');
          } else if (prevIgnitionForHaptics === 'crank' && drivetrain.ignition === 'running') {
            haptics.cue('crankCatch');
          }
          prevIgnitionForHaptics = drivetrain.ignition;
        }

        haptics.contact(
          chassis.telemetry,
          drivetrain.ignition === 'running' && Math.abs(drivetrain.telemetry.axleTorqueNm) > 15,
        );
        accumulator -= FIXED_DT;
        steps++;
      }

      // Physical chassis shudder only during heavy high-gear lugging while rolling (never at idle/clutch press)
      const isLugShudder = drivetrain.telemetry.vibrationEvent === 'lug' && chassis.telemetry.speedKmh > 3;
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
        if (havePreviousPose) {
          const root = prioraAsset.root;
          const alpha = THREE.MathUtils.clamp(accumulator / FIXED_DT, 0, 1);
          const rig = prioraAsset.wheels;
          rig.steerFL.rotation.y = THREE.MathUtils.lerp(previousFL, rig.steerFL.rotation.y, alpha);
          rig.steerFR.rotation.y = THREE.MathUtils.lerp(previousFR, rig.steerFR.rotation.y, alpha);
          nextQuat.copy(root.quaternion);
          root.quaternion.slerpQuaternions(previousQuat, nextQuat, alpha);
          const safeY = root.position.y;
          root.position.lerp(previousPos, 1 - alpha);
          root.position.y = Math.max(safeY - 0.003, root.position.y);
        }
        seatRenderedWheels(prioraAsset, chassis, surfaceIndex);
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

      if (prioraAsset) {
        const rig = prioraAsset.wheels;
        const left = Math.tan(rig.steerFL.rotation.y),
          right = Math.tan(rig.steerFR.rotation.y);
        // Inverse Ackermann: derive the rack angle from both rendered knuckles.
        const center = Math.abs(left + right) < 1e-6 ? 0 : Math.atan((2 * left * right) / (left + right));
        const steerNorm = THREE.MathUtils.clamp(center / STEER_VISUAL_FULL_LOCK_RAD, -1, 1);
        callbacks.onMotion?.(_smoothAccelLong.v, _smoothAccelLat.v, steerNorm);
        prioraAsset.updateInteriorControls(
          steerNorm,
          drivetrain?.gear ?? 'N',
          dt,
          drivetrain?.telemetry.vibrationIntensity ?? 0,
        );
        if (activeCamPreset === 'interior')
          prioraAsset.updateGauges(drivetrain.telemetry.rpm, chassis.telemetry.speedKmh);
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
    cityVisual?.updateDrawDistance(camera, drawDistanceM);
    renderer.render(scene, camera);

    frameCounter++;
    fpsTimer += rawDt;
    telemetryEmitTimer += rawDt;
    streetCheckTimer += rawDt;

    if (streetCheckTimer >= 0.45 && chassis && surfaceIndex) {
      streetCheckTimer = 0;
      currentStreetName = surfaceIndex.streetNameAt(chassis.rootPosition.x, chassis.rootPosition.z);
    }

    if (fpsTimer >= 0.5) {
      currentFps = Math.round(frameCounter / fpsTimer);
      frameCounter = 0;
      fpsTimer = 0;
      if (device.hasTouch && !isSoftwareGl) {
        // Sustained changes only. Avoid resizing the framebuffer on individual long frames.
        slowWindows = currentFps < 52 ? slowWindows + 1 : 0;
        fastWindows = currentFps >= 59 ? fastWindows + 1 : 0;
        const max = QUALITY_PRESETS[activePresetId].renderScale;
        const next =
          slowWindows >= 4
            ? Math.max(max * 0.72, dynamicRenderScale - 0.09)
            : fastWindows >= 14
              ? Math.min(max, dynamicRenderScale + 0.045)
              : dynamicRenderScale;
        if (next !== dynamicRenderScale) {
          slowWindows = fastWindows = 0;
          dynamicRenderScale = next;
          applyRendererSize();
        }
      }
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
        canReach60Fps: currentFps >= 58,
        lowFpsNotice: currentFps < 45,
        gamepadConnected: lastGamepadConnected,
        gamepadName: lastGamepadName,
        physics: chassis ? {...chassis.telemetry} : null,
        drivetrain: drivetrain ? {...drivetrain.telemetry} : null,
      });
    }

    frameId = requestAnimationFrame(tick);
  };

  const applyPreset = (id: QualityPresetId) => {
    activePresetId = id;
    drawDistanceM = QUALITY_PRESETS[id].drawDistance;
    const preset = QUALITY_PRESETS[id];
    dynamicRenderScale = preset.renderScale;
    renderer.shadowMap.enabled = !isSoftwareGl && preset.shadows;
    sun.castShadow = !isSoftwareGl && preset.shadows;
    cityVisual?.setShadows(preset.shadows, id === 'high' || id === 'ultra');
    if (prioraAsset) {
      prioraAsset.setLod(preset.prioraLod);
      prioraAsset.setShadows(!isSoftwareGl && preset.shadows, id === 'ultra');
    }
    configureShadows();
    updateShadowAndContact();
    applyRendererSize();
  };

  frameId = requestAnimationFrame(tick);

  return {
    async setModel(file, reverse = false) {
      const imported = file
        ? await (await import('../render/localCar')).loadLocalExterior(file, reverse)
        : null;
      if (disposed || !prioraAsset) {
        if (imported) disposeTree(imported.root);
        return;
      }
      prioraAsset.setExterior(imported);
      renderer.shadowMap.needsUpdate = true;
    },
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
      const next = THREE.MathUtils.clamp(Number.isFinite(meters) ? meters : 320, 160, 1400);
      if (drawDistanceM === next && linearFog.far === next) return;
      drawDistanceM = next;
      applyRendererSize();
      cityVisual?.updateDrawDistance(camera, drawDistanceM);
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
      if (paused)
        audio.update(0, {
          paused: true,
          drivetrain: drivetrain?.telemetry ?? null,
          physics: chassis?.telemetry ?? null,
        });
      lastNow = performance.now();
      if (next) {
        if (document.hidden) haptics.stop();
        endLook();
        yawVelocity = pitchVelocity = 0;
        clearInputs();
        if (lookLocked) unlockMouseLook();
      }
    },
    setHapticsEnabled: (enabled) => {
      haptics.setEnabled(enabled);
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
      t.throttle = 0;
      t.brake = 0;
      t.clutchSticky = clutchCurrent = 0;
      t.handbrakeLatch = smoothClutchActive = false;
      vibPhase = 0;
      vibOffsetY = 0;
      vibRoll = 0;
      prioraAsset.bodyGroup.position.y = 0;
      prioraAsset.bodyGroup.rotation.z = 0;
      prioraAsset.applyChassisPose(chassis);
      _prevCarPos.copy(prioraAsset.root.position);
      updateShadowAndContact();
      havePreviousPose = false;
      accumulator = 0;
      rigReady = false; // the car teleported: snap the camera with it
      _surge.x = _surge.v = 0;
      resetFreeLook();
      if (activeCamPreset === 'chase') updateChaseCamera(0);
      else setCameraPresetInternal(activeCamPreset);
    },
    dispose: disposeEngine,
  };
}
