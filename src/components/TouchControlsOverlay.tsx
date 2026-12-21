import {useEffect, useRef} from 'react';
import type {GearId} from '../config/prioraPhysics';
import {
  TouchControlBinder,
  type TouchInputState,
  type TouchSteerMode,
} from '../input/inputManager';

export interface TouchControlsOverlayProps {
  /** Mutable state read by the engine every frame (same object as in App.tsx). */
  touchStateRef: {current: TouchInputState};
  isPhone: boolean;
  steerMode: TouchSteerMode;
  currentGear: GearId;
  shiftHint: 'UP' | 'DOWN' | null;
  gearError: string | null;
  handbrakeActive: boolean;
  visualSteerAngleDeg: number;
  clutchDisplayPct: number;
  onRequestGear: (gear: GearId) => void;
}

/** Knob position of every gear on the H-gate (percent of the pad). */
const GEAR_POS: Record<GearId, [number, number]> = {
  '1': [17, 18],
  '2': [17, 82],
  '3': [50, 18],
  '4': [50, 82],
  '5': [83, 18],
  R: [83, 82],
  N: [50, 50],
};

export function TouchControlsOverlay({
  touchStateRef,
  isPhone,
  steerMode,
  currentGear,
  shiftHint,
  gearError,
  handbrakeActive,
  clutchDisplayPct,
  onRequestGear,
}: TouchControlsOverlayProps) {
  const throttleEl = useRef<HTMLDivElement>(null);
  const brakeEl = useRef<HTMLDivElement>(null);
  const clutchEl = useRef<HTMLDivElement>(null);
  const handbrakeEl = useRef<HTMLDivElement>(null);
  const shifterEl = useRef<HTMLDivElement>(null);
  const wheelEl = useRef<HTMLDivElement>(null);
  const leftEl = useRef<HTMLDivElement>(null);
  const rightEl = useRef<HTMLDivElement>(null);

  const throttleFill = useRef<HTMLDivElement>(null);
  const brakeFill = useRef<HTMLDivElement>(null);
  const clutchFill = useRef<HTMLDivElement>(null);
  const wheelVisual = useRef<HTMLDivElement>(null);

  const gearCb = useRef(onRequestGear);
  gearCb.current = onRequestGear;
  const clutchPctRef = useRef(clutchDisplayPct);
  clutchPctRef.current = clutchDisplayPct;

  // Bind every control to the shared TouchInputState. Each control owns its own finger.
  useEffect(() => {
    const binder = new TouchControlBinder(touchStateRef.current, {
      onGearRequest: (g) => gearCb.current(g),
    });
    const unbinds: Array<() => void> = [];
    const add = (el: HTMLElement | null, role: Parameters<TouchControlBinder['bind']>[1]) => {
      if (el) unbinds.push(binder.bind(el, role));
    };
    add(throttleEl.current, 'throttle');
    add(brakeEl.current, 'brake');
    add(clutchEl.current, 'clutch');
    add(handbrakeEl.current, 'handbrake');
    add(shifterEl.current, 'shifter');
    if (steerMode === 'wheel') {
      add(wheelEl.current, 'steerWheel');
    } else {
      add(leftEl.current, 'steerLeft');
      add(rightEl.current, 'steerRight');
    }
    return () => {
      for (const u of unbinds) u();
      binder.dispose(); // zeroes throttle/brake/steer; clutch and handbrake latches stay
    };
  }, [touchStateRef, steerMode]);

  // Visual feedback straight from the state object (no React re-render per touch move).
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const s = touchStateRef.current;
      if (throttleFill.current) throttleFill.current.style.transform = `scaleY(${s.throttle})`;
      if (brakeFill.current) brakeFill.current.style.transform = `scaleY(${s.brake})`;
      if (clutchFill.current) {
        const v = Math.max(s.clutchSticky, clutchPctRef.current / 100);
        clutchFill.current.style.transform = `scaleY(${Math.min(1, Math.max(0, v))})`;
      }
      if (wheelVisual.current) {
        // Руль показывает фактический угол колёс (steerVisual), а при его отсутствии — ввод.
        // +1 = влево = против часовой стрелки = отрицательный CSS-угол.
        const shown = s.steerVisual ?? s.steerValue;
        wheelVisual.current.style.transform = `rotate(${-shown * 140}deg)`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [touchStateRef]);

  const [kx, ky] = GEAR_POS[currentGear] ?? GEAR_POS.N;
  const hint =
    gearError ??
    (shiftHint === 'UP' ? 'Выше ▲' : shiftHint === 'DOWN' ? 'Ниже ▼' : null);

  return (
    <div className={`tco-root${isPhone ? ' tco-phone' : ''}`} onContextMenu={(e) => e.preventDefault()}>
      <style>{CSS}</style>

      {hint && (
        <div
          data-testid={gearError ? 'gear-error-banner' : undefined}
          className={`tco-hint${gearError ? ' tco-hint-err' : ''}`}
        >
          {hint}
        </div>
      )}

      {/* LEFT: steering + clutch */}
      <div className="tco-group tco-left">
        {steerMode === 'wheel' ? (
          <div ref={wheelEl} className="tco-wheel-hit" aria-label="Руль">
            <div ref={wheelVisual} className="tco-wheel">
              <svg viewBox="-50 -50 100 100" width="100%" height="100%">
                <circle r="44" fill="rgba(10,14,20,.55)" stroke="rgba(255,255,255,.55)" strokeWidth="7" />
                <g stroke="rgba(255,255,255,.5)" strokeWidth="6" strokeLinecap="round">
                  <line x1="-38" y1="4" x2="-9" y2="4" />
                  <line x1="38" y1="4" x2="9" y2="4" />
                  <line x1="0" y1="10" x2="0" y2="40" />
                </g>
                <circle r="10" fill="rgba(18,20,26,.9)" stroke="rgba(255,255,255,.3)" />
                <rect x="-2" y="-49" width="4" height="10" rx="1" fill="#ffd23f" />
              </svg>
            </div>
          </div>
        ) : (
          <div className="tco-steer-btns">
            <div ref={leftEl} className="tco-btn">◀</div>
            <div ref={rightEl} className="tco-btn">▶</div>
          </div>
        )}

        <div ref={clutchEl} className="tco-pedal tco-clutch">
          <div ref={clutchFill} className="tco-fill" style={{background: '#19c37d'}} />
          <div className="tco-label">
            СЦЕП
            <small>{Math.round(clutchDisplayPct)}%</small>
          </div>
        </div>
      </div>

      {/* RIGHT: handbrake, H-gate, pedals */}
      <div className="tco-group tco-right">
        <div className="tco-top">
          <div
            ref={handbrakeEl}
            className={`tco-hb${handbrakeActive ? ' tco-hb-on' : ''}`}
            aria-label="Ручной тормоз"
          >
            P
          </div>
          <div ref={shifterEl} className="tco-shifter" aria-label="КПП">
            <svg viewBox="0 0 100 100" width="100%" height="100%">
              <g stroke="rgba(255,255,255,.45)" strokeWidth="3" strokeLinecap="round">
                <line x1="17" y1="18" x2="17" y2="82" />
                <line x1="50" y1="18" x2="50" y2="82" />
                <line x1="83" y1="18" x2="83" y2="82" />
                <line x1="17" y1="50" x2="83" y2="50" />
              </g>
              <g fill="rgba(255,255,255,.6)" fontSize="9" textAnchor="middle" fontWeight="700">
                <text x="17" y="10">1</text>
                <text x="17" y="97">2</text>
                <text x="50" y="10">3</text>
                <text x="50" y="97">4</text>
                <text x="83" y="10">5</text>
                <text x="83" y="97" fill="#ff6b5e">R</text>
              </g>
              <circle
                cx={kx}
                cy={ky}
                r="9"
                fill="rgba(18,24,33,.95)"
                stroke="#ffc61a"
                strokeWidth="2.5"
                style={{transition: 'cx .08s, cy .08s'}}
              />
              <text x={kx} y={ky + 3.4} fontSize="10" fontWeight="800" textAnchor="middle" fill="#ffc61a">
                {currentGear}
              </text>
            </svg>
          </div>
        </div>

        <div className="tco-pedals">
          <div ref={brakeEl} className="tco-pedal tco-brake">
            <div ref={brakeFill} className="tco-fill" style={{background: '#ff4a3d'}} />
            <div className="tco-label">ТОРМ</div>
          </div>
          <div ref={throttleEl} className="tco-pedal tco-throttle">
            <div ref={throttleFill} className="tco-fill" style={{background: '#3ddc6a'}} />
            <div className="tco-label">ГАЗ</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default TouchControlsOverlay;

const CSS = `
.tco-root {
  --u: min(1dvh, 1dvw);
  position: fixed; inset: 0; z-index: 20; pointer-events: none;
  padding: 0 max(10px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left));
  display: flex; justify-content: space-between; align-items: flex-end;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  touch-action: none; font-family: system-ui, sans-serif;
}
.tco-group { display: flex; gap: calc(var(--u) * 2.5); align-items: flex-end; }
.tco-right { flex-direction: column; align-items: flex-end; }
.tco-top { display: flex; flex-direction: column; align-items: flex-end; gap: calc(var(--u) * 1.4); }
.tco-pedals { display: flex; gap: calc(var(--u) * 2); }
@media (orientation: landscape) {
  .tco-right { flex-direction: row; align-items: flex-end; gap: calc(var(--u) * 2.6); }
}

.tco-pedal, .tco-btn, .tco-hb, .tco-shifter, .tco-wheel-hit {
  pointer-events: auto; touch-action: none;
}
.tco-pedal {
  position: relative; overflow: hidden; border-radius: 14px;
  width: clamp(48px, calc(var(--u) * 11.5), 84px);
  height: clamp(114px, calc(var(--u) * 29), 206px);
  background: rgba(14,20,28,.72); border: 2px solid rgba(255,255,255,.28);
}
.tco-fill {
  position: absolute; inset: 0; transform: scaleY(0); transform-origin: bottom; opacity: .75;
}
.tco-label {
  position: absolute; left: 0; right: 0; bottom: 8px; text-align: center;
  font-weight: 800; font-size: clamp(10px, calc(var(--u) * 2.2), 14px); color: #fff;
  text-shadow: 0 1px 3px rgba(0,0,0,.9); pointer-events: none; line-height: 1.2;
}
.tco-label small { display: block; font-size: .85em; font-weight: 700; opacity: .9; }

.tco-hb {
  width: clamp(40px, calc(var(--u) * 8.5), 58px); height: clamp(32px, calc(var(--u) * 6.5), 44px);
  border-radius: 10px; display: grid; place-items: center; font-weight: 800; font-size: 15px; color: #fff;
  background: rgba(14,20,28,.66); border: 2px solid rgba(255,255,255,.28);
}
.tco-hb-on { background: rgba(220,38,38,.88); border-color: #fecaca; }

.tco-shifter {
  width: clamp(88px, calc(var(--u) * 21), 148px); aspect-ratio: 1 / 1; border-radius: 16px;
  background: rgba(14,20,28,.66); border: 2px solid rgba(255,255,255,.28);
}

.tco-wheel-hit {
  width: clamp(136px, calc(var(--u) * 35), 270px); height: clamp(98px, calc(var(--u) * 25), 186px);
  display: grid; place-items: center; border-radius: 999px;
  background: radial-gradient(ellipse at center, rgba(255,255,255,.08), rgba(255,255,255,0) 70%);
}
.tco-wheel { width: clamp(92px, calc(var(--u) * 23), 168px); aspect-ratio: 1 / 1; pointer-events: none; }

.tco-steer-btns { display: flex; gap: clamp(6px, calc(var(--u) * 2), 16px); }
.tco-btn {
  width: clamp(56px, calc(var(--u) * 15), 108px); height: clamp(56px, calc(var(--u) * 15), 108px);
  border-radius: 16px; display: grid; place-items: center; font-size: clamp(22px, calc(var(--u) * 5.2), 30px); color: #fff;
  background: rgba(14,20,28,.66); border: 2px solid rgba(255,255,255,.28);
}

.tco-hint {
  position: absolute; left: 50%; transform: translateX(-50%);
  top: calc(max(12px, env(safe-area-inset-top)) + 56px);
  max-width: calc(100vw - 24px); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  padding: 5px 12px; border-radius: 10px; font-size: 12px; font-weight: 700; color: #fff;
  background: rgba(14,20,28,.84); border: 1px solid rgba(255,255,255,.14); pointer-events: none;
}
.tco-hint-err { background: rgba(185,28,28,.92); border-color: rgba(254,202,202,.45); }

/* Portrait phone (360–640px): stack clutch above wheel & shifter+HB above brake/throttle so nothing overlaps */
@media (orientation: portrait) and (max-width: 640px) {
  .tco-left {
    flex-direction: column-reverse;
    align-items: flex-start;
    gap: 8px;
  }
  .tco-right {
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
  }
  .tco-top {
    flex-direction: row;
    align-items: center;
    gap: 6px;
  }
  .tco-pedals { gap: 8px; }
  .tco-pedal {
    width: clamp(48px, 14vw, 62px);
    height: clamp(92px, 14dvh, 126px);
  }
  .tco-clutch {
    width: clamp(50px, 15vw, 64px);
    height: clamp(82px, 12.5dvh, 114px);
  }
  .tco-hb {
    width: 38px;
    height: 36px;
    font-size: 14px;
  }
  .tco-shifter {
    width: clamp(78px, 22vw, 96px);
  }
  .tco-wheel-hit {
    width: clamp(120px, 34vw, 152px);
    height: clamp(92px, 13.5dvh, 116px);
  }
  .tco-wheel {
    width: clamp(88px, 24vw, 112px);
  }
  .tco-btn {
    width: clamp(54px, 15vw, 66px);
    height: clamp(54px, 15vw, 66px);
    font-size: 22px;
  }
  .tco-hint {
    top: calc(max(10px, env(safe-area-inset-top)) + 64px);
    bottom: auto;
    font-size: 11px;
  }
}

/* Short landscape phones (<= 480px tall): hug bottom corners & keep road wide open */
@media (orientation: landscape) and (max-height: 480px) {
  .tco-root {
    padding: 0 max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  }
  .tco-left { gap: 8px; }
  .tco-right { flex-direction: row; align-items: flex-end; gap: 10px; }
  .tco-top { flex-direction: column; align-items: flex-end; gap: 6px; }
  .tco-pedals { gap: 8px; }
  .tco-pedal {
    width: clamp(46px, 7.5vw, 60px);
    height: clamp(96px, 29dvh, 130px);
  }
  .tco-hb {
    width: 38px;
    height: 30px;
    font-size: 13px;
  }
  .tco-shifter {
    width: clamp(78px, 21dvh, 100px);
  }
  .tco-wheel-hit {
    width: clamp(120px, 20vw, 158px);
    height: clamp(88px, 26dvh, 114px);
  }
  .tco-wheel {
    width: clamp(82px, 22dvh, 108px);
  }
  .tco-btn {
    width: clamp(52px, 14dvh, 66px);
    height: clamp(52px, 14dvh, 66px);
    font-size: 20px;
  }
  .tco-hint {
    top: calc(max(8px, env(safe-area-inset-top)) + 54px);
    bottom: auto;
    font-size: 11px;
  }
}
`;
