import {useEffect, useRef, type PointerEvent} from 'react';
import {ChevronLeft, ChevronRight, CircleParking, Minus, Plus} from 'lucide-react';
import type {GearId} from '../config/prioraPhysics';
import type {TouchInputState} from '../input/inputManager';

const gears: GearId[] = ['R', 'N', '1', '2', '3', '4', '5'];
type Axis = 'left' | 'right' | 'wheel' | 'throttle' | 'brake' | 'clutchSticky';
interface Props {
  input: TouchInputState;
  gear: GearId;
  assist: boolean;
  wheel: boolean;
  parking: boolean;
  shift: (gear: GearId) => void;
  toggleParking: () => void;
}

export function DriveControls({input, gear, assist, wheel, parking, shift, toggleParking}: Props) {
  const held = useRef(new Map<Axis, number>());
  const start = useRef({x: 0, value: 0});
  useEffect(() => {
    function clear() {
      held.current.clear();
      document.querySelectorAll('.hud [data-held]').forEach((el) => el.removeAttribute('data-held'));
      input.steerActive = false;
      input.steerValue = input.throttle = input.brake = input.clutchSticky = 0;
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
    if (!keys.has('wheel') && input.steerActive)
      input.steerValue = Number(keys.has('left')) - Number(keys.has('right'));
  }
  function bind(axis: Axis) {
    function release(e: PointerEvent<HTMLButtonElement>) {
      if (held.current.get(axis) !== e.pointerId) return;
      held.current.delete(axis);
      e.currentTarget.removeAttribute('data-held');
      if (axis === 'throttle' || axis === 'brake' || axis === 'clutchSticky') input[axis] = 0;
      else steer();
    }
    return {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (e.button !== 0 || held.current.has(axis)) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.held = 'true';
        held.current.set(axis, e.pointerId);
        if (axis === 'throttle' || axis === 'brake' || axis === 'clutchSticky') input[axis] = 1;
        else {
          if (axis === 'wheel') {
            start.current.x = e.clientX;
            start.current.value = input.steerValue;
          }
          steer();
        }
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        if (held.current.get(axis) !== e.pointerId) return;
        if (axis === 'wheel')
          input.steerValue = Math.max(
            -1,
            Math.min(1, start.current.value + (start.current.x - e.clientX) / 75),
          );
        else if (axis === 'throttle' || axis === 'brake' || axis === 'clutchSticky') {
          const box = e.currentTarget.getBoundingClientRect();
          input[axis] = Math.min(1, Math.max(0, 1 - (e.clientY - box.bottom) / Math.max(60, box.height)));
        }
      },
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
    };
  }
  const i = gears.indexOf(gear);
  return (
    <>
      <div className="steering cluster">
        {wheel ? (
          <button className="glass rim" aria-label="Руль" {...bind('wheel')}>
            <svg viewBox="0 0 96 96" fill="none" stroke="currentColor" strokeWidth="5">
              <circle cx="48" cy="48" r="42" />
              <circle cx="48" cy="48" r="11" />
              <path d="M7 41L37 46M89 41L59 46M44 59L40 89M52 59L56 89M48 4V14" />
            </svg>
          </button>
        ) : (
          <>
            <button className="glass turn" aria-label="Влево" {...bind('left')}>
              <ChevronLeft />
            </button>
            <button className="glass turn" aria-label="Вправо" {...bind('right')}>
              <ChevronRight />
            </button>
          </>
        )}
        {!assist && (
          <button className="glass clutch" aria-label="Сцепление" {...bind('clutchSticky')}>
            Сцепление
          </button>
        )}
      </div>
      <div className="pedals cluster">
        <div className="shifts">
          <button aria-pressed={parking} aria-label="Ручник" className="glass park" onClick={toggleParking}>
            <CircleParking />
          </button>
          <div className="glass sequence">
            <button aria-label="Передача вниз" disabled={!i} onClick={() => shift(gears[i - 1])}>
              <Minus />
            </button>
            <button
              aria-label="Передача вверх"
              disabled={i === gears.length - 1}
              onClick={() => shift(gears[i + 1])}
            >
              <Plus />
            </button>
          </div>
        </div>
        <button className="glass pedal brake" aria-label="Тормоз" {...bind('brake')}>
          <i />
          Тормоз
        </button>
        <button className="glass pedal gas" aria-label="Газ" {...bind('throttle')}>
          <i />
          Газ
        </button>
      </div>
    </>
  );
}
