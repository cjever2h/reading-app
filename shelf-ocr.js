// 책장 사진 판독: PaddleOCR(PP-OCRv5 모바일) 모델을 브라우저에서 실행. 사진은 기기 밖으로 나가지 않아요.
const ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
const HF = 'https://huggingface.co/PaddlePaddle/';
const DET_URL = HF + 'PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx';
const REC_URL = HF + 'korean_PP-OCRv5_mobile_rec_onnx/resolve/main/inference.onnx';
const DICT_URL = HF + 'korean_PP-OCRv5_mobile_rec_onnx/resolve/main/inference.yml';
const MODEL_CACHE = 'ocr-models-v1';

let ready = null;

function loadOrt() {
  if (window.ort) return Promise.resolve(window.ort);
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = ORT_BASE + 'ort.wasm.min.js';
    s.onload = () => res(window.ort);
    s.onerror = () => rej(new Error('글자 인식 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'));
    document.head.appendChild(s);
  });
}

async function fetchCached(url) {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch { /* 캐시를 못 쓰는 환경 */ }
  const hit = cache && await cache.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error('인식 데이터를 내려받지 못했어요 (' + res.status + ')');
  if (cache) await cache.put(url, res.clone()).catch(() => {});
  return res.arrayBuffer();
}

function parseDict(yml) {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex(l => /^\s*character_dict:/.test(l));
  const chars = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s*- (.*)$/);
    if (!m) break;
    let v = m[1];
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/''/g, "'");
    else if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) { try { v = JSON.parse(v); } catch { v = v.slice(1, -1); } }
    chars.push(v);
  }
  return ['', ...chars, ' '];
}

function load(onProgress) {
  if (!ready) {
    ready = (async () => {
      onProgress('인식 준비 중… 처음 한 번은 약 30MB를 내려받아요.');
      const ort = await loadOrt();
      ort.env.wasm.wasmPaths = ORT_BASE;
      ort.env.wasm.numThreads = 1;
      const [det, rec, yml] = await Promise.all([fetchCached(DET_URL), fetchCached(REC_URL), fetchCached(DICT_URL)]);
      return {
        ort,
        det: await ort.InferenceSession.create(det),
        rec: await ort.InferenceSession.create(rec),
        dict: parseDict(new TextDecoder().decode(yml)),
      };
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

export function rotateCanvas(src, quarterTurns) {
  const t = ((quarterTurns % 4) + 4) % 4;
  const c = canvasOf(t % 2 ? src.height : src.width, t % 2 ? src.width : src.height);
  const x = c.getContext('2d');
  x.translate(c.width / 2, c.height / 2);
  x.rotate(t * Math.PI / 2);
  x.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

/** 캔버스 → [1,3,H,W] BGR 텐서 */
function toTensor(ort, canvas, mean, std) {
  const { width: w, height: h } = canvas;
  const px = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const out = new Float32Array(3 * w * h);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) out[c * w * h + i] = (px[i * 4 + 2 - c] / 255 - mean[c]) / std[c];
  }
  return new ort.Tensor('float32', out, [1, 3, h, w]);
}

/** 글자 줄 위치 찾기. 살짝 기울어진 줄도 기울기(angle)를 함께 구한다. */
async function detect(model, canvas, side = 1600) {
  const scale = Math.min(1, side / Math.max(canvas.width, canvas.height));
  const W = Math.max(32, Math.round(canvas.width * scale / 32) * 32);
  const H = Math.max(32, Math.round(canvas.height * scale / 32) * 32);
  const input = canvasOf(W, H);
  input.getContext('2d').drawImage(canvas, 0, 0, W, H);
  const tensor = toTensor(model.ort, input, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  const out = await model.det.run({ [model.det.inputNames[0]]: tensor });
  const prob = out[model.det.outputNames[0]].data;
  const seen = new Uint8Array(W * H), stack = new Int32Array(W * H), boxes = [];
  for (let start = 0; start < W * H; start++) {
    if (seen[start] || prob[start] <= 0.3) continue;
    let top = 0; stack[top++] = start; seen[start] = 1;
    const pts = [];
    let sum = 0;
    while (top) {
      const p = stack[--top]; pts.push(p); sum += prob[p];
      const x = p % W;
      for (const n of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) {
        if (n >= 0 && n < W * H && !seen[n] && prob[n] > 0.3) { seen[n] = 1; stack[top++] = n; }
      }
    }
    if (pts.length < 30 || sum / pts.length < 0.55) continue;
    let mx = 0, my = 0;
    for (const p of pts) { mx += p % W; my += Math.floor(p / W); }
    mx /= pts.length; my /= pts.length;
    let xx = 0, yy = 0, xy = 0;
    for (const p of pts) { const dx = p % W - mx, dy = Math.floor(p / W) - my; xx += dx * dx; yy += dy * dy; xy += dx * dy; }
    let angle = 0.5 * Math.atan2(2 * xy, xx - yy);
    if (Math.abs(angle) > 0.26) angle = 0; // 가로 줄만 기울기 보정 (±15도)
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const p of pts) {
      const dx = p % W - mx, dy = Math.floor(p / W) - my;
      const u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const bw = u1 - u0 + 1, bh = v1 - v0 + 1;
    if (bh < 4) continue;
    const grow = bw * bh * 1.6 / (2 * (bw + bh));
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    const sx = canvas.width / W, sy = canvas.height / H;
    boxes.push({
      cx: (mx + cu * cos - cv * sin) * sx, cy: (my + cu * sin + cv * cos) * sy,
      w: (bw + 2 * grow) * sx, h: (bh + 2 * grow) * sy, angle,
    });
  }
  return boxes;
}

async function recognizeBox(model, canvas, box) {
  const height = 48;
  const width = Math.max(16, Math.min(1600, Math.ceil(height * box.w / box.h)));
  const crop = canvasOf(width, height);
  const x = crop.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, width, height);
  x.imageSmoothingQuality = 'high';
  x.scale(width / box.w, height / box.h);
  x.translate(box.w / 2, box.h / 2);
  x.rotate(-box.angle);
  x.drawImage(canvas, -box.cx, -box.cy);
  const tensor = toTensor(model.ort, crop, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
  const out = await model.rec.run({ [model.rec.inputNames[0]]: tensor });
  const res = out[model.rec.outputNames[0]];
  const [, steps, classes] = res.dims;
  let text = '', total = 0, count = 0, last = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0, bv = res.data[t * classes];
    for (let c = 1; c < classes; c++) { const v = res.data[t * classes + c]; if (v > bv) { bv = v; best = c; } }
    if (best && best !== last) { text += model.dict[best] || ''; total += bv; count++; }
    last = best;
  }
  return { text: text.trim(), score: count ? total / count : 0 };
}

/**
 * 책장 사진 → 책등 글자 줄 목록(책 읽기 방향으로 돌린 좌표).
 * pos: 책이 놓인 순서를 나타내는 위치(사진 가운데 기준으로 기울기 보정), size: 글자 높이
 */
export async function readShelf(source, onProgress = () => {}) {
  const model = await load(onProgress);
  onProgress('책등 위치를 찾는 중이에요…');
  let canvas = source;
  let boxes = await detect(model, canvas);
  const area = list => list.reduce((sum, b) => sum + b.w * b.h, 0);
  const tall = area(boxes.filter(b => b.h > b.w * 1.5));
  const wide = area(boxes.filter(b => b.w > b.h * 1.5));
  if (tall > wide) { // 책이 세워져 있으면 왼쪽으로 90도 돌려서 다시 읽는다
    canvas = rotateCanvas(source, -1);
    boxes = await detect(model, canvas);
  }
  const lines = [];
  const targets = boxes.filter(b => b.w > b.h * 0.9).sort((a, b) => b.h * b.w - a.h * a.w).slice(0, 90);
  for (let i = 0; i < targets.length; i++) {
    onProgress(`책 제목을 읽는 중이에요… ${i + 1}/${targets.length}`);
    const r = await recognizeBox(model, canvas, targets[i]);
    if (r.score < 0.5 || !/[가-힣a-zA-Z]/.test(r.text)) continue;
    const b = targets[i];
    lines.push({
      text: r.text, score: r.score, x: b.cx, y: b.cy, w: b.w, size: b.h, angle: b.angle,
      pos: b.cy + (canvas.width / 2 - b.cx) * Math.tan(b.angle),
    });
    await new Promise(res => setTimeout(res, 0));
  }
  return { lines: lines.sort((a, b) => a.pos - b.pos), width: canvas.width, height: canvas.height, canvas };
}

/** 두 글자 줄 사이에 책과 책의 경계(색이 바뀌는 선)가 있는지 확인 */
function hasEdgeBetween(canvas, a, b) {
  const W = canvas.width, H = canvas.height;
  const x0 = Math.max(0, Math.floor(Math.min(a.x - a.w / 2, b.x - b.w / 2)));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(a.x + a.w / 2, b.x + b.w / 2)));
  const from = a.pos + a.size * 0.38, to = b.pos - b.size * 0.38;
  const lo = Math.min(from, to) - 5, hi = Math.max(from, to) + 5;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let hit = 0, total = 0;
  const step = Math.max(1, Math.floor((x1 - x0) / 60));
  for (let x = x0; x <= x1; x += step) {
    const shift = (x - W / 2) * Math.tan((a.angle + b.angle) / 2);
    const top = Math.max(0, Math.round(lo + shift)), bottom = Math.min(H - 1, Math.round(hi + shift));
    if (bottom - top < 4) continue;
    const px = ctx.getImageData(x, top, 1, bottom - top + 1).data;
    total++;
    for (let i = 0; i + 16 < px.length; i += 4) {
      if (Math.abs(px[i] - px[i + 16]) + Math.abs(px[i + 1] - px[i + 17]) + Math.abs(px[i + 2] - px[i + 18]) > 75) { hit++; break; }
    }
  }
  return total > 0 && hit / total > 0.7;
}

/** 글자 줄을 책 한 권 단위로 묶기 */
export function groupBooks({ lines, canvas }) {
  const groups = [];
  let last = null;
  for (const line of lines) {
    const group = groups[groups.length - 1];
    let same = false;
    if (group) {
      const gap = (line.pos - line.size / 2) - (last.pos + last.size / 2);
      same = gap < -0.35 * Math.min(line.size, last.size)
        || (gap < 0.7 * Math.max(line.size, last.size) && !hasEdgeBetween(canvas, last, line));
    }
    if (same) group.push(line); else groups.push([line]);
    if (!same || line.pos + line.size / 2 > last.pos + last.size / 2) last = line;
  }
  return groups;
}

// 한글은 자모로 풀어서 비교한다. 받침 하나를 잘못 읽어도 거의 같은 글자로 본다.
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[^\u1100-\u11ffa-z0-9]/g, '');
const contains = (needle, hay) => {
  const n = norm(needle);
  if (!n) return 0;
  if (n.length < 3) return hay.includes(n) ? 1 : 0;
  let found = 0;
  for (let i = 0; i < n.length - 2; i++) if (hay.includes(n.slice(i, i + 3))) found++;
  return found / (n.length - 2);
};
const letters = s => String(s || '').replace(/[^가-힣a-zA-Z0-9]/g, '').length;
const cleanLine = s => String(s || '').replace(/(^|\s)[ㄱ-ㅎㅏ-ㅣ](?=\s|$)/g, ' ').replace(/[|•·!♦◆✦]/g, ' ').replace(/\s+/g, ' ').trim();
const personName = s => cleanLine(s).replace(/\s*(지음|지은이|옮김|엮음|저)(\s.*)?$/, '');

function titleParts(group) {
  const useful = group.filter(l => !/(지음|옮김|엮음|에디션|기념)\s*$/.test(l.text) && letters(l.text) >= 2);
  const hangul = useful.filter(l => /[가-힣]{2}/.test(l.text));
  const pool = hangul.length ? hangul : useful;
  if (!pool.length) return null;
  const max = Math.max(...pool.map(l => l.size));
  const big = pool.filter(l => l.size >= max * 0.6).sort((a, b) => a.x - b.x);
  const bySize = [...pool].sort((a, b) => b.size * letters(b.text) - a.size * letters(a.text));
  return { pool, big, bySize, main: cleanLine(bySize[0].text), joined: big.map(l => cleanLine(l.text)).join(' ') };
}

/** 책 한 권의 글자 → 검색어 후보(앞에서부터 시도) */
export function titleQueries(group) {
  const parts = titleParts(group);
  if (!parts) return [];
  const { main, joined, bySize } = parts;
  const others = group.filter(l => cleanLine(l.text) !== main && /[가-힣]{2}/.test(l.text)).map(l => personName(l.text)).filter(t => letters(t) >= 2);
  const words = main.split(' ');
  const queries = [joined, main, ...others.slice(0, 2).map(o => main + ' ' + o), cleanLine(bySize[1]?.text || '')];
  if (words.length > 2) queries.push(words.slice(1).join(' '), words.slice(0, 2).join(' '), words.slice(-2).join(' '));
  queries.push(...others.slice(0, 3));
  if (main.length >= 4) queries.push(main.slice(1));
  return [...new Set(queries)].filter(q => letters(q) >= 2).slice(0, 12);
}

function scoreBook(book, all, parts) {
  const title = String(book.title || '');
  const main = title.split(/[:(（\[]/)[0];
  const whole = norm(title);
  let score = 0.45 * contains(main, all) + 0.35 * contains(parts.main, whole) + 0.1 * contains(parts.joined, whole);
  const author = String(book.author || '').split(/[,(]/)[0];
  if (letters(author) >= 2 && contains(author, all) >= 0.6) score += 0.25;
  if (book.publisher && contains(book.publisher, all) >= 0.7) score += 0.08;
  if (/큰글자|큰글씨|세트|오디오|워크북|필사/.test(title) && !/큰글|세트|워크북|필사/.test(parts.joined)) score -= 0.2;
  score -= Math.max(0, norm(main).length - all.length) * 0.01;
  return score;
}

/** 검색 함수로 서점 정보를 찾아 가장 맞는 책을 고른다. score 0.7 이상이면 믿을 만하다. */
export async function matchBook(group, search) {
  const parts = titleParts(group);
  if (!parts) return null;
  const all = norm(group.map(l => l.text).join(' '));
  const found = new Map();
  const top = () => Math.max(0, ...[...found.values()].map(x => x.score));
  let tried = 0;
  for (const query of titleQueries(group)) {
    let items = [];
    try { items = await search(query, tried < 2 ? 'Title' : 'Keyword'); } catch { /* 다음 검색어로 */ }
    tried++;
    for (const book of items) {
      const key = book.isbn13 || book.title + book.author;
      if (!found.has(key)) found.set(key, { book, score: scoreBook(book, all, parts) });
    }
    if (top() >= 0.98 || (tried >= 4 && top() >= 0.8)) break;
  }
  const ranked = [...found.values()].sort((a, b) => b.score - a.score);
  return { query: parts.joined, best: ranked[0] || null, results: ranked.slice(0, 5).map(x => x.book) };
}
