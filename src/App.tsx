import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Activity,
  Camera,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Gamepad2,
  Gauge,
  KeyRound,
  Pause,
  Play,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {PRIORA_PHYSICS, type GearId} from './config/prioraPhysics';
import {
  detectDeviceProfile,
  QUALITY_PRESETS,
  type QualityPresetId,
} from './config/qualityPresets';
import {
  mountGameEngine,
  type CameraPresetId,
  type EngineTelemetry,
  type GameEngineHandle,
} from './engine/gameLoop';
import {TouchControlsOverlay} from './components/TouchControlsOverlay';
import {createTouchInputState, type TouchSteerMode} from './input/inputManager';

type GameState = 'title' | 'playing' | 'paused';
type ControlMode = 'touch' | 'keyboard';
type ChaseDistance = 'near' | 'medium' | 'far';

// Необязательные методы движка. Пока gameLoop.ts их не реализует,
// соответствующие пункты меню отмечены как недоступные.
type CameraExtensions = {
  setChaseDistance?: (distance: ChaseDistance) => void;
  setMouseLook?: (enabled: boolean) => void;
};

const STORAGE_PRESET_KEY = 'priora_graphics_preset_v1';
const STORAGE_STEER_MODE_KEY = 'priora_touch_steer_mode_v1';
const STORAGE_HAPTICS_KEY = 'priora_haptics_v1';
const STORAGE_CONTROL_MODE_KEY = 'priora_control_mode_v1';
const STORAGE_PANEL_HIDDEN_KEY = 'priora_touch_panel_hidden_v1';
const STORAGE_CHASE_DISTANCE_KEY = 'priora_chase_distance_v1';

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors
  }
}

const CHASE_DISTANCES: Array<{id: ChaseDistance; label: string}> = [
  {id: 'near', label: 'Близкая'},
  {id: 'medium', label: 'Средняя'},
  {id: 'far', label: 'Дальняя'},
];

const KEY_BINDINGS: Array<[string, string]> = [
  ['W', 'Газ'],
  ['S', 'Тормоз'],
  ['A / D', 'Поворот руля'],
  ['Space', 'Ручной тормоз'],
  ['Shift или Q', 'Сцепление'],
  ['1–5, R, N', 'Выбор передачи'],
  ['E / Z', 'Переключение передач по порядку'],
  ['K', 'Ключ и стартер'],
  ['V или C', 'Смена камеры'],
  ['Esc или P', 'Пауза'],
];

function readSavedPreset(fallback: QualityPresetId): QualityPresetId {
  try {
    const raw = window.localStorage.getItem(STORAGE_PRESET_KEY);
    if (raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'ultra') {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return fallback;
}

function readSavedSteerMode(): TouchSteerMode {
  try {
    const raw = window.localStorage.getItem(STORAGE_STEER_MODE_KEY);
    if (raw === 'wheel' || raw === 'buttons') return raw;
  } catch {
    // Ignore storage errors
  }
  return 'wheel';
}

function readSavedHaptics(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_HAPTICS_KEY);
    if (raw === '0') return false;
  } catch {
    // Ignore storage errors
  }
  return true;
}

const CAMERA_OPTIONS: Array<{id: CameraPresetId; label: string}> = [
  {id: 'chase', label: 'Следование'},
  {id: 'interior', label: 'Салон'},
  {id: 'orbit34', label: '3/4 Вид'},
  {id: 'front', label: 'Спереди'},
  {id: 'side', label: 'Сбоку'},
  {id: 'rear', label: 'Сзади'},
];

const PRESET_ORDER: QualityPresetId[] = ['low', 'medium', 'high', 'ultra'];
const WHEEL_LABELS = ['ПЛ', 'ПП', 'ЗЛ', 'ЗП'] as const;
const GEAR_BUTTONS: readonly GearId[] = ['R', 'N', '1', '2', '3', '4', '5'];

const VIBRATION_EVENT_LABELS: Record<string, string> = {
  none: '—',
  crank: 'стартёр',
  idle: 'холостой ход',
  slip: 'пробуксовка сцепления',
  grind: 'хруст КПП',
  lug: 'внатяг',
  stall: 'заглох',
  fuelcut: 'отсечка',
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngineHandle | null>(null);
  const touchStateRef = useRef(createTouchInputState());

  const device = useMemo(() => detectDeviceProfile(), []);
  const autostart = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  }, []);
  const forceTouchQuery = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('touch') === '1';
  }, []);

  const initialPreset = useMemo(
    () => readSavedPreset(device.recommendedPreset),
    [device.recommendedPreset],
  );

  const [gameState, setGameState] = useState<GameState>(autostart ? 'playing' : 'title');
  const [loading, setLoading] = useState<{stage: string; pct: number} | null>({
    stage: 'Инициализация 3D-сцены...',
    pct: 0.05,
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedPreset, setSelectedPreset] = useState<QualityPresetId>(initialPreset);
  const [controlMode, setControlMode] = useState<ControlMode>(() => {
    if (forceTouchQuery) return 'touch';
    const saved = readStorage(STORAGE_CONTROL_MODE_KEY);
    if (saved === 'touch' || saved === 'keyboard') return saved;
    return device.hasTouch ? 'touch' : 'keyboard';
  });
  const [touchControlsVisible, setTouchControlsVisible] = useState<boolean>(
    () =>
      forceTouchQuery ||
      (controlMode === 'touch' && readStorage(STORAGE_PANEL_HIDDEN_KEY) !== '1'),
  );
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const resumeAfterSettingsRef = useRef(false);
  const [engineReady, setEngineReady] = useState<boolean>(false);
  const [chaseDistance, setChaseDistance] = useState<ChaseDistance>(() => {
    const saved = readStorage(STORAGE_CHASE_DISTANCE_KEY);
    return saved === 'near' || saved === 'far' ? saved : 'medium';
  });
  const [touchSteerMode, setTouchSteerMode] = useState<TouchSteerMode>(() => readSavedSteerMode());
  const [hapticsEnabled, setHapticsEnabled] = useState<boolean>(() => readSavedHaptics());
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>(
    autostart ? 'chase' : 'orbit34',
  );
  const [dockOpen, setDockOpen] = useState<boolean>(false);
  const [debugOpen, setDebugOpen] = useState<boolean>(false);
  const [throttleSlider, setThrottleSlider] = useState<number>(0);
  const [clutchSlider, setClutchSlider] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<EngineTelemetry>({
    fps: 60,
    fixedHz: 120,
    drawCalls: 0,
    triangles: 0,
    prioraTris: 0,
    streetName: 'Luxembourg',
    activePreset: initialPreset,
    dynamicScale: QUALITY_PRESETS[initialPreset].renderScale,
    canReach60Fps: true,
    lowFpsNotice: false,
    gamepadConnected: false,
    gamepadName: '',
    physics: null,
    drivetrain: null,
  });

  useEffect(() => {
    document.body.dataset.state = gameState;
    engineRef.current?.setPaused(gameState === 'paused');
  }, [gameState]);

  useEffect(() => {
    engineRef.current?.setHapticsEnabled(hapticsEnabled);
  }, [hapticsEnabled]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let cancelled = false;
    let mountedEngine: GameEngineHandle | null = null;
    const startCam: CameraPresetId = autostart ? 'chase' : 'orbit34';

    mountGameEngine(
      container,
      device,
      initialPreset,
      startCam,
      {
        onLoadProgress: (stage, pct) => {
          if (!cancelled) setLoading({stage, pct});
        },
        onReady: (spawn) => {
          if (!cancelled) {
            setLoading(null);
            setTelemetry((prev) => ({...prev, streetName: spawn.streetName}));
          }
        },
        onTelemetry: (stats) => {
          if (!cancelled) setTelemetry(stats);
        },
        onCameraChange: (cam) => {
          if (!cancelled) setCameraPreset(cam);
        },
        onPauseRequest: () => {
          if (!cancelled) {
            setGameState((prev) =>
              prev === 'playing' ? 'paused' : prev === 'paused' ? 'playing' : prev,
            );
          }
        },
        onError: (msg) => {
          if (!cancelled) {
            setLoading(null);
            setErrorMsg(msg);
          }
        },
      },
      touchStateRef,
    ).then((engine) => {
      if (cancelled) {
        engine.dispose();
        return;
      }
      mountedEngine = engine;
      engineRef.current = engine;
      engine.setPaused(gameState === 'paused');
      engine.setHapticsEnabled(hapticsEnabled);
      setEngineReady(true);
    });

    return () => {
      cancelled = true;
      setEngineReady(false);
      mountedEngine?.dispose();
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [device, autostart, initialPreset]);

  const handleStart = useCallback(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setCameraPreset('chase');
    engineRef.current?.setCameraPreset('chase');
    setGameState('playing');
  }, []);

  const handleTogglePause = useCallback(() => {
    setGameState((prev) => (prev === 'playing' ? 'paused' : prev === 'paused' ? 'playing' : prev));
  }, []);

  const openSettings = useCallback(() => {
    resumeAfterSettingsRef.current = gameState === 'playing';
    if (gameState === 'playing') setGameState('paused');
    setSettingsOpen(true);
  }, [gameState]);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    if (resumeAfterSettingsRef.current) setGameState('playing');
    resumeAfterSettingsRef.current = false;
  }, []);

  // Если игру сняли с паузы другим способом (например, геймпадом), окно закрывается.
  useEffect(() => {
    if (gameState === 'playing') setSettingsOpen(false);
  }, [gameState]);

  // При скрытии панели отпускаем педали и руль, чтобы ввод не «залипал».
  useEffect(() => {
    if (!touchControlsVisible) {
      Object.assign(touchStateRef.current, createTouchInputState());
    }
  }, [touchControlsVisible]);

  useEffect(() => {
    const engine = engineRef.current as (GameEngineHandle & CameraExtensions) | null;
    if (!engineReady || !engine) return;
    engine.setChaseDistance?.(chaseDistance);
    engine.setMouseLook?.(controlMode === 'keyboard');
  }, [engineReady, chaseDistance, controlMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (settingsOpen) {
        if (e.code === 'Escape' || e.code === 'KeyP') {
          e.preventDefault();
          closeSettings();
        }
        return;
      }
      if (gameState === 'title' && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        handleStart();
        return;
      }
      if ((e.key === 'Escape' || e.code === 'KeyP') && gameState !== 'title') {
        e.preventDefault();
        handleTogglePause();
        return;
      }
      // e.code не зависит от раскладки (русская / английская).
      if (e.code === 'KeyV' && gameState === 'playing' && !e.repeat) {
        const index = CAMERA_OPTIONS.findIndex((c) => c.id === cameraPreset);
        const next = CAMERA_OPTIONS[(index + 1) % CAMERA_OPTIONS.length].id;
        setCameraPreset(next);
        engineRef.current?.setCameraPreset(next);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gameState, settingsOpen, cameraPreset, handleStart, handleTogglePause, closeSettings]);

  const handleSelectPreset = (mode: QualityPresetId) => {
    setSelectedPreset(mode);
    try {
      window.localStorage.setItem(STORAGE_PRESET_KEY, mode);
    } catch {
      // Ignore storage errors
    }
    engineRef.current?.setPreset(mode);
  };

  const handleSelectSteerMode = (mode: TouchSteerMode) => {
    setTouchSteerMode(mode);
    try {
      window.localStorage.setItem(STORAGE_STEER_MODE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  };

  const handleToggleHaptics = () => {
    setHapticsEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_HAPTICS_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleSelectCamera = (cam: CameraPresetId) => {
    setCameraPreset(cam);
    engineRef.current?.setCameraPreset(cam);
  };

  const handleSelectControlMode = (mode: ControlMode) => {
    setControlMode(mode);
    setTouchControlsVisible(mode === 'touch');
    writeStorage(STORAGE_CONTROL_MODE_KEY, mode);
    writeStorage(STORAGE_PANEL_HIDDEN_KEY, '0');
  };

  const handleToggleTouchPanel = () => {
    const next = !touchControlsVisible;
    setTouchControlsVisible(next);
    writeStorage(STORAGE_PANEL_HIDDEN_KEY, next ? '0' : '1');
  };

  const handleSelectChaseDistance = (distance: ChaseDistance) => {
    setChaseDistance(distance);
    writeStorage(STORAGE_CHASE_DISTANCE_KEY, distance);
    handleSelectCamera('chase');
  };

  const handleThrottleSlider = (val: number) => {
    setThrottleSlider(val);
    engineRef.current?.setThrottleOverride(val > 0.01 ? val : null);
  };

  const handleClutchSlider = (val: number | null) => {
    setClutchSlider(val);
    engineRef.current?.setClutchOverride(val);
  };

  const isPhone = device.formFactor === 'phone';
  const engineExt = engineReady
    ? (engineRef.current as (GameEngineHandle & CameraExtensions) | null)
    : null;
  const canSetDistance = typeof engineExt?.setChaseDistance === 'function';
  const canMouseLook = typeof engineExt?.setMouseLook === 'function';
  const phys = telemetry.physics;
  const drive = telemetry.drivetrain;
  const rpmPct = Math.min(100, ((drive?.rpm ?? 0) / 7000) * 100);
  const redline = (drive?.rpm ?? 0) >= PRIORA_PHYSICS.engine.redlineRpm;
  const highRpm = (drive?.rpm ?? 0) >= 5200 && !redline;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0d1219]">
      {/* Isolated WebGL canvas container */}
      <div
        ref={mountRef}
        data-testid="game-canvas-container"
        className="absolute inset-0 w-full h-full"
      />

      {/* Loading progress overlay */}
      {loading && (
        <div
          className="fixed inset-0 z-30 flex flex-col items-center justify-center bg-[#0d1219]/90 px-6"
          style={{pointerEvents: 'auto'}}
        >
          <div className="w-full max-w-md rounded-xl border border-white/15 bg-[#151c26] p-6 shadow-2xl">
            <div className="text-xs uppercase tracking-[0.18em] text-amber-400">
              Этап 4 · Кроссплатформенное управление
            </div>
            <div className="mt-1 text-lg font-semibold text-white">
              Lada Priora · Люксембург
            </div>
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full bg-amber-400 transition-all duration-150"
                style={{width: `${Math.round(loading.pct * 100)}%`}}
              />
            </div>
            <div className="mt-2 flex items-center justify-between text-xs text-slate-300 tabular-nums">
              <span>{loading.stage}</span>
              <span>{Math.round(loading.pct * 100)}%</span>
            </div>
          </div>
        </div>
      )}

      {/* Error state */}
      {errorMsg && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/85 p-6">
          <div className="max-w-md rounded-xl border border-red-500/40 bg-[#1a1216] p-5 text-sm text-red-100">
            <div className="font-semibold text-red-400">Ошибка загрузки ресурсов</div>
            <p className="mt-2 break-words text-slate-200">{errorMsg}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
            >
              Повторить загрузку
            </button>
          </div>
        </div>
      )}

      {/* Title Screen */}
      {gameState === 'title' && !loading && !errorMsg && (
        <div
          className="fixed inset-0 z-20 flex flex-col justify-between p-5 sm:p-8"
          style={{
            paddingTop: 'max(20px, env(safe-area-inset-top))',
            paddingBottom: 'max(20px, env(safe-area-inset-bottom))',
            paddingLeft: 'max(20px, env(safe-area-inset-left))',
            paddingRight: 'max(20px, env(safe-area-inset-right))',
            pointerEvents: 'none',
          }}
        >
          <div className="max-w-lg" style={{pointerEvents: 'auto'}}>
            <svg
              viewBox="0 0 420 96"
              className="w-72 sm:w-96 drop-shadow-[0_4px_16px_rgba(0,0,0,0.85)]"
              aria-label="Lada Priora 3D"
            >
              <rect x="2" y="10" width="6" height="72" rx="2" fill="#f59e0b" />
              <text
                x="20"
                y="46"
                fill="#ffffff"
                fontSize="36"
                fontWeight="800"
                letterSpacing="1.5"
              >
                LADA PRIORA
              </text>
              <text
                x="22"
                y="74"
                fill="#cbd5e1"
                fontSize="16"
                fontWeight="600"
                letterSpacing="3"
              >
                LUXEMBOURG · 5MT 1.6 16V
              </text>
            </svg>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                data-start="true"
                onClick={handleStart}
                className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-6 py-3 text-sm sm:text-base font-bold text-slate-950 shadow-lg hover:bg-amber-400 active:bg-amber-600 cursor-pointer"
              >
                <Play className="h-4 w-4 fill-current" />
                Выехать на дорогу (Этап 4)
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  openSettings();
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-[#0f1621]/85 px-4 py-3 text-sm font-semibold text-white hover:bg-[#1a2434] cursor-pointer"
              >
                <Settings className="h-4 w-4" />
                Управление
              </button>
            </div>
          </div>

          <div className="text-xs sm:text-sm text-slate-100 drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]">
            {controlMode === 'touch'
              ? 'Мультитач-педали, руль и кулиса КПП 5+R · Поддержка геймпада'
              : 'K Ключ/Старт · Shift/Q Сцепление · 1–5/R/N (E/Z) КПП · W/S Газ/Тормоз · A/D Руль · Пробел Ручник · V/C Камера'}
          </div>
        </div>
      )}

      {/* Playing HUD */}
      {gameState === 'playing' && !loading && !errorMsg && (
        <div
          className="fixed inset-0 z-10 flex flex-col justify-between"
          style={{
            paddingTop: 'max(12px, env(safe-area-inset-top))',
            paddingBottom: 'max(12px, env(safe-area-inset-bottom))',
            paddingLeft: 'max(12px, env(safe-area-inset-left))',
            paddingRight: 'max(12px, env(safe-area-inset-right))',
            pointerEvents: 'none',
          }}
        >
          {/* Top perimeter */}
          <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-start justify-between gap-1.5 sm:gap-2">
            {/* Compact top-left street & performance cluster */}
            <div
              className="max-w-[104px] sm:max-w-none rounded-lg border border-white/15 bg-[#0f1621]/85 px-2 py-1.5 sm:px-3 sm:py-2 text-[10px] sm:text-xs text-slate-100"
              style={{pointerEvents: 'auto'}}
            >
              <div className="flex items-center gap-1.5 sm:gap-2 font-semibold text-amber-400">
                <Gauge className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0" />
                <span className="truncate">{telemetry.streetName}</span>
              </div>
              <div className="mt-0.5 sm:mt-1 flex flex-wrap items-center gap-x-2 sm:gap-x-3 gap-y-0.5 text-[10px] sm:text-[11px] text-slate-300 tabular-nums">
                <span>{telemetry.fps} FPS</span>
                <span className="hidden sm:inline">Физика {telemetry.fixedHz} Гц</span>
                <span>{QUALITY_PRESETS[telemetry.activePreset].label}</span>
                {!isPhone && <span className="hidden md:inline">Draw calls: {telemetry.drawCalls}</span>}
              </div>
              {telemetry.gamepadConnected && (
                <div className="mt-1 flex items-center gap-1.5 text-[10px] font-medium text-emerald-300">
                  <Gamepad2 className="h-3 w-3 shrink-0" />
                  <span className="truncate max-w-[140px] sm:max-w-[180px]">{telemetry.gamepadName}</span>
                </div>
              )}
            </div>

            {/* Top-right instrument cluster (Speed, Tachometer, Gear, Ignition) & anchored debug drawer */}
            <div className="flex flex-col items-end gap-1.5 sm:gap-2">
              <div className="flex items-start gap-1.5 sm:gap-2">
                <div
                  className="rounded-lg border border-white/15 bg-[#0f1621]/85 px-2 py-1 sm:px-3 sm:py-1.5 text-white tabular-nums"
                  style={{pointerEvents: 'auto'}}
                >
                  <div className="flex items-center gap-1.5 sm:gap-2.5">
                    <div className="flex items-baseline gap-1 sm:gap-1.5">
                      <span className="text-lg sm:text-3xl font-extrabold leading-none">
                        {Math.round(phys?.speedKmh ?? 0)}
                      </span>
                      <span className="whitespace-nowrap text-[9px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                        км/ч
                      </span>
                    </div>

                    <div className="flex items-center gap-1 rounded-md border border-white/15 bg-white/8 px-1.5 sm:px-2 py-0.5">
                      <span
                        data-testid="gear-indicator"
                        className={`text-sm sm:text-lg font-extrabold leading-none ${
                          drive?.gear === 'R'
                            ? 'text-rose-400'
                            : drive?.gear === 'N'
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                        }`}
                      >
                        {drive?.gear ?? 'N'}
                      </span>
                      {drive?.shiftHint === 'UP' && (
                        <span className="text-xs font-extrabold text-emerald-400" title="Переключитесь выше">
                          ↑
                        </span>
                      )}
                      {drive?.shiftHint === 'DOWN' && (
                        <span className="text-xs font-extrabold text-amber-300" title="Понизьте передачу">
                          ↓
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      data-testid="ignition-btn"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        engineRef.current?.triggerIgnitionAction();
                      }}
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 sm:px-2 py-1 text-[10px] sm:text-[11px] font-bold uppercase cursor-pointer ${
                        drive?.ignition === 'running'
                          ? 'border border-emerald-400/40 bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                          : drive?.ignition === 'crank'
                            ? 'bg-amber-400 text-slate-950'
                            : drive?.ignition === 'stalled'
                              ? 'bg-rose-600 text-white hover:bg-rose-500'
                              : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                      }`}
                    >
                      <KeyRound className="h-3 w-3 shrink-0" />
                      <span className="whitespace-nowrap">
                        {drive?.ignition === 'running'
                          ? 'ВКЛ'
                          : drive?.ignition === 'crank'
                            ? 'Старт'
                            : drive?.ignition === 'stalled'
                              ? 'Заглох'
                              : 'Старт'}
                      </span>
                    </button>

                    {phys?.handbrake && (
                      <span className="rounded bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                        P
                      </span>
                    )}
                  </div>

                  {/* Tachometer bar + RPM */}
                  <div className="mt-1 sm:mt-1.5 flex items-center gap-1.5 sm:gap-2">
                    <div className="h-1.5 w-20 sm:w-36 overflow-hidden rounded-full bg-white/15">
                      <div
                        className={`h-full transition-[width] duration-75 ${
                          redline
                            ? 'bg-rose-500'
                            : highRpm
                              ? 'bg-amber-400'
                              : 'bg-emerald-400'
                        }`}
                        style={{width: `${rpmPct}%`}}
                      />
                    </div>
                    <span
                      data-testid="rpm-readout"
                      className="min-w-[42px] sm:min-w-[54px] text-right text-[9px] sm:text-[11px] font-semibold text-slate-200"
                    >
                      {Math.round(drive?.rpm ?? 0)} об
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 sm:flex">
                <button
                  type="button"
                  aria-label="Отладка физики"
                  aria-expanded={debugOpen}
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setDebugOpen((v) => !v);
                  }}
                  className={`flex h-9 w-9 sm:h-10 sm:w-auto items-center justify-center gap-1.5 rounded-lg border px-2 sm:px-2.5 text-xs font-semibold cursor-pointer ${
                    debugOpen
                      ? 'border-amber-400/60 bg-amber-500 text-slate-950'
                      : 'border-white/15 bg-[#0f1621]/85 text-slate-100 hover:bg-[#1a2434]'
                  }`}
                  style={{pointerEvents: 'auto'}}
                >
                  <Activity className="h-4 w-4" />
                  {!isPhone && <span className="hidden sm:inline">Телеметрия</span>}
                </button>

                {controlMode === 'touch' && (
                  <button
                    type="button"
                    aria-label={touchControlsVisible ? 'Скрыть управление' : 'Показать управление'}
                    aria-pressed={!touchControlsVisible}
                    tabIndex={-1}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      handleToggleTouchPanel();
                    }}
                    className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-lg border border-white/15 bg-[#0f1621]/85 text-white hover:bg-[#1a2434] cursor-pointer"
                    style={{pointerEvents: 'auto'}}
                  >
                    {touchControlsVisible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                )}

                <button
                  type="button"
                  aria-label="Управление"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    openSettings();
                  }}
                  className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-lg border border-white/15 bg-[#0f1621]/85 text-white hover:bg-[#1a2434] cursor-pointer"
                  style={{pointerEvents: 'auto'}}
                >
                  <Settings className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  aria-label="Пауза"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    handleTogglePause();
                  }}
                  className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-lg border border-white/15 bg-[#0f1621]/85 text-white hover:bg-[#1a2434] cursor-pointer"
                  style={{pointerEvents: 'auto'}}
                >
                  <Pause className="h-4 w-4" />
                </button>
                </div>
              </div>

              {drive?.gearError && (
                <div
                  data-testid="gear-error-banner"
                  className="rounded-lg border border-rose-400/50 bg-rose-950/90 px-3 py-1.5 text-xs font-semibold text-rose-100 shadow-lg"
                >
                  {drive.gearError}
                </div>
              )}

              {/* Toggleable Physics & Drivetrain Debug Panel */}
              {debugOpen && phys && (
                <div
                  className="max-h-[75vh] w-72 sm:w-80 overflow-y-auto rounded-xl border border-white/15 bg-[#0f1621]/92 p-3 text-[11px] text-slate-200 tabular-nums shadow-2xl"
                  style={{pointerEvents: 'auto'}}
                >
                  <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
                    <span className="font-bold uppercase tracking-wider text-amber-400">
                      ДВС 1.6 16V и МКПП (120 Гц)
                    </span>
                    <span className="text-[10px] text-slate-300">
                      {drive?.ignition ?? 'off'}
                      {drive?.fuelCut ? ' · ОТСЕЧКА' : ''}
                      {drive?.lugging ? ' · ВНАТЯГ' : ''}
                    </span>
                  </div>

                  {drive && (
                    <div className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 text-[10px] text-slate-300">
                      <div>ДВС: {Math.round(drive.rpm)} об</div>
                      <div>Момент: {drive.engineTorqueNm.toFixed(0)} Н·м</div>
                      <div>На оси: {drive.axleTorqueNm.toFixed(0)} Н·м</div>
                      <div>Сцепл: {Math.round(drive.clutchEngagement * 100)}%</div>
                      <div>Букс: {Math.round(drive.clutchSlipRpm)} об</div>
                      <div>Вал КПП: {Math.round(drive.gearboxInputRpm)}</div>
                      <div className="col-span-3 text-slate-300">
                        Вибрация: {Math.round(drive.vibrationIntensity * 100)}% (
                        {VIBRATION_EVENT_LABELS[drive.vibrationEvent] ?? drive.vibrationEvent})
                      </div>
                    </div>
                  )}

                  {/* Interactive H-shifter + clutch/gas test controls */}
                  <div className="mt-2 border-t border-white/10 pt-2">
                    <div className="text-[10px] font-semibold text-slate-300">
                      МКПП (сначала выжмите сцепление Shift/Q или слайдером)
                    </div>
                    <div className="mt-1 grid grid-cols-7 gap-1">
                      {GEAR_BUTTONS.map((g) => (
                        <button
                          key={g}
                          type="button"
                          tabIndex={-1}
                          onClick={(e) => {
                            e.currentTarget.blur();
                            engineRef.current?.requestGear(g);
                          }}
                          className={`rounded py-1 text-[11px] font-bold cursor-pointer ${
                            drive?.gear === g
                              ? 'bg-amber-500 text-slate-950'
                              : 'bg-white/10 text-slate-200 hover:bg-white/20'
                          }`}
                        >
                          {g}
                        </button>
                      ))}
                    </div>

                    <div className="mt-2 flex items-center justify-between text-[10px] text-slate-300">
                      <span>
                        Сцепление ({Math.round((clutchSlider ?? drive?.clutchPedal ?? 0) * 100)}%)
                      </span>
                      {clutchSlider !== null && (
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={(e) => {
                            e.currentTarget.blur();
                            handleClutchSlider(null);
                          }}
                          className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] hover:bg-white/20 cursor-pointer"
                        >
                          Сброс в авто
                        </button>
                      )}
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      aria-label="Педаль сцепления"
                      value={clutchSlider ?? drive?.clutchPedal ?? 0}
                      onChange={(e) => handleClutchSlider(parseFloat(e.target.value))}
                      className="mt-0.5 w-full accent-emerald-400 cursor-pointer"
                    />

                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-300">
                      <span>Газ ({Math.round(throttleSlider * 100)}%)</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      aria-label="Педаль газа"
                      value={throttleSlider}
                      onChange={(e) => handleThrottleSlider(parseFloat(e.target.value))}
                      className="mt-0.5 w-full accent-amber-400 cursor-pointer"
                    />
                  </div>

                  <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-2">
                    <span className="font-bold uppercase tracking-wider text-amber-400">
                      Шасси (60/40)
                    </span>
                    <span>
                      {phys.frontLoadPct.toFixed(1)}% / {phys.rearLoadPct.toFixed(1)}%
                    </span>
                  </div>

                  <div className="mt-1.5 grid grid-cols-3 gap-x-2 gap-y-1 text-[10px] text-slate-300">
                    <div>Прод. G: {phys.accelLongG.toFixed(2)}</div>
                    <div>Попер. G: {phys.accelLatG.toFixed(2)}</div>
                    <div>Руль: {phys.steerAngleDeg.toFixed(1)}°</div>
                    <div>Тангаж: {phys.pitchDeg.toFixed(2)}°</div>
                    <div>Крен: {phys.rollDeg.toFixed(2)}°</div>
                    <div>Контакт: {phys.groundedCount}/4</div>
                  </div>

                  <div className="mt-2 grid grid-cols-5 gap-1 border-t border-white/10 pt-1.5 text-[10px] font-semibold text-slate-400">
                    <span>Кол</span>
                    <span className="text-right">Нагр N</span>
                    <span className="text-right">Ход мм</span>
                    <span className="text-right">Об/мин</span>
                    <span className="text-right">Срыв</span>
                  </div>
                  {WHEEL_LABELS.map((lbl, idx) => (
                    <div
                      key={lbl}
                      className="grid grid-cols-5 gap-1 py-0.5 text-[10px] text-slate-100"
                    >
                      <span className="font-semibold text-amber-300">
                        {lbl}
                        {phys.wheelLocked[idx] ? ' [L]' : ''}
                      </span>
                      <span className="text-right">{Math.round(phys.wheelLoadsN[idx])}</span>
                      <span className="text-right">{phys.suspensionTravelMm[idx].toFixed(0)}</span>
                      <span className="text-right">{Math.round(phys.wheelRpm[idx])}</span>
                      <span className="text-right">{phys.slipRatio[idx].toFixed(2)}</span>
                    </div>
                  ))}

                  <div className="mt-2 flex gap-1.5 border-t border-white/10 pt-2">
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        handleThrottleSlider(0);
                        handleClutchSlider(null);
                        engineRef.current?.resetCar(0);
                      }}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-white/10 py-1 text-[10px] font-medium hover:bg-white/20 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Сброс на дорогу
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        handleThrottleSlider(0);
                        handleClutchSlider(null);
                        engineRef.current?.resetCar(0.3);
                      }}
                      className="flex-1 rounded bg-amber-500/20 py-1 text-[10px] font-medium text-amber-300 hover:bg-amber-500/30 cursor-pointer"
                    >
                      Дроп +0.3 м
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {touchControlsVisible && (
            <div className="flex flex-col items-center gap-1">
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  setDockOpen((v) => !v);
                }}
                aria-expanded={dockOpen}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#0f1621]/85 px-2.5 py-1 text-[10px] font-medium text-slate-200 hover:text-white cursor-pointer"
                style={{pointerEvents: 'auto'}}
              >
                {dockOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                <span>Камера / Графика</span>
              </button>
              {dockOpen && (
                <div
                  className="flex max-w-[94vw] flex-wrap items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#0f1621]/92 px-3 py-2 shadow-xl"
                  style={{pointerEvents: 'auto'}}
                >
                  <div className="flex flex-wrap items-center gap-1">
                    <Camera className="mr-1 h-3.5 w-3.5 text-amber-400" />
                    {CAMERA_OPTIONS.map((cam) => (
                      <button
                        key={cam.id}
                        type="button"
                        tabIndex={-1}
                        onClick={(e) => {
                          e.currentTarget.blur();
                          handleSelectCamera(cam.id);
                        }}
                        className={`rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${
                          cameraPreset === cam.id
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-white/8 text-slate-200 hover:bg-white/15'
                        }`}
                      >
                        {cam.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Качество графики">
                    <SlidersHorizontal className="mr-1 h-3.5 w-3.5 text-amber-400" />
                    {PRESET_ORDER.map((id) => (
                      <button
                        key={id}
                        type="button"
                        tabIndex={-1}
                        data-preset-btn={id}
                        onClick={(e) => {
                          e.currentTarget.blur();
                          handleSelectPreset(id);
                        }}
                        className={`rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${
                          selectedPreset === id
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-white/8 text-slate-200 hover:bg-white/15'
                        }`}
                      >
                        {QUALITY_PRESETS[id].label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        handleSelectSteerMode(touchSteerMode === 'wheel' ? 'buttons' : 'wheel');
                      }}
                      className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/20 cursor-pointer"
                    >
                      Руль: {touchSteerMode === 'wheel' ? 'Колесо' : 'Кнопки'}
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        handleToggleHaptics();
                      }}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                        hapticsEnabled
                          ? 'bg-emerald-500/25 text-emerald-200'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      Вибро: {hapticsEnabled ? 'Вкл' : 'Выкл'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          </div>

          {/* Bottom perimeter: collapsible camera/preset dock on non-touch desktop */}
          {!touchControlsVisible && (
            <div className="flex flex-col items-center">
              <div className="mb-1 flex items-center gap-2">
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setDockOpen((v) => !v);
                  }}
                  aria-expanded={dockOpen}
                  className="inline-flex items-center gap-1.5 rounded-t-lg border border-b-0 border-white/15 bg-[#0f1621]/90 px-3 py-1 text-[11px] font-medium text-slate-200 hover:text-white cursor-pointer"
                  style={{pointerEvents: 'auto'}}
                >
                  {dockOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                  <span>{dockOpen ? 'Скрыть панель' : 'Камера и графика'}</span>
                </button>
              </div>

              {dockOpen && (
                <div
                  className="flex max-w-[94vw] flex-wrap items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#0f1621]/92 px-3 py-2 shadow-xl"
                  style={{pointerEvents: 'auto'}}
                >
                  <div className="flex flex-wrap items-center gap-1">
                    <Camera className="mr-1 h-3.5 w-3.5 text-amber-400" />
                    {CAMERA_OPTIONS.map((cam) => (
                      <button
                        key={cam.id}
                        type="button"
                        tabIndex={-1}
                        onClick={(e) => {
                          e.currentTarget.blur();
                          handleSelectCamera(cam.id);
                        }}
                        className={`rounded-md px-2.5 py-1.5 text-[11px] sm:text-xs font-medium cursor-pointer ${
                          cameraPreset === cam.id
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-white/8 text-slate-200 hover:bg-white/15'
                        }`}
                      >
                        {cam.label}
                      </button>
                    ))}
                  </div>

                  <div className="h-5 w-px bg-white/15 hidden sm:block" />

                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Качество графики">
                    <SlidersHorizontal className="mr-1 h-3.5 w-3.5 text-amber-400" />
                    {PRESET_ORDER.map((id) => (
                      <button
                        key={id}
                        type="button"
                        tabIndex={-1}
                        data-preset-btn={id}
                        onClick={(e) => {
                          e.currentTarget.blur();
                          handleSelectPreset(id);
                        }}
                        className={`rounded-md px-2 py-1.5 text-[11px] sm:text-xs font-medium cursor-pointer ${
                          selectedPreset === id
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-white/8 text-slate-200 hover:bg-white/15'
                        }`}
                      >
                        {QUALITY_PRESETS[id].label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Multi-touch driving controls: shown strictly on touch devices (or if toggled) */}
      {gameState === 'playing' && !loading && !errorMsg && touchControlsVisible && (
        <TouchControlsOverlay
          touchStateRef={touchStateRef}
          isPhone={isPhone}
          steerMode={touchSteerMode}
          currentGear={drive?.gear ?? 'N'}
          shiftHint={drive?.shiftHint ?? null}
          gearError={drive?.gearError ?? null}
          handbrakeActive={Boolean(phys?.handbrake)}
          visualSteerAngleDeg={phys?.steerAngleDeg ?? 0}
          clutchDisplayPct={Math.round((drive?.clutchPedal ?? 0) * 100)}
          onRequestGear={(gear) => engineRef.current?.requestGear(gear)}
        />
      )}

      {/* Pause modal */}
      {gameState === 'paused' && !settingsOpen && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-black/70 p-6"
          style={{pointerEvents: 'auto'}}
        >
          <div className="w-full max-w-sm rounded-xl border border-white/15 bg-[#121923] p-6 shadow-2xl">
            <div className="text-xs uppercase tracking-[0.18em] text-amber-400">Пауза</div>
            <h2 className="mt-1 text-xl font-bold text-white">Lada Priora · Этап 4</h2>
            <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-white/5 p-2.5">
                <div className="text-slate-400">Графика (фикс.)</div>
                <div className="mt-0.5 font-semibold text-white">
                  {QUALITY_PRESETS[telemetry.activePreset].label}
                </div>
              </div>
              <div className="rounded-lg bg-white/5 p-2.5">
                <div className="text-slate-400">Устройство</div>
                <div className="mt-0.5 font-semibold text-white">
                  {device.formFactor === 'tablet'
                    ? 'Планшет'
                    : device.formFactor === 'phone'
                      ? 'Телефон'
                      : 'ПК'}
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-col gap-2 text-xs">
              <div className="flex items-center justify-between rounded-lg bg-white/5 px-3 py-2">
                <span className="text-slate-300">Сенсорная панель</span>
                <button
                  type="button"
                  disabled={controlMode !== 'touch'}
                  onClick={handleToggleTouchPanel}
                  className={`rounded px-2.5 py-1 font-semibold cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                    touchControlsVisible
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-white/10 text-slate-200'
                  }`}
                >
                  {touchControlsVisible ? 'Вкл' : 'Выкл'}
                </button>
              </div>
              {touchControlsVisible && (
                <div className="flex items-center justify-between rounded-lg bg-white/5 px-3 py-2">
                  <span className="text-slate-300">Вид сенсорного руля</span>
                  <button
                    type="button"
                    onClick={() =>
                      handleSelectSteerMode(touchSteerMode === 'wheel' ? 'buttons' : 'wheel')
                    }
                    className="rounded bg-white/10 px-2.5 py-1 font-semibold text-slate-100 hover:bg-white/20 cursor-pointer"
                  >
                    {touchSteerMode === 'wheel' ? 'Руль' : 'Кнопки'}
                  </button>
                </div>
              )}
              <div className="flex items-center justify-between rounded-lg bg-white/5 px-3 py-2">
                <span className="text-slate-300">Виброотдача</span>
                <button
                  type="button"
                  onClick={handleToggleHaptics}
                  className={`rounded px-2.5 py-1 font-semibold cursor-pointer ${
                    hapticsEnabled ? 'bg-amber-500 text-slate-950' : 'bg-white/10 text-slate-200'
                  }`}
                >
                  {hapticsEnabled ? 'Вкл' : 'Выкл'}
                </button>
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleTogglePause}
                className="w-full rounded-lg bg-amber-500 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
              >
                Продолжить
              </button>
              <button
                type="button"
                onClick={openSettings}
                className="w-full rounded-lg border border-white/15 bg-white/5 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                Управление
              </button>
              <button
                type="button"
                onClick={() => {
                  engineRef.current?.resetCar(0);
                  handleTogglePause();
                }}
                className="w-full rounded-lg border border-white/15 bg-white/5 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                Сбросить машину на дорогу
              </button>
              <button
                type="button"
                onClick={() => {
                  setCameraPreset('orbit34');
                  engineRef.current?.setCameraPreset('orbit34');
                  setGameState('title');
                }}
                className="w-full rounded-lg border border-white/15 bg-white/5 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                В главное меню
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Настройки управления */}
      {settingsOpen && !errorMsg && (
        <div
          className="fixed inset-0 z-[35] flex items-end sm:items-center justify-center bg-black/60 sm:p-6"
          style={{pointerEvents: 'auto'}}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Управление"
            className="flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-2xl sm:rounded-2xl border border-white/15 bg-[#0f1621]/95 text-xs text-slate-200 shadow-2xl backdrop-blur"
          >
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <h2 className="text-base font-bold text-white">Управление</h2>
              <button
                type="button"
                aria-label="Закрыть"
                onClick={closeSettings}
                className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/5 hover:bg-white/15 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div
              className="space-y-4 overflow-y-auto p-4"
              style={{paddingBottom: 'max(16px, env(safe-area-inset-bottom))'}}
            >
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1">
                {(
                  [
                    ['touch', 'Сенсорное'],
                    ['keyboard', 'Мышь и клавиатура'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={controlMode === id}
                    onClick={() => handleSelectControlMode(id)}
                    className={`min-h-11 rounded-lg px-2 font-semibold cursor-pointer ${
                      controlMode === id ? 'bg-amber-500 text-slate-950' : 'hover:bg-white/10'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {controlMode === 'touch' ? (
                <section>
                  <ul className="space-y-1.5 text-slate-300">
                    <li>Руль: крутите пальцем или нажимайте кнопки поворота.</li>
                    <li>Педали: сцепление, газ и тормоз на экране.</li>
                    <li>КПП: выжмите сцепление и выберите передачу.</li>
                    <li>Значок глаза вверху скрывает и возвращает панель.</li>
                  </ul>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleToggleTouchPanel}
                      className="min-h-11 rounded-lg bg-white/10 px-2 font-semibold hover:bg-white/20 cursor-pointer"
                    >
                      {touchControlsVisible ? 'Скрыть панель' : 'Показать панель'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleSelectSteerMode(touchSteerMode === 'wheel' ? 'buttons' : 'wheel')
                      }
                      className="min-h-11 rounded-lg bg-white/10 px-2 font-semibold hover:bg-white/20 cursor-pointer"
                    >
                      Руль: {touchSteerMode === 'wheel' ? 'колесо' : 'кнопки'}
                    </button>
                  </div>
                </section>
              ) : (
                <section>
                  <dl className="divide-y divide-white/10">
                    {KEY_BINDINGS.map(([key, action]) => (
                      <div key={key} className="flex items-center justify-between gap-3 py-1.5">
                        <dt>
                          <kbd className="rounded border border-white/20 bg-white/10 px-2 py-0.5 font-semibold text-white">
                            {key}
                          </kbd>
                        </dt>
                        <dd className="text-right text-slate-300">{action}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2 text-slate-400">
                    Чтобы включить передачу, удерживайте сцепление.{' '}
                    {canMouseLook
                      ? 'Мышь: свободный обзор.'
                      : 'Свободный обзор мышью пока не подключён в игровом движке.'}
                  </p>
                </section>
              )}

              <section>
                <h3 className="mb-2 font-semibold text-white">Камера</h3>
                <div className="grid grid-cols-4 gap-1">
                  {CHASE_DISTANCES.map(({id, label}) => {
                    const active =
                      cameraPreset === 'chase' && (canSetDistance ? chaseDistance === id : id === 'medium');
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        disabled={id !== 'medium' && !canSetDistance}
                        onClick={() => handleSelectChaseDistance(id)}
                        className={`min-h-11 rounded-lg font-medium cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                          active ? 'bg-amber-500 text-slate-950' : 'bg-white/10 hover:bg-white/20'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={cameraPreset === 'interior'}
                    onClick={() => handleSelectCamera('interior')}
                    className={`min-h-11 rounded-lg font-medium cursor-pointer ${
                      cameraPreset === 'interior'
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-white/10 hover:bg-white/20'
                    }`}
                  >
                    Салон
                  </button>
                </div>
                {!canSetDistance && (
                  <p className="mt-1.5 text-slate-400">
                    Близкая и дальняя камеры пока не подключены в игровом движке.
                  </p>
                )}
                {gameState === 'title' && (
                  <p className="mt-1.5 text-slate-400">При старте включается камера следования.</p>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
