import {useEffect, useRef, useState} from 'react';
import {Camera, Lightbulb, MapPin, Pause, Play, Power, RotateCcw, Settings2, X} from 'lucide-react';
import {
  mountGameEngine,
  type EngineTelemetry,
  type GameEngineHandle,
  type CameraPresetId,
  type ChaseDistance,
} from './engine/gameLoop';
import {detectDeviceProfile, QUALITY_PRESETS, type QualityPresetId} from './config/qualityPresets';
import {haptics} from './input/haptics';
import {createTouchInputState} from './input/inputManager';
import {DriveControls} from './components/DriveControls';

const views: Record<CameraPresetId, string> = {
  chase: 'Сзади',
  interior: 'Салон',
  orbit34: 'Орбита',
  front: 'Спереди',
  side: 'Сбоку',
  rear: 'Корма',
};
const cycle: CameraPresetId[] = ['chase', 'interior', 'orbit34'];
const storageKey = 'priora.settings.2';
function defaults(preset: QualityPresetId) {
  return {
    preset,
    assist: true,
    wheel: false,
    muted: false,
    haptics: true,
    sensitivity: 1,
    seat: 0,
    height: 0,
    distance: 'medium' as ChaseDistance,
    reach: QUALITY_PRESETS[preset].drawDistance,
    stats: false,
    buttons: true,
    chaseX: 0,
    chaseY: 0,
  };
}
function load(preset: QualityPresetId) {
  const base = defaults(preset);
  try {
    const options = {...base, ...JSON.parse(localStorage.getItem(storageKey) ?? '{}')};
    if (Object.hasOwn(QUALITY_PRESETS, options.preset)) return options as typeof base;
  } catch {}
  return base;
}
type Prefs = ReturnType<typeof defaults>;
function configure(engine: GameEngineHandle, p: Prefs) {
  engine.setMuted(p.muted);
  engine.setAssist(p.assist);
  engine.setHapticsEnabled(p.haptics);
  engine.setSteerSensitivity(p.sensitivity);
  engine.setChaseDistance(p.distance);
  engine.setChaseCamOffsets(p.chaseX, p.chaseY);
  engine.setInteriorCamOffset(p.seat);
  engine.setInteriorCamHeightOffset(p.height);
  engine.setDrawDistance(p.reach);
}
const limit = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 60) / 60;

export default function App() {
  const [device] = useState(detectDeviceProfile);
  const [prefs, setPrefs] = useState(() => load(device.recommendedPreset));
  const [input] = useState(createTouchInputState);
  const touch = useRef(input);
  const engine = useRef<GameEngineHandle | null>(null);
  const mount = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState({stage: 'Подготовка', pct: 0});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [stats, setStats] = useState<EngineTelemetry>();
  const [view, setView] = useState<CameraPresetId>('chase');
  const [lights, setLights] = useState(false);
  const [parking, setParking] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let stopped = false;
    let x = NaN,
      y = NaN,
      s = NaN;
    const fail = (msg: string) => {
      if (!stopped) setError(msg);
    };
    mountGameEngine(
      mount.current!,
      device,
      prefs.preset,
      'chase',
      {
        onLoadProgress(stage, pct) {
          if (!stopped) setLoading({stage, pct});
        },
        onReady() {},
        onError: fail,
        onCameraChange: setView,
        onHeadlightsChange: setLights,
        onChaseDistanceChange: (distance) => setPrefs((p) => ({...p, distance})),
        onPauseRequest: () => setPaused((p) => !p),
        onTelemetry: setStats,
        onMotion(long, lat, steer) {
          const el = hud.current;
          if (!el) return;
          const a = limit(lat),
            b = limit(long),
            c = limit(steer);
          if (x !== a) el.style.setProperty('--lat', String((x = a)));
          if (y !== b) el.style.setProperty('--long', String((y = b)));
          if (s !== c) el.style.setProperty('--steer', String((s = c)));
        },
      },
      touch,
    )
      .then((handle) => {
        if (stopped) {
          handle.dispose();
          return;
        }
        engine.current = handle;
        configure(handle, prefs);
        setReady(true);
      })
      .catch((e) => fail(String(e)));
    const hide = () => {
      if (document.hidden && engine.current) setPaused(true);
    };
    function key(e: KeyboardEvent) {
      if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat && engine.current) setPaused((p) => !p);
    }
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('keydown', key);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('keydown', key);
      engine.current?.dispose();
      engine.current = null;
    };
  }, [device]);
  useEffect(() => {
    engine.current?.setPaused(paused);
  }, [paused]);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs));
    } catch {}
    if (engine.current) configure(engine.current, prefs);
  }, [prefs]);
  function camera(v: CameraPresetId) {
    engine.current?.setCameraPreset(v);
    setView(v);
  }
  function change<K extends keyof Prefs>(key: K, value: Prefs[K]) {
    setPrefs((p) => ({...p, [key]: value}));
  }
  function toggle(
    key: 'buttons' | 'assist' | 'wheel' | 'muted' | 'haptics' | 'stats',
    name: string,
    reverse = false,
  ) {
    return (
      <label>
        {name}
        <input
          type="checkbox"
          checked={reverse ? !prefs[key] : prefs[key]}
          onChange={() => change(key, !prefs[key])}
        />
      </label>
    );
  }
  function slider(
    key: 'sensitivity' | 'seat' | 'height' | 'reach' | 'chaseX' | 'chaseY',
    name: string,
    min: number,
    max: number,
    step: number,
  ) {
    return (
      <label>
        {name}
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={prefs[key]}
          onChange={(e) => change(key, e.target.valueAsNumber)}
        />
      </label>
    );
  }
  const drive = stats?.drivetrain,
    phys = stats?.physics;
  const gear = drive?.gear ?? 'N',
    rpm = Math.max(0, Math.round(drive?.rpm ?? 0));
  const running = drive?.ignition === 'running';
  const notice =
    drive?.gearError ||
    (drive?.ignition === 'stalled' ? 'Двигатель заглох' : drive?.ignition === 'crank' ? 'Запуск…' : '');
  return (
    <main
      onPointerDownCapture={(e) => {
        engine.current?.unlockAudio();
        if ((e.target as Element).closest('button:enabled,label')) haptics.cue('tap');
      }}
      onClickCapture={(e) => {
        if (e.detail === 0 && (e.target as Element).closest('button:enabled')) haptics.cue('tap');
      }}
    >
      <div id="world" ref={mount} />
      {error ? (
        <section className="veil">
          <div className="glass load">
            <h2>Ошибка загрузки</h2>
            <p>{error}</p>
            <button className="solid" onClick={() => location.reload()}>
              Повторить
            </button>
          </div>
        </section>
      ) : !ready ? (
        <section className="veil startup">
          <div className="load">
            <small>САНКТ-ПЕТЕРБУРГ</small>
            <h1>PRIORA</h1>
            <progress max={1} value={loading.pct} />
            <p>{loading.stage}</p>
          </div>
        </section>
      ) : (
        <div className="hud" ref={hud} hidden={paused}>
          <div className="top start">
            <button className="glass tool" aria-label="Пауза и настройки" onClick={() => setPaused(true)}>
              <Pause fill="currentColor" size={18} />
            </button>
            <span className="location">
              <MapPin size={15} />
              Санкт-Петербург
            </span>
          </div>
          <div className="top end">
            <button
              className="glass tool"
              aria-label={running ? 'Заглушить двигатель' : 'Запустить двигатель'}
              aria-pressed={running}
              onClick={() => engine.current?.triggerIgnitionAction()}
            >
              <Power />
            </button>
            <button
              className="glass tool"
              aria-label="Фары"
              aria-pressed={lights}
              onClick={() => {
                engine.current?.setHeadlights(!lights);
                setLights(!lights);
              }}
            >
              <Lightbulb />
            </button>
            <button
              className="glass tool view"
              aria-label="Сменить камеру"
              onClick={() => camera(cycle[(cycle.indexOf(view) + 1) % cycle.length])}
            >
              <Camera />
              {views[view]}
            </button>
          </div>
          {prefs.stats && (
            <output className="diagnostics">
              {stats?.fps ?? 0} FPS · {stats?.drawCalls} выз. · {Math.round((stats?.triangles ?? 0) / 1000)}{' '}
              тыс. тр.
            </output>
          )}
          {notice && <output className="notice">{notice}</output>}
          <div className="instrument">
            <div className="glass meter cluster">
              <div className="reading">
                <strong>{Math.round(phys?.speedKmh ?? 0)}</strong>
                <small>км/ч</small>
                <b>{gear}</b>
              </div>
              <div className="tach">
                <i style={{transform: 'scaleX(' + Math.min(1, rpm / 6500) + ')'}} />
              </div>
              <div className="rev">
                <span>{rpm} об/мин</span>
                <span>{drive?.shiftHint === 'UP' ? '↑' : drive?.shiftHint === 'DOWN' ? '↓' : ''} 5 МТ</span>
              </div>
            </div>
          </div>
          {prefs.buttons && !paused && (
            <DriveControls
              input={input}
              gear={gear}
              assist={prefs.assist}
              wheel={prefs.wheel}
              parking={parking}
              toggleParking={() => {
                input.handbrakeLatch = !input.handbrakeLatch;
                setParking(input.handbrakeLatch);
              }}
              shift={(g) => engine.current?.requestGear(g)}
            />
          )}
        </div>
      )}
      {paused && ready && (
        <section className="veil">
          <div className="glass menu" role="dialog" aria-modal="true" aria-label="Пауза">
            <header>
              <Settings2 />
              <h2>Пауза</h2>
              <button aria-label="Закрыть" onClick={() => setPaused(false)}>
                <X />
              </button>
            </header>
            <div className="options">
              <fieldset>
                <legend>Управление</legend>
                {toggle('buttons', 'Сенсорные кнопки')}
                {toggle('wheel', 'Руль вместо стрелок')}
                {toggle('assist', 'Помощь со сцеплением')}
                {slider('sensitivity', 'Чувствительность', 0.4, 2.2, 0.1)}
                {toggle('haptics', 'Вибрация')}
                {toggle('muted', 'Звук', true)}
              </fieldset>
              <fieldset>
                <legend>Изображение</legend>
                <label>
                  Графика
                  <select
                    value={prefs.preset}
                    onChange={(e) => {
                      const preset = e.target.value as QualityPresetId;
                      engine.current?.setPreset(preset);
                      setPrefs({...prefs, preset, reach: QUALITY_PRESETS[preset].drawDistance});
                    }}
                  >
                    {Object.values(QUALITY_PRESETS).map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.label}
                      </option>
                    ))}
                  </select>
                </label>
                {slider('reach', 'Дальность, ' + prefs.reach + ' м', 160, 1000, 20)}
                {toggle('stats', 'Показать FPS')}
                <label>
                  Камера
                  <select value={view} onChange={(e) => camera(e.target.value as CameraPresetId)}>
                    {Object.entries(views).map(([v, name]) => (
                      <option key={v} value={v}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  План
                  <select
                    value={prefs.distance}
                    onChange={(e) => change('distance', e.target.value as ChaseDistance)}
                  >
                    <option value="near">Ближний</option>
                    <option value="medium">Средний</option>
                    <option value="far">Дальний</option>
                  </select>
                </label>
              </fieldset>
              <fieldset>
                <legend>Положение камеры</legend>
                {slider('seat', 'Сиденье', -0.22, 0.22, 0.01)}
                {slider('height', 'Высота глаз', -0.14, 0.16, 0.01)}
                {slider('chaseX', 'Отдаление', -1.5, 3, 0.1)}
                {slider('chaseY', 'Высота сзади', -0.7, 1.8, 0.1)}
              </fieldset>
              <div className="help">
                <h3>Как тронуться</h3>
                <p>
                  {prefs.assist
                    ? 'Нажмите газ для запуска и старта с нейтрали. Дальше выбирайте передачу кнопками − и +.'
                    : 'Запустите двигатель кнопкой питания. Зажмите сцепление, выберите первую передачу и плавно отпустите сцепление, потянув палец вниз.'}
                </p>
                <p>
                  Для заднего хода остановитесь и выберите R. Смахните по свободной части экрана для обзора.
                </p>
                <p>
                  WASD · Shift — сцепление · I — зажигание · 1–5, N, R — передачи · C — камера · P — пауза
                </p>
              </div>
            </div>
            <footer>
              <button
                onClick={() => {
                  engine.current?.resetCar();
                  setParking(false);
                  setPaused(false);
                }}
              >
                <RotateCcw />
                На старт
              </button>
              <button className="solid" onClick={() => setPaused(false)}>
                <Play size={16} fill="currentColor" />
                Продолжить
              </button>
            </footer>
          </div>
        </section>
      )}
    </main>
  );
}
