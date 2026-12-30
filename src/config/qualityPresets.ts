export type QualityPresetId = 'low' | 'medium' | 'high' | 'ultra';
export type PrioraLodTier = 'low' | 'medium' | 'high';

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  renderScale: number;
  maxDpr: number;
  antialias: boolean;
  shadows: boolean;
  shadowMapSize: number;
  drawDistance: number;
  prioraLod: PrioraLodTier;
  buildingDetail: boolean;
  treesEnabled: boolean;
  lampsEnabled: boolean;
  trafficMaxCount: number;
  targetFps: number;
}

export const QUALITY_PRESETS: Record<QualityPresetId, QualityPreset> = {
  low: {
    id: 'low',
    label: 'Низкий',
    renderScale: 0.78,
    maxDpr: 1.0,
    antialias: false,
    shadows: false,
    shadowMapSize: 512,
    drawDistance: 200,
    prioraLod: 'low',
    buildingDetail: false,
    treesEnabled: true,
    lampsEnabled: false,
    trafficMaxCount: 16,
    targetFps: 60,
  },
  medium: {
    id: 'medium',
    label: 'Средний',
    renderScale: 0.92,
    maxDpr: 1.15,
    antialias: false,
    shadows: false,
    shadowMapSize: 1024,
    drawDistance: 260,
    prioraLod: 'medium',
    buildingDetail: true,
    treesEnabled: true,
    lampsEnabled: true,
    trafficMaxCount: 32,
    targetFps: 60,
  },
  high: {
    id: 'high',
    label: 'Высокий',
    renderScale: 1.0,
    maxDpr: 1.35,
    antialias: true,
    shadows: true,
    shadowMapSize: 1024,
    drawDistance: 440,
    prioraLod: 'high',
    buildingDetail: true,
    treesEnabled: true,
    lampsEnabled: true,
    trafficMaxCount: 48,
    targetFps: 90,
  },
  ultra: {
    id: 'ultra',
    label: 'Ультра',
    renderScale: 1.0,
    maxDpr: 2.0,
    antialias: true,
    shadows: true,
    shadowMapSize: 2048,
    drawDistance: 850,
    prioraLod: 'high',
    buildingDetail: true,
    treesEnabled: true,
    lampsEnabled: true,
    trafficMaxCount: 64,
    targetFps: 120,
  },
};

export interface DeviceProfile {
  formFactor: 'phone' | 'tablet' | 'desktop';
  hasTouch: boolean;
  coarsePointer: boolean;
  isSoftwareGl: boolean;
  gpuRenderer: string;
  cores: number;
  memoryGb: number | null;
  recommendedPreset: QualityPresetId;
}

export function detectSoftwareWebGL(): {isSoftwareGl: boolean; gpuRenderer: string} {
  if (typeof document === 'undefined') {
    return {isSoftwareGl: false, gpuRenderer: 'node'};
  }
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  if (!gl) {
    return {isSoftwareGl: true, gpuRenderer: 'none'};
  }
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpuRenderer = String(gl.getParameter(param) || 'WebGL');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuRenderer);
  return {isSoftwareGl, gpuRenderer};
}

export function detectDeviceProfile(): DeviceProfile {
  if (typeof window === 'undefined') {
    return {
      formFactor: 'desktop',
      hasTouch: false,
      coarsePointer: false,
      isSoftwareGl: false,
      gpuRenderer: 'node',
      cores: 8,
      memoryGb: 8,
      recommendedPreset: 'medium',
    };
  }

  const {isSoftwareGl, gpuRenderer} = detectSoftwareWebGL();
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const hasTouch = coarsePointer || navigator.maxTouchPoints > 0;
  const minDim = Math.min(window.innerWidth, window.innerHeight);
  const maxDim = Math.max(window.innerWidth, window.innerHeight);

  let formFactor: 'phone' | 'tablet' | 'desktop' = 'desktop';
  if (hasTouch) {
    formFactor = maxDim >= 900 && minDim >= 560 ? 'tablet' : 'phone';
  }

  const cores = navigator.hardwareConcurrency || 4;
  const memoryGb = (navigator as Navigator & {deviceMemory?: number}).deviceMemory ?? null;

  let recommendedPreset: QualityPresetId = 'high';
  if (isSoftwareGl) {
    recommendedPreset = 'medium';
  } else if (formFactor === 'phone') {
    recommendedPreset = (memoryGb !== null && memoryGb <= 4) || cores <= 4 ? 'low' : 'medium';
  } else if (formFactor === 'tablet') {
    // Reference device: Lenovo Xiaoxin Pad Pro 12.7 (2025) targets 60+ FPS on medium preset
    recommendedPreset = 'medium';
  } else {
    recommendedPreset = cores >= 8 && (memoryGb === null || memoryGb >= 8) ? 'high' : 'medium';
  }

  return {
    formFactor,
    hasTouch,
    coarsePointer,
    isSoftwareGl,
    gpuRenderer,
    cores,
    memoryGb,
    recommendedPreset,
  };
}
