import * as THREE from 'three';

// Dial textures are drawn once. Only the two needles change transform in flight.
function face(tach: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.translate(128, 128);
  ctx.fillStyle = '#0a1116';
  ctx.beginPath();
  ctx.arc(0, 0, 128, 0, 2 * Math.PI);
  ctx.fill();
  ctx.strokeStyle = '#6b777d';
  ctx.lineWidth = 7;
  ctx.stroke();
  const marks = tach ? 8 : 11;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 17px sans-serif';
  for (let i = 0; i <= marks * 5; i++) {
    const a = (i / (marks * 5) - 0.5) * Math.PI * 1.5;
    const x = Math.sin(a),
      y = -Math.cos(a);
    const main = i % 5 === 0;
    ctx.fillStyle = ctx.strokeStyle = tach && i >= 31 ? '#ff5337' : '#d5fff2';
    ctx.lineWidth = main ? 5 : 2;
    ctx.beginPath();
    ctx.moveTo(x * 116, y * 116);
    ctx.lineTo(x * (main ? 94 : 104), y * (main ? 94 : 104));
    ctx.stroke();
    if (main) ctx.fillText(String((i / 5) * (tach ? 1 : 20)), x * 77, y * 77);
  }
  ctx.fillStyle = '#b9e8d5';
  ctx.font = '15px sans-serif';
  ctx.fillText(tach ? '×1000' : 'km/h', 0, 48);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({map, toneMapped: false});
}

export function createInstruments() {
  const panel = new THREE.Group();
  panel.name = 'PrioraInstruments';
  panel.visible = false;
  const disc = new THREE.CircleGeometry(0.051, 48);
  const pointer = new THREE.PlaneGeometry(0.0036, 0.05).translate(0, 0.019, 0.0016);
  const red = new THREE.MeshBasicMaterial({color: 0xff4a22, toneMapped: false});
  function gauge(x: number, tach: boolean) {
    const dial = new THREE.Mesh(disc, face(tach));
    dial.position.set(x, 0.888, 0.362);
    dial.rotation.set(0.195, Math.PI, 0, 'XYZ');
    const needle = new THREE.Mesh(pointer, red);
    dial.add(needle);
    panel.add(dial);
    return {needle, face: dial.material};
  }
  const rev = gauge(0.395, true),
    speed = gauge(0.237, false);
  const sweep = Math.PI * 1.5;
  return {
    panel,
    update(rpm: number, kmh: number) {
      rev.needle.rotation.z = sweep * (0.5 - THREE.MathUtils.clamp(rpm / 8000, 0, 1));
      speed.needle.rotation.z = sweep * (0.5 - THREE.MathUtils.clamp(kmh / 220, 0, 1));
      const brightness = rpm > 0 ? 1 : 0.46;
      rev.face.color.setScalar(brightness);
      speed.face.color.setScalar(brightness);
    },
  };
}
