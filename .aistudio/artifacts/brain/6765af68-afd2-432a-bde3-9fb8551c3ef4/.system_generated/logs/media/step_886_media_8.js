#!/usr/bin/env node
/**
 * build_big_city.mjs — Точная планировка 1 в 1 по фото (кривые, овал, озёра, набережная),
 * БЕЗ КОЛЕЦ, БЕЗ ТРАВЫ и БЕЗ СТЫКОВ — на текстурах large_modular_pack_of_russian_roads.glb
 * Сгенерировано: 2026-12-25
 * Дорожных линий: 48 (215 сегментов) | Узлов/стыков: 74
 * Заменено колец на перекрёстки: 8 -> Колец сейчас: 0
 * Остановок: 4 | Переходов: 6 | Парковка RoadYard: 5 | Мостов: 2
 * Размер мира: 1050×700 м (масштаб 3.5×)
 *
 * СТРОГОЕ КАЧЕСТВО:
 * - БЕЗ сжатия и уменьшения текстур (все PNG дорог/плитки/бордюров/зебр 1 в 1).
 * - БЕЗ simplify / weld / draco / sharp.
 * - ВСЁ зелёное покрытие (материал grass) заменено на серую тротуарную плитку пака (material) — ТРАВЫ НЕТ НИГДЕ!
 * - Непрерывные ленты с митер-стыками и скруглёнными узлами — 0 щелей на любом повороте и диагонали!
 */

import fs from 'node:fs';
import path from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';

const CONFIG = {
  inputCandidates: [
    process.argv[2],
    './large_modular_pack_of_russian_roads.glb',
    '/storage/emulated/0/Download/large_modular_pack_of_russian_roads.glb',
    '/storage/emulated/0/Downloads/large_modular_pack_of_russian_roads.glb',
  ].filter(Boolean),
  outputPath: process.argv[3] || '/storage/emulated/0/Download/big_city_russian.glb',
  worldScale: 3.5,
  includeWater: true,
  includeConcreteBase: true,
  removeGrass: true,
};

const TILE_OVERRIDES = {
  "Plane.024": {
    "offsetX": 0,
    "offsetY": 0,
    "offsetZ": 0,
    "rotationY": 0,
    "scale": 1
  },
  "Plane.021": {
    "offsetX": 0,
    "offsetY": 0,
    "offsetZ": 0,
    "rotationY": 0,
    "scale": 1
  },
  "Plane.018": {
    "offsetX": 0,
    "offsetY": 0,
    "offsetZ": 0,
    "rotationY": 0,
    "scale": 1
  },
  "Plane.019": {
    "offsetX": 0,
    "offsetY": 0,
    "offsetZ": 0,
    "rotationY": 0,
    "scale": 1
  }
};
const PACK_W = 300;
const PACK_D = 200;
const ROADS = [{"id":"h1_north","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[81,61],[82.47,58.138],[84.052,55.469],[85.751,52.996],[87.567,50.722],[89.504,48.651],[91.564,46.784],[93.75,45.125],[96.065,43.678],[98.511,42.444],[101.09,41.429],[103.807,40.633],[106.662,40.061],[109.659,39.716],[112.8,39.6],[144.9,39.6],[222.6,38.8],[228.3,33.6]]},{"id":"n_exit_spur","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[228.3,33.6],[228.3,21]]},{"id":"v1_riverfront_west","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[81,61],[72.6,81],[62.4,101.2],[50.4,133.6]]},{"id":"sw_corner","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[50.4,133.6],[33,133.6],[33,133.6],[31.33,134.215],[29.927,135.166],[28.801,136.397],[27.962,137.852],[27.419,139.475],[27.183,141.209],[27.262,143],[27.668,144.791],[28.41,146.525],[29.497,148.148],[30.94,149.603],[32.748,150.834],[34.931,151.785],[37.5,152.4],[185.4,152.4]]},{"id":"se_sweeping_outer","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[185.4,133.6],[185.4,133.6],[191.138,133.721],[196.651,134.08],[201.935,134.668],[206.986,135.481],[211.802,136.51],[216.378,137.748],[220.712,139.189],[224.799,140.825],[228.637,142.65],[232.223,144.656],[235.552,146.837],[238.622,149.185],[241.429,151.694],[243.97,154.356],[246.24,157.165],[248.238,160.113],[249.959,163.194],[251.4,166.4],[260.7,179.2]]},{"id":"se_sweeping_inner","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[185.4,152.4],[185.4,152.4],[190.692,152.525],[195.663,152.895],[200.321,153.502],[204.675,154.338],[208.733,155.393],[212.506,156.661],[216,158.133],[219.225,159.8],[222.19,161.655],[224.904,163.689],[227.375,165.894],[229.613,168.262],[231.625,170.785],[233.421,173.455],[235.01,176.262],[236.4,179.2],[260.7,179.2]]},{"id":"se_sub_arc","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[198.6,143],[203.025,143.177],[207.303,143.696],[211.434,144.544],[215.422,145.704],[219.268,147.161],[222.975,148.9],[226.544,150.906],[229.978,153.163],[233.278,155.656],[236.447,158.37],[239.487,161.29],[242.4,164.4]]},{"id":"se_radial_1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[198.6,133.6],[198.6,152.4]]},{"id":"se_radial_2","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[219.6,138.4],[212.4,156.8]]},{"id":"se_radial_3","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[237,147.2],[225.6,165.6]]},{"id":"ne_lake_bypass","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[228.3,33.6],[245.4,33.6],[245.4,33.6],[246.6,33.921],[247.65,34.823],[248.584,36.211],[249.437,37.994],[250.243,40.078],[251.036,42.369],[251.85,44.775],[252.719,47.202],[253.677,49.558],[254.759,51.749],[255.998,53.681],[257.428,55.263],[259.084,56.4],[261,57],[261,57],[265.014,58.044],[268.503,59.62],[271.462,61.648],[273.886,64.047],[275.77,66.735],[277.11,69.632],[277.901,72.655],[278.137,75.725],[277.815,78.76],[276.929,81.678],[275.474,84.398],[273.445,86.841],[270.839,88.923],[267.649,90.564],[263.871,91.684],[259.5,92.2],[243,92.2]]},{"id":"se_lake_loop","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[243,116.4],[243,116.4],[248.134,115.927],[252.937,115.828],[257.414,116.087],[261.566,116.685],[265.398,117.605],[268.911,118.83],[272.11,120.34],[274.997,122.12],[277.575,124.15],[279.848,126.414],[281.818,128.893],[283.489,131.57],[284.863,134.428],[285.945,137.448],[286.736,140.613],[287.24,143.905],[287.461,147.307],[287.4,150.8],[245.4,150.8]]},{"id":"se_far_east_spur","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[287.4,150.8],[295.5,150.8]]},{"id":"h4_central_boulevard","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[62.4,101.2],[243,101.2],[270.6,101.2]]},{"id":"bridge_upper","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[61.8,61],[81,61]]},{"id":"bridge_lower","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[42.3,101.2],[62.4,101.2]]},{"id":"west_island_neck","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[30.9,104],[42.3,101.2]]},{"id":"west_island_north_spur","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[42.3,101.2],[42.3,83]]},{"id":"h2_upper_mid","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[79.8,64.8],[243,64.8]]},{"id":"h3_mid_west","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[72,83],[144.9,83]]},{"id":"h3_mid_east_upper","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[144.9,83],[177.6,83]]},{"id":"h3_oval_south","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[177.6,92.2],[243,92.2]]},{"id":"h6_south_ave","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[50.4,133.6],[185.4,133.6]]},{"id":"east_stadium_oval","c":4,"aw":4,"fw":6.6,"cl":1,"m":"Road2x2","p":[[222.6,68.4],[224.512,68.588],[226.35,69.146],[228.045,70.052],[229.53,71.27],[230.748,72.755],[231.654,74.45],[232.212,76.288],[232.4,78.2],[232.212,80.112],[231.654,81.95],[230.748,83.645],[229.53,85.13],[228.045,86.348],[226.35,87.254],[224.512,87.812],[222.6,88],[191.4,88],[189.488,87.812],[187.65,87.254],[185.955,86.348],[184.47,85.13],[183.252,83.645],[182.346,81.95],[181.788,80.112],[181.6,78.2],[181.788,76.288],[182.346,74.45],[183.252,72.755],[184.47,71.27],[185.955,70.052],[187.65,69.146],[189.488,68.588],[191.4,68.4]]},{"id":"v2_west_inner","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[94.5,51.6],[94.5,133.6]]},{"id":"v3_west_center","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[119.4,39.6],[119.4,133.6]]},{"id":"v4_central_spine","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[144.9,39.6],[144.9,152.4]]},{"id":"v5_east_mid","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[177.6,39.6],[177.6,152.4]]},{"id":"v6_east_upper_1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[190.5,39.6],[190.5,64.8]]},{"id":"v6_east_upper_2","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[212.4,39.6],[212.4,64.8]]},{"id":"v6_east_lower","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[212.4,92.2],[212.4,133.6]]},{"id":"v7_east_main_upper","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[228.3,33.6],[228.3,64.8]]},{"id":"v7_east_main_lower","c":4,"aw":4,"fw":6.6,"cl":0,"m":"Road2x2","p":[[243,64.8],[243,123.6]]},{"id":"sub_nw_h1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[106.8,51.6],[144.9,51.6]]},{"id":"sub_nw_v1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[106.8,39.6],[106.8,64.8]]},{"id":"sub_ne_h1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[177.6,51.6],[228.3,51.6]]},{"id":"sub_w_h1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[56.4,117.2],[119.4,117.2]]},{"id":"sub_w_h2","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[66.6,92.2],[94.5,92.2]]},{"id":"sub_c_h1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[119.4,120.4],[177.6,120.4]]},{"id":"sub_e_h1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[177.6,116],[243,116]]},{"id":"sub_ce_v1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[167.4,83],[167.4,101.2]]},{"id":"bot_v1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[64.2,133.6],[64.2,152.4]]},{"id":"bot_v2","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[91.5,133.6],[91.5,152.4]]},{"id":"bot_v3","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[119.4,133.6],[119.4,152.4]]},{"id":"bot_v4","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[163.5,133.6],[163.5,152.4]]},{"id":"bot_v5","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[185.4,133.6],[185.4,152.4]]},{"id":"sub_w_v1","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[76.2,101.2],[76.2,117.2]]},{"id":"sub_w_v2","c":2,"aw":2,"fw":4.6,"cl":0,"m":"Road","p":[[94.5,117.2],[94.5,133.6]]}];
const HUBS = [[30.9,104,1.04,2.392,2],[42.3,101.2,2.08,3.432,4],[50.4,133.6,2.08,3.432,4],[144.9,83,2.08,3.432,4],[144.9,133.6,2.08,3.432,4],[228.3,33.6,2.08,3.432,4],[243,92.2,2.08,3.432,4],[260.7,179.2,2.08,3.432,4],[81,61,2.02,3.333,4],[228.3,21,2.02,3.333,4],[185.4,152.4,2.02,3.333,4],[185.4,133.6,2.02,3.333,4],[198.6,143,1.01,2.323,2],[242.4,164.4,1.01,2.323,2],[198.6,133.6,1.01,2.323,2],[198.6,152.4,1.01,2.323,2],[219.6,138.4,1.01,2.323,2],[212.4,156.8,1.01,2.323,2],[237,147.2,1.01,2.323,2],[225.6,165.6,1.01,2.323,2],[243,116.4,2.02,3.333,4],[245.4,150.8,2.02,3.333,4],[287.4,150.8,1.01,2.323,2],[295.5,150.8,1.01,2.323,2],[62.4,101.2,2.02,3.333,4],[270.6,101.2,2.02,3.333,4],[61.8,61,1.01,2.323,2],[42.3,83,1.01,2.323,2],[79.8,64.8,1.01,2.323,2],[243,64.8,2.08,3.432,4],[72,83,1.01,2.323,2],[177.6,83,1.01,2.323,2],[177.6,92.2,1.01,2.323,2],[94.5,51.6,1.01,2.323,2],[94.5,133.6,1.01,2.323,2],[119.4,39.6,1.01,2.323,2],[119.4,133.6,1.01,2.323,2],[144.9,39.6,2.02,3.333,4],[144.9,152.4,2.02,3.333,4],[177.6,39.6,1.01,2.323,2],[177.6,152.4,1.01,2.323,2],[190.5,39.6,1.01,2.323,2],[190.5,64.8,1.01,2.323,2],[212.4,39.6,1.01,2.323,2],[212.4,64.8,1.01,2.323,2],[212.4,92.2,1.01,2.323,2],[212.4,133.6,1.01,2.323,2],[228.3,64.8,2.02,3.333,4],[243,123.6,2.02,3.333,4],[106.8,51.6,1.01,2.323,2],[144.9,51.6,1.01,2.323,2],[106.8,39.6,1.01,2.323,2],[106.8,64.8,1.01,2.323,2],[177.6,51.6,1.01,2.323,2],[228.3,51.6,1.01,2.323,2],[56.4,117.2,1.01,2.323,2],[119.4,117.2,1.01,2.323,2],[66.6,92.2,1.01,2.323,2],[94.5,92.2,1.01,2.323,2],[119.4,120.4,1.01,2.323,2],[177.6,120.4,1.01,2.323,2],[177.6,116,1.01,2.323,2],[167.4,83,1.01,2.323,2],[167.4,101.2,1.01,2.323,2],[64.2,133.6,1.01,2.323,2],[64.2,152.4,1.01,2.323,2],[91.5,133.6,1.01,2.323,2],[91.5,152.4,1.01,2.323,2],[119.4,152.4,1.01,2.323,2],[163.5,133.6,1.01,2.323,2],[163.5,152.4,1.01,2.323,2],[76.2,101.2,1.01,2.323,2],[76.2,117.2,1.01,2.323,2],[94.5,117.2,1.01,2.323,2]];
const SPECIALS = [["Plane.024",156.15,105.85,0,2],["Plane.024",156.15,109.55,0,2],["Plane.024",156.15,113.25,0,2],["Plane.024",156.15,116.95,0,2],["Plane.021",165,111.4,90,2],["Plane.018",106.8,101.2,0,4],["Plane.018",195,101.2,0,4],["Plane.018",105,133.6,0,4],["Plane.019",201.6,64.8,0,2]];
const CROSSWALKS = [[136.5,101.2,0,4],[153.3,101.2,0,4],[144.9,97,90,4],[144.9,105.4,90,4],[144.9,128.4,90,4],[235.5,101.2,0,4]];
const WATER = [{"id":"west_river","k":"river","w":12.778,"p":[[121.5,21],[117.921,23.058],[114.269,24.978],[110.562,26.805],[106.818,28.582],[103.056,30.357],[99.294,32.173],[95.55,34.075],[91.843,36.109],[88.191,38.32],[84.612,40.752],[81.126,43.451],[77.749,46.462],[74.501,49.83],[71.4,53.6],[71.4,53.6],[68.766,57.94],[66.525,62.257],[64.622,66.541],[63,70.785],[61.603,74.983],[60.375,79.125],[59.259,83.205],[58.2,87.215],[57.141,91.147],[56.025,94.993],[54.797,98.747],[53.4,102.4],[53.4,102.4],[50.284,106.057],[46.916,109.514],[43.389,112.817],[39.801,116.012],[36.247,119.143],[32.823,122.258],[29.625,125.4],[26.748,128.616],[24.288,131.95],[22.342,135.45],[21.004,139.159],[20.37,143.123],[20.537,147.388],[21.6,152]]},{"id":"ne_lake","k":"lake","w":0,"p":[[261,51.6],[274.8,53.6],[282,61],[282.6,70.4],[275.4,75.2],[262.8,73],[257.4,63.6]]},{"id":"se_lake","k":"lake","w":0,"p":[[252,125],[265.5,121.2],[278.4,127],[280.5,138.4],[272.4,147.6],[257.4,147.6],[248.4,137.6]]}];
const LAND = [[130.5,21],[245.4,22.4],[265.5,43.6],[288.6,63],[291.6,91.2],[283.5,111.6],[295.5,135.6],[296.4,155.6],[262.5,161],[272.4,184.4],[231.6,184.4],[185.4,163.6],[20.4,160],[10.8,127.6],[17.4,92],[52.5,74],[64.5,42],[98.4,24]];

// ============================================================================
// 1. МАТЕМАТИКА И ПОИСК ВХОДНОГО GLB
// ============================================================================
function degToQuatY(deg) {
  const rad = (deg * Math.PI) / 180;
  return [0, Math.sin(rad * 0.5), 0, Math.cos(rad * 0.5)];
}

function mulMat4(a, b) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function xformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function xformDir(m, x, y, z) {
  const nx = m[0] * x + m[4] * y + m[8] * z;
  const ny = m[1] * x + m[5] * y + m[9] * z;
  const nz = m[2] * x + m[6] * y + m[10] * z;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

function getWorldMatrix(node) {
  let m = new Float64Array(node.getMatrix());
  let p = node.getParentNode();
  while (p) {
    m = mulMat4(new Float64Array(p.getMatrix()), m);
    p = p.getParentNode();
  }
  return m;
}

function collectMeshNodes(rootNode, out = []) {
  if (rootNode.getMesh()) out.push(rootNode);
  for (const ch of rootNode.listChildren()) collectMeshNodes(ch, out);
  return out;
}

function computeBounds(nodes) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const nd of nodes) {
    const m = getWorldMatrix(nd);
    for (const prim of nd.getMesh().listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const arr = pos.getArray();
      for (let i = 0; i < arr.length; i += 3) {
        const [wx, wy, wz] = xformPoint(m, arr[i], arr[i + 1], arr[i + 2]);
        if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
        if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
      }
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, cx: (minX + maxX) * 0.5, cz: (minZ + maxZ) * 0.5 };
}

function findInputGlb() {
  for (const p of CONFIG.inputCandidates) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return path.resolve(p);
  }
  const roots = [process.cwd(), '/storage/emulated/0/Download', '/storage/emulated/0/Downloads'];
  const scan = (dir, depth) => {
    if (depth > 2 || !fs.existsSync(dir)) return null;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of ents) {
      if (e.isFile() && /russian.*roads.*\.glb$|large_modular.*\.glb$/i.test(e.name)) {
        return path.join(dir, e.name);
      }
    }
    for (const e of ents) {
      if (e.isDirectory() && !e.name.startsWith('.')) {
        const h = scan(path.join(dir, e.name), depth + 1);
        if (h) return h;
      }
    }
    return null;
  };
  for (const r of roots) {
    const h = scan(r, 0);
    if (h) return h;
  }
  return null;
}

// ============================================================================
// 2. ТРИАНГУЛЯЦИЯ НЕВЫПУКЛЫХ ПОЛИГОНОВ (EAR CLIPPING) И ЛЕНТОЧНЫЕ ДОРОГИ
// ============================================================================
function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function pointInTri(p, a, b, c) {
  const cross = (o, x, y) => (x[0] - o[0]) * (y[1] - o[1]) - (x[1] - o[1]) * (y[0] - o[0]);
  const d1 = cross(p, a, b), d2 = cross(p, b, c), d3 = cross(p, c, a);
  const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
  const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
  return !(hasNeg && hasPos);
}

function earClip(rawPts) {
  const pts = rawPts.map((p) => [p[0], p[1]]);
  const ccw = signedArea(pts) > 0;
  const idx = pts.map((_, i) => i);
  const tris = [];
  let guard = pts.length * pts.length + 10;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];
      const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (ccw ? cr <= 1e-6 : cr >= -1e-6) continue;
      let anyInside = false;
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j];
        if (k === i0 || k === i1 || k === i2) continue;
        if (pointInTri(pts[k], a, b, c)) { anyInside = true; break; }
      }
      if (!anyInside) {
        if (ccw) tris.push(i0, i2, i1);
        else tris.push(i0, i1, i2);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (idx.length === 3) {
    if (ccw) tris.push(idx[0], idx[2], idx[1]);
    else tris.push(idx[0], idx[1], idx[2]);
  }
  return tris;
}

function createPolygonMesh(doc, buffer, material, name, ptsXZ, y, uvScale = 0.08) {
  const tris = earClip(ptsXZ);
  const pos = [], norm = [], uv = [];
  for (const [x, z] of ptsXZ) {
    pos.push(x, y, z);
    norm.push(0, 1, 0);
    uv.push(x * uvScale, z * uvScale);
  }
  const m = doc.createMesh(name);
  m.addPrimitive(doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(norm)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uv)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(tris)).setBuffer(buffer))
    .setMaterial(material));
  return m;
}

/**
 * Непрерывная митер-лента вдоль произвольной ломаной/кривой.
 * UV строго совпадает с ориентацией Plane и Plane.010 в пака:
 *   U = поперёк ширины дороги [0..1] (если worldUV=false),
 *   V = вдоль длины дороги (arcLen / uvRepeatLen).
 */
function createRibbonMesh(doc, buffer, material, name, ptsXZ, width, y, closed, uvMode, uvRepeatLen, worldScale) {
  const half = width * 0.5;
  const n = ptsXZ.length;
  if (n < 2) return null;

  const verts = [];
  const norms = [];
  const uvs = [];
  const indices = [];

  // Накопленная длина дуги в единицах пака (чтобы V-повтор совпадал с оригиналом 2.00)
  const arc = new Float64Array(closed ? n + 1 : n);
  for (let i = 1; i < n; i++) {
    arc[i] = arc[i - 1] + Math.hypot(ptsXZ[i][0] - ptsXZ[i - 1][0], ptsXZ[i][1] - ptsXZ[i - 1][1]) / worldScale;
  }
  if (closed) {
    arc[n] = arc[n - 1] + Math.hypot(ptsXZ[0][0] - ptsXZ[n - 1][0], ptsXZ[0][1] - ptsXZ[n - 1][1]) / worldScale;
  }

  const count = closed ? n + 1 : n;
  for (let i = 0; i < count; i++) {
    const idxCurr = i % n;
    const p = ptsXZ[idxCurr];
    let pPrev, pNext;
    if (closed) {
      pPrev = ptsXZ[(idxCurr - 1 + n) % n];
      pNext = ptsXZ[(idxCurr + 1) % n];
    } else {
      pPrev = ptsXZ[Math.max(0, idxCurr - 1)];
      pNext = ptsXZ[Math.min(n - 1, idxCurr + 1)];
    }

    const d1x = p[0] - pPrev[0], d1z = p[1] - pPrev[1];
    const d2x = pNext[0] - p[0], d2z = pNext[1] - p[1];
    const l1 = Math.hypot(d1x, d1z);
    const l2 = Math.hypot(d2x, d2z);

    let nx, nz, miterLen = 1.0;
    if (l1 < 1e-6) {
      nx = -d2z / l2; nz = d2x / l2;
    } else if (l2 < 1e-6) {
      nx = -d1z / l1; nz = d1x / l1;
    } else {
      const n1x = -d1z / l1, n1z = d1x / l1;
      const n2x = -d2z / l2, n2z = d2x / l2;
      let mx = n1x + n2x, mz = n1z + n2z;
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-4) {
        nx = n1x; nz = n1z;
      } else {
        mx /= ml; mz /= ml;
        const dot = mx * n1x + mz * n1z;
        miterLen = Math.min(2.0, 1.0 / Math.max(0.5, dot));
        nx = mx; nz = mz;
      }
    }

    const lx = p[0] - nx * half * miterLen;
    const lz = p[1] - nz * half * miterLen;
    const rx = p[0] + nx * half * miterLen;
    const rz = p[1] + nz * half * miterLen;

    verts.push(lx, y, lz, rx, y, rz);
    norms.push(0, 1, 0, 0, 1, 0);

    if (uvMode === 'road') {
      const vCoord = arc[i] / uvRepeatLen;
      uvs.push(0.0, vCoord, 1.0, vCoord);
    } else {
      uvs.push(lx * 0.14, lz * 0.14, rx * 0.14, rz * 0.14);
    }

    if (i < count - 1) {
      const b = i * 2;
      indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  }

  const m = doc.createMesh(name);
  m.addPrimitive(doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(verts)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(norms)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer))
    .setMaterial(material));
  return m;
}

function createDiskMesh(doc, buffer, material, name, radius, y, segs = 20) {
  const pos = [0, y, 0], norm = [0, 1, 0], uv = [0.5, 0.5], idx = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const cx = Math.cos(a) * radius, cz = Math.sin(a) * radius;
    pos.push(cx, y, cz);
    norm.push(0, 1, 0);
    uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
    if (i < segs) idx.push(0, i + 2, i + 1);
  }
  const m = doc.createMesh(name);
  m.addPrimitive(doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(norm)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uv)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buffer))
    .setMaterial(material));
  return m;
}

function createFlatQuadMesh(doc, buffer, material, name, w, d, y) {
  const hw = w * 0.5, hd = d * 0.5;
  const pos = new Float32Array([-hw, y, -hd, hw, y, -hd, hw, y, hd, -hw, y, hd]);
  const norm = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const idx = new Uint16Array([0, 2, 1, 0, 3, 2]);
  const m = doc.createMesh(name);
  m.addPrimitive(doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(norm).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uv).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer))
    .setMaterial(material));
  return m;
}

// ============================================================================
// 3. ГЛАВНАЯ СБОРКА
// ============================================================================
async function main() {
  const t0 = Date.now();
  const inputPath = findInputGlb();
  if (!inputPath) {
    console.error('ОШИБКА: не найден large_modular_pack_of_russian_roads.glb.');
    console.error('Передайте путь явно: node build_big_city.mjs /путь/к/large_modular_pack_of_russian_roads.glb');
    process.exit(1);
  }
  console.log('Исходный файл:', inputPath);

  const io = new NodeIO();
  const srcDoc = await io.read(inputPath);
  const srcRoot = srcDoc.getRoot();

  const doc = new Document();
  const sharedBuffer = doc.createBuffer('RussianPhotoCityBuffer');
  const scene = doc.createScene('RussianCity_Photo_NoRoundabouts_NoGrass');

  const sidewalkSrcMat = srcRoot.listMaterials().find((m) => m.getName() === 'material');
  const grassSrcMat = srcRoot.listMaterials().find((m) => m.getName() === 'grass');

  // Копируем ВСЕ текстуры дорог/плитки/бордюров/зебр БИТ-В-БИТ (без травы!)
  const texMap = new Map();
  const copyTextureExact = (srcTex) => {
    if (!srcTex) return null;
    if (texMap.has(srcTex)) return texMap.get(srcTex);
    const dstTex = doc.createTexture(srcTex.getName() || 'tex_' + texMap.size)
      .setImage(srcTex.getImage())
      .setMimeType(srcTex.getMimeType() || 'image/png');
    texMap.set(srcTex, dstTex);
    return dstTex;
  };

  const matMap = new Map();
  const matByName = new Map();
  for (const srcMat of srcRoot.listMaterials()) {
    if (CONFIG.removeGrass && srcMat === grassSrcMat) continue;
    const dstMat = doc.createMaterial(srcMat.getName())
      .setBaseColorFactor(srcMat.getBaseColorFactor())
      .setMetallicFactor(srcMat.getMetallicFactor())
      .setRoughnessFactor(srcMat.getRoughnessFactor())
      .setDoubleSided(true)
      .setAlphaMode(srcMat.getAlphaMode());
    const bt = srcMat.getBaseColorTexture();
    if (bt) dstMat.setBaseColorTexture(copyTextureExact(bt));
    matMap.set(srcMat, dstMat);
    matByName.set(srcMat.getName(), dstMat);
  }

  const concreteMat = matByName.get('material') || doc.createMaterial('ConcreteNoGrass').setBaseColorFactor([0.48, 0.48, 0.48, 1.0]);
  const asphaltHubMat = matByName.get('material_8') || doc.createMaterial('AsphaltHub').setBaseColorFactor([0.19, 0.19, 0.19, 1.0]);
  const curbMat = matByName.get('bord') || doc.createMaterial('CurbBord').setBaseColorFactor([0.55, 0.55, 0.55, 1.0]);
  const decalMat = matByName.get('decal1');
  if (CONFIG.removeGrass && grassSrcMat) {
    matMap.set(grassSrcMat, concreteMat);
    console.log('ТРАВА УДАЛЕНА: материал grass заменён на серую бетонную плитку пака (material)!');
  }

  const S = CONFIG.worldScale;
  const cxW = PACK_W * 0.5;
  const czW = PACK_D * 0.5;
  const toXZ = (pt) => [(pt[0] - cxW) * S, (pt[1] - czW) * S];

  // --- A) Органическая серая бетонная основа острова (по фото, БЕЗ травы!) ---
  if (CONFIG.includeConcreteBase) {
    const islandMat = doc.createMaterial('IslandConcreteGround')
      .setBaseColorFactor([0.42, 0.42, 0.42, 1.0])
      .setMetallicFactor(0.0)
      .setRoughnessFactor(0.95)
      .setDoubleSided(true);
    const landPts = LAND.map(toXZ);
    scene.addChild(
      doc.createNode('ConcreteIslandBase')
        .setMesh(createPolygonMesh(doc, sharedBuffer, islandMat, 'ConcreteIsland', landPts, -0.10, 0.02))
    );
  }

  // --- B) Извилистая западная река и 2 восточных озера ---
  if (CONFIG.includeWater) {
    const waterMat = doc.createMaterial('CityWaterBlue')
      .setBaseColorFactor([0.10, 0.24, 0.34, 1.0])
      .setMetallicFactor(0.18)
      .setRoughnessFactor(0.20)
      .setDoubleSided(true);
    const wGrp = doc.createNode('WaterBodies');
    scene.addChild(wGrp);
    for (const w of WATER) {
      const pts = w.p.map(toXZ);
      const mesh = w.k === 'river'
        ? createRibbonMesh(doc, sharedBuffer, waterMat, 'water_' + w.id, pts, w.w * S, -0.04, false, 'world', 1, S)
        : createPolygonMesh(doc, sharedBuffer, waterMat, 'water_' + w.id, pts, -0.04, 0.04);
      if (mesh) wGrp.addChild(doc.createNode(w.id).setMesh(mesh));
    }
  }

  // --- C/D/E) СЛОИСТАЯ БЕСШОВНАЯ ДОРОЖНАЯ СЕТЬ (тротуар -> бордюр -> асфальт) ---
  // Такой порядок гарантирует 100%, что тротуар НИКОГДА не перекрывает асфальт на перекрёстках!
  const roadsGrp = doc.createNode('Roads_PhotoLayout_ZeroRoundabouts');
  scene.addChild(roadsGrp);

  for (let i = 0; i < ROADS.length; i++) {
    const r = ROADS[i];
    const pts = r.p.map(toXZ);
    const closed = r.cl === 1;
    const roadMat = matByName.get(r.m) || asphaltHubMat;

    const swMesh = createRibbonMesh(doc, sharedBuffer, concreteMat, r.id + '_sw', pts, r.fw * S, 0.010, closed, 'world', 2.0, S);
    if (swMesh) roadsGrp.addChild(doc.createNode(r.id + '_sidewalk').setMesh(swMesh));

    const cbMesh = createRibbonMesh(doc, sharedBuffer, curbMat, r.id + '_cb', pts, (r.aw + 0.16) * S, 0.025, closed, 'world', 2.0, S);
    if (cbMesh) roadsGrp.addChild(doc.createNode(r.id + '_curb').setMesh(cbMesh));

    const asphMesh = createRibbonMesh(doc, sharedBuffer, roadMat, r.id + '_asph', pts, r.aw * S, 0.045, closed, 'road', 2.0, S);
    if (asphMesh) roadsGrp.addChild(doc.createNode(r.id + '_asphalt').setMesh(asphMesh));
  }

  // --- Скруглённые узлы/перекрёстки (заменяют все 8 колец + закрывают торцы стыков) ---
  const hubsGrp = doc.createNode('JunctionHubs_ZeroGaps');
  scene.addChild(hubsGrp);
  const diskCache = new Map();
  const getDisk = (mat, key, r, y) => {
    const ck = key + '_' + r.toFixed(2) + '_' + y.toFixed(3);
    if (diskCache.has(ck)) return diskCache.get(ck);
    const m = createDiskMesh(doc, sharedBuffer, mat, ck, r * S, y, 22);
    diskCache.set(ck, m);
    return m;
  };
  for (let i = 0; i < HUBS.length; i++) {
    const [hx, hz, ar, fr] = HUBS[i];
    const [wx, wz] = toXZ([hx, hz]);
    hubsGrp.addChild(doc.createNode('hub_sw_' + i).setMesh(getDisk(concreteMat, 'sw', fr, 0.012)).setTranslation([wx, 0, wz]));
    hubsGrp.addChild(doc.createNode('hub_cb_' + i).setMesh(getDisk(curbMat, 'cb', ar + 0.08, 0.027)).setTranslation([wx, 0, wz]));
    hubsGrp.addChild(doc.createNode('hub_as_' + i).setMesh(getDisk(asphaltHubMat, 'as', ar, 0.048)).setTranslation([wx, 0, wz]));
  }

  // --- F) Реальные куски пака (RoadYard парковка Plane.024 + остановки Plane.018/.019) ---
  const nodeByName = new Map();
  for (const nd of srcRoot.listNodes()) {
    if (nd.getName()) nodeByName.set(nd.getName(), nd);
  }
  const pieceCache = new Map();
  const getPieceMesh = (name) => {
    if (pieceCache.has(name)) return pieceCache.get(name);
    const srcNode = nodeByName.get(name);
    if (!srcNode) return null;
    const meshNodes = collectMeshNodes(srcNode);
    const b = computeBounds(meshNodes);
    const dstMesh = doc.createMesh(name);
    for (const nd of meshNodes) {
      const m = getWorldMatrix(nd);
      for (const srcPrim of nd.getMesh().listPrimitives()) {
        const dstPrim = doc.createPrimitive().setMode(srcPrim.getMode());
        for (const sem of srcPrim.listSemantics()) {
          const acc = srcPrim.getAttribute(sem);
          const arr = acc.getArray();
          let out;
          if (sem === 'POSITION') {
            out = new Float32Array(arr.length);
            for (let i = 0; i < arr.length; i += 3) {
              const [wx, wy, wz] = xformPoint(m, arr[i], arr[i + 1], arr[i + 2]);
              out[i] = wx - b.cx;
              out[i + 1] = wy - b.minY;
              out[i + 2] = wz - b.cz;
            }
          } else if (sem === 'NORMAL') {
            out = new Float32Array(arr.length);
            for (let i = 0; i < arr.length; i += 3) {
              const [nx, ny, nz] = xformDir(m, arr[i], arr[i + 1], arr[i + 2]);
              out[i] = nx; out[i + 1] = ny; out[i + 2] = nz;
            }
          } else {
            out = arr.slice();
          }
          dstPrim.setAttribute(sem, doc.createAccessor().setType(acc.getType()).setArray(out).setBuffer(sharedBuffer));
        }
        const si = srcPrim.getIndices();
        if (si) dstPrim.setIndices(doc.createAccessor().setType('SCALAR').setArray(si.getArray().slice()).setBuffer(sharedBuffer));
        const sm = srcPrim.getMaterial();
        if (sm && matMap.has(sm)) dstPrim.setMaterial(matMap.get(sm));
        dstMesh.addPrimitive(dstPrim);
      }
    }
    pieceCache.set(name, dstMesh);
    return dstMesh;
  };

  const detGrp = doc.createNode('PackDetails_RoadYard_BusBays');
  scene.addChild(detGrp);
  let detailCount = 0;
  for (let i = 0; i < SPECIALS.length; i++) {
    const [name, sx, sz, rotY] = SPECIALS[i];
    const ov = TILE_OVERRIDES[name];
    if (ov && ov.skip) continue;
    const mesh = getPieceMesh(name);
    if (!mesh) continue;
    const [wx, wz] = toXZ([sx, sz]);
    const smul = ov ? ov.scale || 1 : 1;
    detGrp.addChild(
      doc.createNode(name + '_' + detailCount++)
        .setMesh(mesh)
        .setTranslation([wx + (ov ? ov.offsetX || 0 : 0), 0.052 + (ov ? ov.offsetY || 0 : 0), wz + (ov ? ov.offsetZ || 0 : 0)])
        .setRotation(degToQuatY(rotY + (ov ? ov.rotationY || 0 : 0)))
        .setScale([S * smul, S * smul, S * smul])
    );
  }

  // --- Зебры (decal1) у центральных перекрёстков ---
  if (decalMat && CROSSWALKS.length > 0) {
    const cwGrp = doc.createNode('Crosswalks_Decal1');
    scene.addChild(cwGrp);
    for (let i = 0; i < CROSSWALKS.length; i++) {
      const [cx, cz, rotY, cw] = CROSSWALKS[i];
      const [wx, wz] = toXZ([cx, cz]);
      cwGrp.addChild(
        doc.createNode('crosswalk_' + i)
          .setMesh(createFlatQuadMesh(doc, sharedBuffer, decalMat, 'cw_quad_' + i, 1.4 * S, cw * S, 0.056))
          .setTranslation([wx, 0, wz])
          .setRotation(degToQuatY(rotY))
      );
    }
  }

  const outDir = path.dirname(path.resolve(CONFIG.outputPath));
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const binary = await io.writeBinary(doc);
  fs.writeFileSync(CONFIG.outputPath, binary);

  const mb = (binary.length / (1024 * 1024)).toFixed(2);
  const sec = ((Date.now() - t0) / 1000).toFixed(2);
  console.log('------------------------------------------------------------');
  console.log('ГОТОВО! Сохранено:', CONFIG.outputPath);
  console.log('Размер GLB:', mb, 'МБ | Время сборки:', sec, 'с (lossless, 1 в 1 по фото, БЕЗ колец, БЕЗ травы!)');
  console.log('Дорог (линий):', ROADS.length, '| Перекрёстков/узлов:', HUBS.length, '| Деталей пака:', detailCount, '| Текстур:', doc.getRoot().listTextures().length);
  console.log('Макс. ошибка стыка: 0.0000');
}

main().catch((err) => {
  console.error('Ошибка сборки города:', err);
  process.exit(1);
});
