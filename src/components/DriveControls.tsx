import {memo, useEffect, useRef, type PointerEvent} from 'react';
import {ArrowLeft, ArrowRight, CircleParking} from 'lucide-react';
import type {GearId} from '../config/prioraPhysics';
import {
  computeHGateGearFromNorm,
  pedalPosition,
  shapeTouchSteer,
  type TouchInputState,
} from '../input/inputManager';

type Pedal = 'throttle' | 'brake' | 'clutchSticky';
type Axis = 'left' | 'right' | 'wheel' | 'lever' | Pedal;
interface Props {
  input: TouchInputState;
  gear: GearId;
  wheel: boolean;
  parking: boolean;
  shift: (gear: GearId) => void;
  toggleParking: () => void;
}
const gates: GearId[] = ['1', '3', '5', 'N', '2', '4', 'R'];
const names = {throttle: 'Газ', brake: 'Тормоз', clutchSticky: 'Сцепление'};
interface Contact {
  id: number;
  rect: DOMRect;
  downY: number;
  drag: boolean;
  gear?: GearId;
}
function showPedal(el: HTMLElement, value: number) {
  el.style.setProperty('--travel', String(value));
  el.dataset.pct = String(Math.round(value * 100));
}

export const DriveControls = memo(function DriveControls({
  input,
  gear,
  wheel,
  parking,
  shift,
  toggleParking,
}: Props) {
  const held = useRef(new Map<Axis, Contact>());
  const lastTap = useRef(-Infinity);
  const clutch = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (clutch.current) showPedal(clutch.current, input.clutchSticky);
    function clear() {
      held.current.clear();
      lastTap.current = -Infinity;
      document.querySelectorAll<HTMLElement>('.hud [data-held]').forEach((el) => {
        el.removeAttribute('data-held');
        if (el.classList.contains('pedal')) showPedal(el, el === clutch.current ? input.clutchSticky : 0);
      });
      input.steerActive = false;
      input.steerTarget = input.steerValue = input.throttle = input.brake = 0;
    }
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    return () => {
      clear();
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clear);
    };
  }, [input]);

  function steer() {
    const keys = held.current;
    input.steerActive = keys.has('left') || keys.has('right') || keys.has('wheel');
    if (!keys.has('wheel')) {
      input.steerTarget = Number(keys.has('left')) - Number(keys.has('right'));
      input.steerResponse = input.steerTarget === 0 ? 8 : 5;
    }
  }
  function bind(axis: Axis) {
    function move(e: PointerEvent<HTMLElement>) {
      const touch = held.current.get(axis);
      if (!touch || touch.id !== e.pointerId) return;
      const r = touch.rect;
      const x = (e.clientX - r.left) / r.width;
      switch (axis) {
        case 'wheel':
          input.steerTarget = shapeTouchSteer(1 - 2 * x);
          input.steerResponse = 22;
          break;
        case 'lever': {
          const y = (e.clientY - r.top) / r.height;
          if (x < 0 || x > 1 || y < 0 || y > 1) return;
          const g = computeHGateGearFromNorm(x, y);
          if (touch.gear !== g) {
            touch.gear = g;
            shift(g);
          }
          break;
        }
        case 'left':
        case 'right':
          break;
        default:
          touch.drag ||= Math.abs(e.clientY - touch.downY) > 10;
          input[axis] = pedalPosition(e.clientY, r.top, r.height);
          showPedal(e.currentTarget, input[axis]);
      }
    }
    function release(e: PointerEvent<HTMLElement>) {
      const touch = held.current.get(axis);
      if (!touch || touch.id !== e.pointerId) return;
      held.current.delete(axis);
      const el = e.currentTarget;
      el.removeAttribute('data-held');
      if (axis === 'throttle' || axis === 'brake') {
        input[axis] = 0;
        showPedal(el, 0);
      } else if (axis === 'clutchSticky') {
        const tap = e.type === 'pointerup' && !touch.drag;
        const double = tap && e.timeStamp - lastTap.current < 320;
        if (double) input.clutchSticky = 0;
        lastTap.current = tap && !double ? e.timeStamp : -Infinity;
        showPedal(el, input.clutchSticky);
      } else steer();
    }
    return {
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (e.button !== 0 || held.current.has(axis)) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        held.current.set(axis, {
          id: e.pointerId,
          rect: el.getBoundingClientRect(),
          downY: e.clientY,
          drag: false,
        });
        el.dataset.held = 'true';
        steer();
        move(e);
      },
      onPointerMove: move,
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
    };
  }
  function pedal(axis: Pedal) {
    return (
      <button
        ref={axis === 'clutchSticky' ? clutch : undefined}
        className={'pedal ' + axis}
        aria-label={names[axis]}
        {...bind(axis)}
      >
        <i className="fill" />
        <span className="tread" aria-hidden="true" />
        <small>{names[axis]}</small>
      </button>
    );
  }
  return (
    <>
      <div className={'steering' + (wheel ? '' : ' buttonsOnly')}>
        {wheel && (
          <button className="rim" aria-label="Руль" {...bind('wheel')}>
            <svg viewBox="0 0 160 160" fill="none" stroke="currentColor">
              <circle cx="80" cy="80" r="72" strokeWidth="12" strokeOpacity=".14" />
              <circle cx="80" cy="80" r="78" strokeWidth="1.7" />
              <path
                strokeWidth="1.4"
                fill="currentColor"
                fillOpacity=".08"
                fillRule="evenodd"
                d="M14 80a66 66 0 1 1 132 0 66 66 0 1 1-132 0ZM25 50Q79-17 135 50Q140 58 128 58L104 60Q80 52 56 60L32 58Q20 57 25 50ZM14 75L47 79L54 94L37 109Q29 115 24 106Q14 91 14 75ZM146 75L113 79L106 94L123 109Q131 115 136 106Q146 91 146 75ZM47 133Q42 124 64 107Q80 110 96 107Q118 124 113 133Q80 155 47 133Z"
              />
              <path d="M76 4h8v8h-8z" fill="currentColor" />
              <path d="M66 79h27l5-3v11l-5-3H76l-4 4h-5z" strokeWidth="2" />
            </svg>
          </button>
        )}
        <button className="round turn left" aria-label="Влево" {...bind('left')}>
          <ArrowLeft />
        </button>
        <button className="round turn right" aria-label="Вправо" {...bind('right')}>
          <ArrowRight />
        </button>
      </div>
      {pedal('clutchSticky')}
      <div className="gears">
        <button aria-pressed={parking} aria-label="Ручник" className="round park" onClick={toggleParking}>
          <CircleParking />
        </button>
        <div role="group" aria-label="Коробка передач" className="gate" {...bind('lever')}>
          <svg
            viewBox="0 0 120 96"
            preserveAspectRatio="none"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path d="M20 30V66M60 30V66M100 30V66M20 48H100" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
          {gates.map((g) => (
            <button
              key={g}
              aria-label={'Передача ' + g}
              aria-pressed={gear === g}
              onClick={(e) => {
                if (e.detail === 0) shift(g);
              }}
            >
              <span>{g}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="pedals">
        {pedal('brake')}
        {pedal('throttle')}
      </div>
    </>
  );
});
