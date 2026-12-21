export async function fetchBinaryChecked(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Не удалось загрузить ресурс ${url}: HTTP ${response.status}`);
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    throw new Error(`Ресурс ${url} не найден: сервер вернул HTML вместо бинарных данных`);
  }
  return response;
}

export async function fetchJsonChecked<T = unknown>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Не удалось загрузить ресурс ${url}: HTTP ${response.status}`);
  const text = await response.text();
  if (text.trimStart().startsWith('<')) {
    throw new Error(`Ресурс ${url} вернул HTML вместо JSON`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Некорректный JSON в ресурсе ${url}`);
  }
}

export function assertValidGlbBuffer(buffer: ArrayBuffer, source = 'GLB'): void {
  if (buffer.byteLength < 20) throw new Error(`${source}: GLB слишком короткий`);
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error(`${source}: неверная сигнатура GLB`);
  if (view.getUint32(4, true) !== 2) throw new Error(`${source}: поддерживается только GLB 2.0`);
  const declaredLength = view.getUint32(8, true);
  if (declaredLength > buffer.byteLength) throw new Error(`${source}: GLB обрезан (ожидалось ${declaredLength}, получено ${buffer.byteLength})`);
}

export function glbNeedsDraco(buffer: ArrayBuffer): boolean {
  try {
    assertValidGlbBuffer(buffer);
    const view = new DataView(buffer);
    let offset = 12;
    while (offset + 8 <= buffer.byteLength) {
      const length = view.getUint32(offset, true);
      const type = view.getUint32(offset + 4, true);
      offset += 8;
      if (length < 0 || offset + length > buffer.byteLength) return false;
      if (type === 0x4e4f534a) {
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, offset, length)).trim());
        return Boolean(json.extensionsUsed?.includes('KHR_draco_mesh_compression'));
      }
      offset += length;
    }
  } catch { return false; }
  return false;
}
