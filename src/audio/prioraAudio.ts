import {PRIORA_PHYSICS, type GearId} from '../config/prioraPhysics';
import type {CarPhysicsTelemetry} from '../physics/carChassis';
import type {DrivetrainTelemetry} from '../physics/drivetrain';

export interface PrioraAudioUpdate {
  paused: boolean;
  drivetrain: DrivetrainTelemetry | null;
  physics: CarPhysicsTelemetry | null;
}

const MASTER_GAIN = 0.42;
const MAX_DT = 0.1;
/** Частота «ножниц» ограничителя оборотов (отсечка зажигания), Гц. */
const LIMITER_HZ = 14;
/** Зубьев на шестерне реверса — задаёт высоту «воя» задней передачи (приблизительно). */
const REVERSE_WHINE_TEETH = 11;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Коэффициент экспоненциального сглаживания для шага dt и постоянной времени tc. */
function lerpK(dt: number, tc: number): number {
  return 1 - Math.exp(-dt / tc);
}

/**
 * Процедурный Web Audio синтезатор звука Lada Priora (1.6 16V 21126 + 5МКПП).
 *
 * Это синтез, а не запись реального двигателя: внешних аудиофайлов нет,
 * поэтому нет сетевых 404 и вопросов лицензии. Все узлы создаются один раз
 * в setupGraph(); в update() и при событиях меняются только AudioParam.
 */
export class PrioraAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sources: AudioScheduledSourceNode[] = [];
  private noiseBuffer: AudioBuffer | null = null;

  // Двигатель
  private oscFund: OscillatorNode | null = null;
  private oscHarm2: OscillatorNode | null = null;
  private oscHarm3: OscillatorNode | null = null;
  private oscHarm4: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private gSub: GainNode | null = null;
  private gGrowl: GainNode | null = null;
  private gBark: GainNode | null = null;
  private toneFilter: BiquadFilterNode | null = null;
  private bodyMidFilter: BiquadFilterNode | null = null;
  private exhaustDrive: GainNode | null = null;
  private engineBus: GainNode | null = null;
  private intakeFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;
  private lopeLfo: OscillatorNode | null = null;
  private lopeDepth: GainNode | null = null;
  private detuneDepth: GainNode | null = null;
  private cutGain: GainNode | null = null;
  private cutDepth: GainNode | null = null;

  // Стартер
  private crankOsc: OscillatorNode | null = null;
  private crankGain: GainNode | null = null;

  // Трансмиссия
  private clunkOsc: OscillatorNode | null = null;
  private clunkGain: GainNode | null = null;
  private clunkTickOsc: OscillatorNode | null = null;
  private clunkTickGain: GainNode | null = null;
  private grindOsc: OscillatorNode | null = null;
  private grindFilter: BiquadFilterNode | null = null;
  private grindGain: GainNode | null = null;
  private whineOsc: OscillatorNode | null = null;
  private whineGain: GainNode | null = null;
  private clutchFilter: BiquadFilterNode | null = null;
  private clutchGain: GainNode | null = null;

  // Движение
  private roadFilter: BiquadFilterNode | null = null;
  private roadGain: GainNode | null = null;
  private roadHissFilter: BiquadFilterNode | null = null;
  private roadHissGain: GainNode | null = null;
  private tireGain: GainNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private brakeGain: GainNode | null = null;
  private thudOsc: OscillatorNode | null = null;
  private thudGain: GainNode | null = null;
  private thudNoiseFilter: BiquadFilterNode | null = null;
  private thudNoiseGain: GainNode | null = null;

  private muted = false;
  private initialized = false;
  private resumeCooldown = 0;

  // Состояние для детекции событий и сглаживания (не узлы)
  private prevGear: GearId = 'N';
  private prevIgnition = 'off';
  private prevCollided = false;
  private clutchDown = false;
  private crankPhase = 0;
  private loadS = 0;
  private prevSpeedMs = 0;
  private decelS = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx({latencyHint: 'interactive'});
      } catch {
        this.ctx = new AudioCtx();
      }
    }
    // iOS Safari может перевести контекст в 'interrupted' — тоже пробуем возобновить.
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      void this.ctx.resume().catch(() => {});
    }

    if (!this.initialized && this.ctx) {
      this.setupGraph(this.ctx);
    }
    return this.ctx;
  }

  /** Розовый шум, нормированный по пику; генерируется один раз. */
  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let peak = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;
      data[i] = pink;
      const a = Math.abs(pink);
      if (a > peak) peak = a;
    }
    const norm = peak > 0 ? 0.9 / peak : 1;
    for (let i = 0; i < len; i++) data[i] *= norm;
    return buf;
  }

  private addOsc(
    ctx: AudioContext,
    type: OscillatorType,
    freq: number,
  ): OscillatorNode {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    o.start();
    this.sources.push(o);
    return o;
  }

  private addNoise(ctx: AudioContext): AudioBufferSourceNode {
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuffer;
    s.loop = true;
    // Разные смещения: источники не коррелируют между собой.
    s.start(0, Math.random() * 1.8);
    this.sources.push(s);
    return s;
  }

  private gain(ctx: AudioContext, value: number, dest: AudioNode | AudioParam): GainNode {
    const g = ctx.createGain();
    g.gain.value = value;
    if ('value' in dest) g.connect(dest);
    else g.connect(dest);
    return g;
  }

  private setupGraph(ctx: AudioContext) {
    this.initialized = true;
    this.sources = [];
    this.noiseBuffer = this.createNoiseBuffer(ctx);

    // Мастер -> компрессор-лимитер -> выход: защита от клиппинга при суммировании слоёв.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;
    comp.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : MASTER_GAIN;
    master.connect(comp);
    this.masterGain = master;

    // ---------- 1. Двигатель ----------
    // 4-цилиндровый 4-тактный: 2 вспышки на оборот коленвала.
    const engineBus = this.gain(ctx, 0, master);
    const cut = this.gain(ctx, 1, engineBus); // отсечка зажигания (ограничитель)
    const lope = ctx.createGain(); // неравномерность холостого хода / дрожание
    lope.gain.value = 1;
    lope.connect(cut);

    const body = ctx.createBiquadFilter(); // низкий резонанс кузова/глушителя
    body.type = 'peaking';
    body.frequency.value = 128;
    body.Q.value = 1.2;
    body.gain.value = 5.5;
    body.connect(lope);

    const bodyMid = ctx.createBiquadFilter(); // характерная металлическая «середина» 16-клапанного 21126
    bodyMid.type = 'peaking';
    bodyMid.frequency.value = 410;
    bodyMid.Q.value = 1.4;
    bodyMid.gain.value = 4.0;
    bodyMid.connect(body);

    // Мягкое насыщение выхлопного тракта (убирает «синтетическую» пилу)
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 127.5) - 1;
      curve[i] = Math.tanh(x * 1.9) * 0.85;
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    shaper.connect(bodyMid);

    const exhaustDrive = this.gain(ctx, 0.9, shaper);

    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 180;
    tone.Q.value = 1.3;
    tone.connect(exhaustDrive);

    const oscFund = this.addOsc(ctx, 'sawtooth', 28);
    const oscHarm2 = this.addOsc(ctx, 'triangle', 56);
    const oscHarm3 = this.addOsc(ctx, 'sawtooth', 84);
    const oscHarm4 = this.addOsc(ctx, 'triangle', 112);
    const oscSub = this.addOsc(ctx, 'sine', 14);
    oscFund.connect(this.gain(ctx, 0.48, tone));
    oscHarm2.connect(this.gain(ctx, 0.34, tone));
    const gGrowl = this.gain(ctx, 0, tone); // «рык» под нагрузкой (3-й порядок)
    oscHarm3.connect(gGrowl);
    const gBark = this.gain(ctx, 0, tone); // верхний шестнадцатиклапанный отклик (4-й порядок)
    oscHarm4.connect(gBark);
    const gSub = this.gain(ctx, 0.34, tone);
    oscSub.connect(gSub);

    // Впускной шум
    const intakeFilter = ctx.createBiquadFilter();
    intakeFilter.type = 'bandpass';
    intakeFilter.frequency.value = 500;
    intakeFilter.Q.value = 0.9;
    const intakeGain = this.gain(ctx, 0, engineBus);
    this.addNoise(ctx).connect(intakeFilter);
    intakeFilter.connect(intakeGain);

    // LFO: неравномерность (частота оборотов коленвала), глубина задаётся в update()
    const lopeLfo = this.addOsc(ctx, 'sine', 13);
    const lopeDepth = this.gain(ctx, 0, lope.gain);
    lopeLfo.connect(lopeDepth);

    // LFO: медленное плавание высоты на холостом (центы)
    const detuneLfo = this.addOsc(ctx, 'sine', 1.7);
    const detuneDepth = ctx.createGain();
    detuneDepth.gain.value = 0;
    detuneLfo.connect(detuneDepth);
    detuneDepth.connect(oscFund.detune);
    detuneDepth.connect(oscHarm2.detune);
    detuneDepth.connect(oscHarm3.detune);

    // LFO: ограничитель оборотов
    const limiterLfo = this.addOsc(ctx, 'square', LIMITER_HZ);
    const cutDepth = this.gain(ctx, 0, cut.gain);
    limiterLfo.connect(cutDepth);

    Object.assign(this, {
      oscFund, oscHarm2, oscHarm3, oscHarm4, oscSub, gSub, gGrowl, gBark,
      toneFilter: tone, bodyMidFilter: bodyMid, exhaustDrive, engineBus, intakeFilter, intakeGain,
      lopeLfo, lopeDepth, detuneDepth, cutGain: cut, cutDepth,
    });

    // ---------- 2. Стартер ----------
    const crankOsc = this.addOsc(ctx, 'sawtooth', 82);
    const crankFilter = ctx.createBiquadFilter();
    crankFilter.type = 'bandpass';
    crankFilter.frequency.value = 220;
    crankFilter.Q.value = 1.6;
    const crankGain = this.gain(ctx, 0, master);
    crankOsc.connect(crankFilter);
    crankFilter.connect(crankGain);
    this.crankOsc = crankOsc;
    this.crankGain = crankGain;

    // ---------- 3. Трансмиссия ----------
    // Щелчок включения передачи / педали сцепления (низкий корпус + металлический фиксатор)
    const clunkOsc = this.addOsc(ctx, 'triangle', 140);
    const clunkGain = this.gain(ctx, 0.0001, master);
    clunkOsc.connect(clunkGain);
    this.clunkOsc = clunkOsc;
    this.clunkGain = clunkGain;

    const clunkTickOsc = this.addOsc(ctx, 'square', 680);
    const clunkTickFilter = ctx.createBiquadFilter();
    clunkTickFilter.type = 'bandpass';
    clunkTickFilter.frequency.value = 1150;
    clunkTickFilter.Q.value = 2.4;
    const clunkTickGain = this.gain(ctx, 0.0001, master);
    clunkTickOsc.connect(clunkTickFilter);
    clunkTickFilter.connect(clunkTickGain);
    this.clunkTickOsc = clunkTickOsc;
    this.clunkTickGain = clunkTickGain;

    // Скрежет при невключении передачи (звучит, пока grindActive)
    const grindOsc = this.addOsc(ctx, 'sawtooth', 160);
    const grindFilter = ctx.createBiquadFilter();
    grindFilter.type = 'bandpass';
    grindFilter.frequency.value = 1100;
    grindFilter.Q.value = 1.8;
    const grindGain = this.gain(ctx, 0, master);
    grindOsc.connect(grindFilter);
    this.addNoise(ctx).connect(grindFilter);
    grindFilter.connect(grindGain);
    this.grindFilter = grindFilter;
    this.grindOsc = grindOsc;
    this.grindGain = grindGain;

    // Вой шестерён задней передачи
    const whineOsc = this.addOsc(ctx, 'sine', 200);
    const whineGain = this.gain(ctx, 0, master);
    whineOsc.connect(whineGain);
    this.whineOsc = whineOsc;
    this.whineGain = whineGain;

    // Шорох буксующего сцепления
    const clutchFilter = ctx.createBiquadFilter();
    clutchFilter.type = 'bandpass';
    clutchFilter.frequency.value = 700;
    clutchFilter.Q.value = 0.8;
    const clutchGain = this.gain(ctx, 0, master);
    this.addNoise(ctx).connect(clutchFilter);
    clutchFilter.connect(clutchGain);
    this.clutchFilter = clutchFilter;
    this.clutchGain = clutchGain;

    // ---------- 4. Движение ----------
    // Шум качения шин / дороги (низкий гул + верхний шелест асфальта)
    const roadFilter = ctx.createBiquadFilter();
    roadFilter.type = 'lowpass';
    roadFilter.frequency.value = 280;
    roadFilter.Q.value = 0.7;
    const roadGain = this.gain(ctx, 0, master);
    this.addNoise(ctx).connect(roadFilter);
    roadFilter.connect(roadGain);
    this.roadFilter = roadFilter;
    this.roadGain = roadGain;

    const roadHissFilter = ctx.createBiquadFilter();
    roadHissFilter.type = 'bandpass';
    roadHissFilter.frequency.value = 1350;
    roadHissFilter.Q.value = 0.65;
    const roadHissGain = this.gain(ctx, 0, master);
    this.addNoise(ctx).connect(roadHissFilter);
    roadHissFilter.connect(roadHissGain);
    this.roadHissFilter = roadHissFilter;
    this.roadHissGain = roadHissGain;

    // Визг / пробуксовка
    const tireFilter = ctx.createBiquadFilter();
    tireFilter.type = 'bandpass';
    tireFilter.frequency.value = 1150;
    tireFilter.Q.value = 5.5;
    const tireGain = this.gain(ctx, 0, master);
    this.addNoise(ctx).connect(tireFilter);
    tireFilter.connect(tireGain);
    this.tireFilter = tireFilter;
    this.tireGain = tireGain;

    // Шипение тормозных колодок
    const brakeFilter = ctx.createBiquadFilter();
    brakeFilter.type = 'bandpass';
    brakeFilter.frequency.value = 2400;
    brakeFilter.Q.value = 2.2;
    const brakeGain = this.gain(ctx, 0, master);
    this.addNoise(ctx).connect(brakeFilter);
    brakeFilter.connect(brakeGain);
    this.brakeGain = brakeGain;

    // Удар при столкновении (постоянные голоса, огибающая по событию)
    const thudOsc = this.addOsc(ctx, 'sine', 115);
    const thudGain = this.gain(ctx, 0.0001, master);
    thudOsc.connect(thudGain);
    const thudNoiseFilter = ctx.createBiquadFilter();
    thudNoiseFilter.type = 'lowpass';
    thudNoiseFilter.frequency.value = 520;
    const thudNoiseGain = this.gain(ctx, 0.0001, master);
    this.addNoise(ctx).connect(thudNoiseFilter);
    thudNoiseFilter.connect(thudNoiseGain);
    this.thudOsc = thudOsc;
    this.thudGain = thudGain;
    this.thudNoiseFilter = thudNoiseFilter;
    this.thudNoiseGain = thudNoiseGain;
  }

  public unlock() {
    this.ensureContext();
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : MASTER_GAIN, this.ctx.currentTime, 0.03);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private set(param: AudioParam | undefined, value: number, now: number, tc: number) {
    if (param && Number.isFinite(value)) param.setTargetAtTime(value, now, tc);
  }

  /** Короткий огибающий импульс на постоянном голосе: без создания узлов. */
  private envelope(param: AudioParam, now: number, peak: number, decay: number) {
    param.cancelScheduledValues(now);
    param.setValueAtTime(0.0001, now);
    param.linearRampToValueAtTime(Math.max(0.0001, peak), now + 0.004);
    param.exponentialRampToValueAtTime(0.0001, now + decay);
  }

  /** Щелчок включения передачи (низкий удар кулисы + тихий металлический фиксатор). */
  private playClunk(level: number, startHz: number, endHz: number, decay: number) {
    const ctx = this.ctx;
    if (!ctx || !this.clunkOsc || !this.clunkGain || this.muted) return;
    const now = ctx.currentTime;
    this.clunkOsc.frequency.cancelScheduledValues(now);
    this.clunkOsc.frequency.setValueAtTime(startHz, now);
    this.clunkOsc.frequency.exponentialRampToValueAtTime(endHz, now + decay * 0.9);
    this.envelope(this.clunkGain.gain, now, 0.17 * level, decay);
    if (this.clunkTickOsc && this.clunkTickGain && level >= 0.45) {
      this.clunkTickOsc.frequency.cancelScheduledValues(now);
      this.clunkTickOsc.frequency.setValueAtTime(640 + level * 220, now);
      this.clunkTickOsc.frequency.exponentialRampToValueAtTime(320, now + 0.032);
      this.envelope(this.clunkTickGain.gain, now, 0.045 * level, 0.036);
    }
  }

  private playCollisionThud(speedKmh: number) {
    const ctx = this.ctx;
    if (!ctx || !this.thudOsc || !this.thudGain || !this.thudNoiseGain || this.muted) return;
    const now = ctx.currentTime;
    const vol = Math.min(0.45, 0.14 + (speedKmh / 60) * 0.3);
    this.thudOsc.frequency.cancelScheduledValues(now);
    this.thudOsc.frequency.setValueAtTime(115, now);
    this.thudOsc.frequency.exponentialRampToValueAtTime(36, now + 0.16);
    this.envelope(this.thudGain.gain, now, vol, 0.18);
    this.envelope(this.thudNoiseGain.gain, now, vol * 0.7, 0.15);
  }

  /** Синхронизация детекторов событий, пока звук выключен/на паузе (чтобы не было «залпа» после). */
  private syncEvents(drive: DrivetrainTelemetry | null, phys: CarPhysicsTelemetry | null) {
    if (drive) {
      this.prevGear = drive.gear;
      this.prevIgnition = drive.ignition;
      this.clutchDown = drive.clutchPedal > 0.5;
    }
    if (phys) {
      this.prevCollided = phys.collided;
      this.prevSpeedMs = Math.abs(phys.speedKmh) / 3.6;
      this.decelS = 0;
    }
  }

  public update(dt: number, state: PrioraAudioUpdate) {
    if (!this.ctx || !this.initialized) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, MAX_DT);

    if (ctx.state !== 'running' && ctx.state !== 'closed') {
      this.resumeCooldown -= dt;
      if (this.resumeCooldown <= 0) {
        this.resumeCooldown = 1.5;
        void ctx.resume().catch(() => {});
      }
    }

    if (state.paused || this.muted || !state.drivetrain || !state.physics) {
      this.syncEvents(state.drivetrain, state.physics);
      this.set(this.engineBus?.gain, 0, now, 0.04);
      this.set(this.crankGain?.gain, 0, now, 0.03);
      this.set(this.tireGain?.gain, 0, now, 0.04);
      this.set(this.roadGain?.gain, 0, now, 0.05);
      this.set(this.roadHissGain?.gain, 0, now, 0.05);
      this.set(this.brakeGain?.gain, 0, now, 0.04);
      this.set(this.grindGain?.gain, 0, now, 0.03);
      this.set(this.whineGain?.gain, 0, now, 0.04);
      this.set(this.clutchGain?.gain, 0, now, 0.04);
      return;
    }

    const drive = state.drivetrain;
    const phys = state.physics;
    const eng = PRIORA_PHYSICS.engine;
    const speed = Math.abs(phys.speedKmh);

    // ---------- 1. Двигатель ----------
    const rpm = Math.max(0, drive.rpm);
    const running = drive.ignition === 'running' && rpm > 80;
    const rpmNorm = clamp(rpm / eng.fuelCutRpm, 0, 1.05);
    const throttle = clamp(phys.throttle, 0, 1);

    // Сглаженная нагрузка: быстрый набор, более медленный сброс
    this.loadS += (throttle - this.loadS) * lerpK(dt, throttle > this.loadS ? 0.07 : 0.22);
    const load = this.loadS;
    const aboveIdle = clamp((rpm - eng.idleRpm) / 1200, 0, 1);
    // Торможение двигателем: газ отпущен, обороты выше холостых, сцепление замкнуто, передача включена
    const coupled = drive.gear !== 'N' ? clamp(drive.clutchEngagement, 0, 1) : 0;
    const coast = aboveIdle * (1 - load) * coupled;

    const firingHz = Math.max(10, rpm / 30); // 2 вспышки на оборот
    this.set(this.oscFund?.frequency, firingHz, now, 0.02);
    this.set(this.oscHarm2?.frequency, firingHz * 2, now, 0.02);
    this.set(this.oscHarm3?.frequency, firingHz * 3, now, 0.02);
    this.set(this.oscHarm4?.frequency, firingHz * 4, now, 0.02);
    this.set(this.oscSub?.frequency, firingHz * 0.5, now, 0.02);

    const cutoff = (165 + rpmNorm * 820 + load * 780) * (1 - 0.26 * coast);
    this.set(this.toneFilter?.frequency, cutoff, now, 0.03);
    this.set(this.toneFilter?.Q, 1.3 + load * 1.15, now, 0.05);
    this.set(this.bodyMidFilter?.frequency, 360 + rpmNorm * 240, now, 0.06);
    this.set(this.exhaustDrive?.gain, 0.72 + load * 0.75 + rpmNorm * 0.28, now, 0.04);
    this.set(this.gSub?.gain, 0.34 + coast * 0.24, now, 0.06);
    this.set(this.gGrowl?.gain, load * rpmNorm * 0.34 + coast * 0.08, now, 0.05);
    this.set(this.gBark?.gain, (0.04 + load * 0.2) * Math.max(0, rpmNorm - 0.28), now, 0.05);

    const engineVol = running
      ? (0.082 + rpmNorm * 0.145 + load * 0.145) * (1 - 0.2 * coast)
      : rpm > 60
        ? 0.028
        : 0;
    this.set(this.engineBus?.gain, engineVol, now, 0.03);

    this.set(this.intakeFilter?.frequency, 380 + rpmNorm * 1600, now, 0.04);
    this.set(this.intakeGain?.gain, running ? 0.012 + load * rpmNorm * 0.095 : 0, now, 0.04);

    // Холостой ход: заметная неравномерность и «плавание»; на сбросе газа выше 2200 — мягкое «подхлопывание» выхлопа
    const decelBurble = coast > 0.25 && rpm > 2200 ? 0.09 * coast : 0;
    const lopeDepth = running
      ? 0.02 + 0.13 * (1 - aboveIdle) + decelBurble + (drive.lugging ? 0.28 : 0)
      : 0;
    this.set(this.lopeLfo?.frequency, Math.max(4, rpm / 60), now, 0.05);
    this.set(this.lopeDepth?.gain, lopeDepth, now, 0.06);
    this.set(this.detuneDepth?.gain, running ? 3 + 13 * (1 - aboveIdle) : 0, now, 0.1);

    // Ограничитель: ритмичная отсечка зажигания, пока физика держит fuelCut
    const limiting = running && drive.fuelCut ? 0.42 : 0;
    this.set(this.cutGain?.gain, 1 - limiting, now, 0.01);
    this.set(this.cutDepth?.gain, limiting, now, 0.01);

    // ---------- 2. Стартер ----------
    if (this.crankOsc && this.crankGain) {
      if (drive.ignition === 'crank') {
        this.crankPhase += dt * 6.5 * Math.PI * 2;
        const pulse = 0.55 + 0.45 * Math.sin(this.crankPhase);
        this.set(this.crankOsc.frequency, 78 + pulse * 26, now, 0.015);
        this.set(this.crankGain.gain, 0.14 * pulse, now, 0.015);
      } else {
        this.crankPhase = 0;
        this.set(this.crankGain.gain, 0, now, 0.02);
      }
    }

    // ---------- 3. Трансмиссия ----------
    // Щелчок только если передача в телеметрии действительно сменилась.
    if (drive.gear !== this.prevGear) {
      const neutralInvolved = drive.gear === 'N' || this.prevGear === 'N';
      if (drive.gear === 'R') this.playClunk(1.15, 120, 48, 0.11);
      else if (neutralInvolved) this.playClunk(0.6, 130, 60, 0.07);
      else this.playClunk(1, 140, 58, 0.085);
      this.prevGear = drive.gear;
    }

    // Педаль сцепления: тихий механический щелчок при полном нажатии/отпускании (с гистерезисом)
    if (!this.clutchDown && drive.clutchPedal > 0.85) {
      this.clutchDown = true;
      this.playClunk(0.3, 210, 110, 0.05);
    } else if (this.clutchDown && drive.clutchPedal < 0.15) {
      this.clutchDown = false;
      this.playClunk(0.22, 180, 95, 0.05);
    }

    // Скрежет при невключившейся передаче
    this.set(this.grindGain?.gain, drive.grindActive ? 0.13 : 0, now, 0.02);
    this.set(this.grindOsc?.frequency, 120 + rpm * 0.04, now, 0.03);
    this.set(this.grindFilter?.frequency, 900 + rpmNorm * 900, now, 0.05);

    // Вой задней передачи (прямозубая пара): высота от оборотов входного вала КПП
    const reverseWhine =
      drive.gear === 'R' && drive.clutchEngagement > 0.2 && speed > 0.8
        ? 0.035 * clamp(speed / 15, 0, 1)
        : 0;
    this.set(
      this.whineOsc?.frequency,
      clamp((Math.abs(drive.gearboxInputRpm) / 60) * REVERSE_WHINE_TEETH, 60, 900),
      now,
      0.04,
    );
    this.set(this.whineGain?.gain, reverseWhine, now, 0.06);

    // Шорох буксующего сцепления (только при реальной передаче момента)
    const clutchSlipAmt = drive.clutchSlipping
      ? clamp(Math.abs(drive.clutchSlipRpm) / 3000, 0, 1) *
        clamp(Math.abs(drive.clutchTorqueNm) / 60, 0, 1)
      : 0;
    this.set(this.clutchGain?.gain, clutchSlipAmt * 0.05, now, 0.05);
    this.set(this.clutchFilter?.frequency, 500 + rpmNorm * 900, now, 0.06);

    // Остановка двигателя (глохнет)
    if (drive.ignition === 'stalled' && this.prevIgnition === 'running') {
      this.playClunk(0.9, 95, 40, 0.14);
    }
    this.prevIgnition = drive.ignition;

    // ---------- 4. Движение ----------
    if (phys.collided && !this.prevCollided && phys.speedKmh > 4) {
      this.playCollisionThud(phys.speedKmh);
    }
    this.prevCollided = phys.collided;

    // Шум качения: низкий гул дороги + высокочастотный шелест шин по асфальту
    const roadVol = speed > 1 ? Math.min(0.13, Math.pow(speed / 100, 0.8) * 0.11) : 0;
    this.set(this.roadGain?.gain, roadVol, now, 0.08);
    this.set(this.roadFilter?.frequency, 240 + speed * 6.5, now, 0.1);
    const hissVol = speed > 12 ? Math.min(0.055, ((speed - 12) / 110) * 0.055) : 0;
    this.set(this.roadHissGain?.gain, hissVol, now, 0.09);
    this.set(this.roadHissFilter?.frequency, 1100 + speed * 9, now, 0.1);

    // Визг / пробуксовка
    if (this.tireGain && this.tireFilter) {
      let maxLong = 0;
      let maxLat = 0;
      for (let i = 0; i < 4; i++) {
        const longS = Math.min(1, Math.abs(phys.slipRatio[i]));
        const latS = Math.abs(phys.slipAngleDeg[i]) / 22;
        const lockedS = phys.wheelLocked[i] && speed > 6 ? 0.6 : 0;
        maxLong = Math.max(maxLong, longS, lockedS);
        maxLat = Math.max(maxLat, latS);
      }
      // Пробуксовка с места слышна и на малой скорости, но только при заметной подаче газа
      const spinGate = throttle > 0.45 ? clamp(0.4 + speed / 15, 0, 1) : 0;
      const speedGate = speed > 6 ? Math.min(1, (speed - 6) / 18) : 0;
      const squeal = Math.max(
        Math.max(0, maxLat - 0.28) * speedGate,
        Math.max(0, maxLong - 0.28) * Math.max(speedGate, spinGate),
      );
      const latDom = maxLat / (maxLat + maxLong + 0.001);
      this.set(this.tireFilter.frequency, 900 + Math.min(700, speed * 5) + latDom * 350, now, 0.04);
      this.set(this.tireFilter.Q, 4 + latDom * 4, now, 0.06);
      this.set(this.tireGain.gain, Math.min(0.22, squeal * 0.26), now, 0.03);
    }

    // Шипение тормозов: тормоз в телеметрию кузова не входит, поэтому берём
    // сглаженное замедление (≈0.3 g и выше) при отпущенном газе.
    const vMs = speed / 3.6;
    const decel = dt > 0 ? (this.prevSpeedMs - vMs) / dt : 0;
    this.prevSpeedMs = vMs;
    this.decelS += (decel - this.decelS) * lerpK(Math.max(dt, 0.001), 0.15);
    const brakeAmt =
      throttle < 0.05 ? clamp((this.decelS - 3) / 4, 0, 1) * clamp(speed / 8, 0, 1) : 0;
    this.set(this.brakeGain?.gain, brakeAmt * 0.06, now, 0.06);
  }

  public dispose() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        // Уже остановлен
      }
    }
    this.sources = [];
    try {
      this.masterGain?.disconnect();
      if (this.ctx && this.ctx.state !== 'closed') {
        void this.ctx.close();
      }
    } catch {
      // Ignore cleanup errors
    }
    this.ctx = null;
    this.masterGain = null;
    this.noiseBuffer = null;
    this.initialized = false;
  }
}
