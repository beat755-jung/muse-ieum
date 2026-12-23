'use strict';
/*
 * 뮤즈 이음 – 악보 조각 분석 엔진
 *
 * 처리 단계
 *  1. 조각 이미지 → 회색조, 색 표시(녹색 점 등) 제거, 가장자리 UI 띠(검은 줄·건반 띠) 제거
 *  2. 기울기 보정(오선 기준)
 *  3. 오선(5줄) 검출 → 보표 → 시스템(대보표) 단위로 분할
 *  4. 시스템별 마디번호(네모 칸 숫자) OCR, 제목 유무, 마디 수(세로줄) 계산
 *  5. 중복 시스템 제거(같은 부분을 여러 번 캡처한 경우, 겹쳐 찍은 경우)
 *  6. 마디번호 + 캡처 순서로 최종 순서 결정, 누락 마디 경고
 *  7. 이웃 시스템에서 넘어온 잔여 표시 제거 후 잘라내기
 */
(function (global) {

  const MAX_W = 1600;
  const MAX_PIXELS = 2.6e6;

  const nextFrame = () => new Promise(r => setTimeout(r, 0));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const median = arr => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  // ---------------------------------------------------------------- 이미지 읽기
  async function decodeFile(file) {
    if (global.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* 아래 방식 사용 */ }
      try { return await createImageBitmap(file); } catch (e) { /* 아래 방식 사용 */ }
    }
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지를 읽을 수 없습니다: ' + file.name)); };
      img.src = url;
    });
  }

  function rasterize(src) {
    const sw = src.width, sh = src.height;
    const s = Math.min(1, MAX_W / sw, Math.sqrt(MAX_PIXELS / (sw * sh)));
    const w = Math.max(1, Math.round(sw * s)), h = Math.max(1, Math.round(sh * s));
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }

  // ---------------------------------------------------------------- 연결 요소
  // mask: Uint8Array(w*h), 사각 영역 [x0,x1)×[y0,y1) 안에서 4-연결 요소
  function components(mask, w, h, x0 = 0, y0 = 0, x1 = w, y1 = h) {
    const rw = x1 - x0, rh = y1 - y0;
    if (rw <= 0 || rh <= 0) return [];
    const seen = new Uint8Array(rw * rh);
    const out = [];
    const stack = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const li = (y - y0) * rw + (x - x0);
        if (seen[li] || !mask[y * w + x]) continue;
        seen[li] = 1;
        stack.push(x, y);
        const c = { minx: x, maxx: x, miny: y, maxy: y, area: 0 };
        while (stack.length) {
          const cy = stack.pop(), cx = stack.pop();
          c.area++;
          if (cx < c.minx) c.minx = cx; if (cx > c.maxx) c.maxx = cx;
          if (cy < c.miny) c.miny = cy; if (cy > c.maxy) c.maxy = cy;
          if (cx > x0) { const n = li2(cx - 1, cy); if (n >= 0) { stack.push(cx - 1, cy); } }
          if (cx < x1 - 1) { const n = li2(cx + 1, cy); if (n >= 0) { stack.push(cx + 1, cy); } }
          if (cy > y0) { const n = li2(cx, cy - 1); if (n >= 0) { stack.push(cx, cy - 1); } }
          if (cy < y1 - 1) { const n = li2(cx, cy + 1); if (n >= 0) { stack.push(cx, cy + 1); } }
        }
        c.w = c.maxx - c.minx + 1;
        c.h = c.maxy - c.miny + 1;
        out.push(c);
      }
    }
    return out;

    function li2(x, y) {
      const l = (y - y0) * rw + (x - x0);
      if (seen[l] || !mask[y * w + x]) return -1;
      seen[l] = 1;
      return l;
    }
  }

  // ---------------------------------------------------------------- 1. 정리
  function grayAndDecolor(id) {
    const { data, width: w, height: h } = id;
    const n = w * h;
    const g = new Uint8Array(n);
    const col = new Uint8Array(n);
    let colored = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = data[p], gr = data[p + 1], b = data[p + 2];
      const mx = r > gr ? (r > b ? r : b) : (gr > b ? gr : b);
      const mn = r < gr ? (r < b ? r : b) : (gr < b ? gr : b);
      g[i] = (r * 77 + gr * 150 + b * 29) >> 8;
      if (mx - mn > 55) { col[i] = 1; colored++; }
    }
    let removedMarks = 0;
    if (colored) {
      for (const bl of components(col, w, h)) {
        if (bl.area < 30) continue;
        const fill = bl.area / (bl.w * bl.h);
        const aspect = bl.w / bl.h;
        // 작고 둥근 점(화면 표시용 마커)만 테두리까지 지움. 그 밖의 색 표시는 색 픽셀만 지워
        // 아래에 있는 검은 음표·기호는 그대로 남김
        if (fill < 0.6 || fill > 0.92 || aspect < 0.75 || aspect > 1.33 || Math.max(bl.w, bl.h) > w * 0.06) continue;
        removedMarks++;
        const pad = Math.max(3, Math.round(Math.max(bl.w, bl.h) * 0.1));
        const cx = (bl.minx + bl.maxx) / 2, cy = (bl.miny + bl.maxy) / 2;
        const rx = bl.w / 2 + pad, ry = bl.h / 2 + pad;
        const ya = Math.max(0, Math.floor(cy - ry)), yb = Math.min(h - 1, Math.ceil(cy + ry));
        const xa = Math.max(0, Math.floor(cx - rx)), xb = Math.min(w - 1, Math.ceil(cx + rx));
        for (let y = ya; y <= yb; y++) {
          const dy = (y - cy) / ry;
          for (let x = xa; x <= xb; x++) {
            const dx = (x - cx) / rx;
            if (dx * dx + dy * dy <= 1) g[y * w + x] = 255;
          }
        }
      }
      for (let i = 0; i < n; i++) if (col[i]) g[i] = 255;
    }
    return { g, removedMarks };
  }

  // 화면 캡처의 UI 띠(가장자리에 붙은 꽉 찬 검은 줄, 건반 그림 등) 제거
  function clearEdgeBars(g, w, h) {
    const rowFrac = y => { let c = 0; const o = y * w; for (let x = 0; x < w; x++) if (g[o + x] < 180) c++; return c / w; };
    const colFrac = x => { let c = 0; for (let y = 0; y < h; y++) if (g[y * w + x] < 180) c++; return c / h; };
    const scan = (frac, len) => {
      const lim = Math.floor(len * 0.25);
      let i = 0;
      while (i < 4 && i < len && frac(i) < 0.02) i++;
      // 가장자리에서 시작하는 진한 구간, 그 안에 꽉 찬 줄(97% 이상)이 2줄 이상 있어야 UI 띠로 봄
      let end = -1, full = 0;
      for (let j = i; j < lim; j++) {
        const f = frac(j);
        if (f <= 0.45) break;
        if (f >= 0.97) full++;
        end = j;
      }
      // 맨 가장자리에 붙은 가로 전체(99%↑) 줄은 1줄이어도 UI 선으로 봄 (오선은 좌우 여백이 있어 해당 없음)
      const edgeLine = i === 0 && frac(0) >= 0.99;
      if (end < 0 || (full < 2 && !edgeLine)) return 0;
      return Math.min(len, end + 3);
    };
    const top = scan(y => rowFrac(y), h);
    const bottom = scan(y => rowFrac(h - 1 - y), h);
    const left = scan(x => colFrac(x), w);
    const right = scan(x => colFrac(w - 1 - x), w);
    for (let y = 0; y < top; y++) g.fill(255, y * w, y * w + w);
    for (let y = h - bottom; y < h; y++) g.fill(255, y * w, y * w + w);
    if (left || right) {
      for (let y = 0; y < h; y++) {
        if (left) g.fill(255, y * w, y * w + left);
        if (right) g.fill(255, y * w + w - right, y * w + w);
      }
    }
    return top + bottom + left + right > 0;
  }

  function otsu(g) {
    const hist = new Float64Array(256);
    for (let i = 0; i < g.length; i++) hist[g[i]]++;
    const total = g.length;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 160;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = t; }
    }
    return clamp(thr, 100, 200);
  }

  // ---------------------------------------------------------------- 2. 기울기
  function estimateSkew(g, w, h, thr) {
    const step = Math.max(1, Math.round(w / 700));
    const xs = [], ys = [];
    for (let y = 0; y < h; y += step) {
      const o = y * w;
      for (let x = 0; x < w; x += step) if (g[o + x] < thr) { xs.push(x); ys.push(y); }
    }
    if (xs.length < 300) return 0;
    const n = xs.length;
    const hist = new Float64Array(Math.ceil((h + w) / step) + 4);
    const off = w * 0.06 + 2;
    const score = deg => {
      const a = deg * Math.PI / 180, s = Math.sin(a), c = Math.cos(a);
      hist.fill(0);
      for (let i = 0; i < n; i++) {
        const yy = Math.round((ys[i] * c - xs[i] * s + off) / step);
        if (yy >= 0 && yy < hist.length) hist[yy]++;
      }
      let sc = 0;
      for (let i = 0; i < hist.length; i++) sc += hist[i] * hist[i];
      return sc;
    };
    let best = 0, bestS = score(0);
    for (let d = -3; d <= 3.0001; d += 0.2) { const s = score(d); if (s > bestS) { bestS = s; best = d; } }
    const c0 = best;
    for (let d = c0 - 0.2; d <= c0 + 0.2001; d += 0.02) { const s = score(d); if (s > bestS) { bestS = s; best = d; } }
    return Math.abs(best) < 0.08 ? 0 : best;
  }

  function rotateGray(g, w, h, deg) {
    const src = makeCanvas(w, h);
    const sctx = src.getContext('2d');
    const id = sctx.createImageData(w, h);
    for (let i = 0, p = 0; i < g.length; i++, p += 4) {
      id.data[p] = id.data[p + 1] = id.data[p + 2] = g[i]; id.data[p + 3] = 255;
    }
    sctx.putImageData(id, 0, 0);
    const dst = makeCanvas(w, h);
    const ctx = dst.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-deg * Math.PI / 180);
    ctx.drawImage(src, -w / 2, -h / 2);
    const out = ctx.getImageData(0, 0, w, h).data;
    const r = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < r.length; i++, p += 4) r[i] = out[p];
    return r;
  }

  // ---------------------------------------------------------------- 3. 오선/시스템
  function findStaves(F) {
    const { g, w, h, thr } = F;
    const rowCnt = new Int32Array(h);
    let maxC = 0;
    for (let y = 0; y < h; y++) {
      let c = 0; const o = y * w;
      for (let x = 0; x < w; x++) if (g[o + x] < thr) c++;
      rowCnt[y] = c;
      if (c > maxC) maxC = c;
    }
    F.rowCnt = rowCnt;
    if (maxC / w < 0.2) return [];
    const t = Math.max(0.2 * w, 0.55 * maxC);
    const lines = [];
    for (let y = 0; y < h; y++) {
      if (rowCnt[y] >= t) {
        let y1 = y;
        while (y1 + 1 < h && rowCnt[y1 + 1] >= t) y1++;
        lines.push({ y0: y, y1, c: (y + y1) / 2, t: y1 - y + 1 });
        y = y1;
      }
    }
    const staves = [];
    let i = 0;
    while (i + 4 < lines.length) {
      const L = lines.slice(i, i + 5);
      const d = [];
      for (let k = 0; k < 4; k++) d.push(L[k + 1].c - L[k].c);
      const m = d.reduce((a, b) => a + b, 0) / 4;
      const ok = m >= 3 && m <= h / 4 &&
        d.every(v => Math.abs(v - m) <= Math.max(1.5, 0.2 * m)) &&
        L.every(l => l.t <= Math.max(3, 0.5 * m));
      if (ok) {
        staves.push({ lines: L.map(l => l.c), top: L[0].y0, bottom: L[4].y1, sp: m });
        i += 5;
      } else i++;
    }
    for (const s of staves) staffExtent(F, s);
    return staves;
  }

  function staffExtent(F, s) {
    const { g, w, h, thr } = F;
    const cnt = new Uint8Array(w);
    for (const ly of s.lines) {
      const yc = Math.round(ly);
      for (let x = 0; x < w; x++) {
        let ink = false;
        for (let dy = -1; dy <= 1 && !ink; dy++) {
          const y = yc + dy;
          if (y >= 0 && y < h && g[y * w + x] < thr) ink = true;
        }
        if (ink) cnt[x]++;
      }
    }
    const maxGap = Math.max(4, Math.round(s.sp * 2));
    let bestL = 0, bestR = -1, curL = -1, lastOn = -1e9;
    for (let x = 0; x < w; x++) {
      if (cnt[x] >= 3) {
        if (curL < 0 || x - lastOn > maxGap) curL = x;
        lastOn = x;
        if (lastOn - curL > bestR - bestL) { bestL = curL; bestR = lastOn; }
      }
    }
    s.left = bestL; s.right = bestR;
  }

  function columnCoverage(F, x, y0, y1, thr = F.thr) {
    const { g, w } = F;
    let c = 0;
    for (let y = y0; y <= y1; y++) {
      const o = y * w;
      if (g[o + x] < thr || (x + 1 < w && g[o + x + 1] < thr) || (x > 0 && g[o + x - 1] < thr)) c++;
    }
    return c / (y1 - y0 + 1);
  }

  function groupSystems(F, staves) {
    const systems = [];
    for (const s of staves) {
      const cur = systems[systems.length - 1];
      if (cur) {
        const a = cur[cur.length - 1];
        const sp = (a.sp + s.sp) / 2;
        let connected = false, best = 0;
        if (s.top - a.bottom < 12 * sp) {
          // 보표 왼쪽 끝 부근(중괄호/세로줄 자리)에 위 보표~아래 보표 사이 모든 줄에 잉크가 이어지는지
          const L = Math.min(a.left, s.left);
          const xa = Math.max(0, Math.round(L - 2.5 * sp)), xb = Math.min(F.w - 1, Math.round(L + 0.8 * sp));
          let rows = 0;
          for (let y = a.top; y <= s.bottom; y++) {
            const o = y * F.w;
            for (let x = xa; x <= xb; x++) if (F.g[o + x] < F.thr) { rows++; break; }
          }
          best = rows / (s.bottom - a.top + 1);
          connected = best >= 0.95;
        }
        (F.links = F.links || []).push({ a: [a.top, a.bottom, a.left, a.right], b: [s.top, s.bottom, s.left, s.right], best: +best.toFixed(3) });
        if (connected) { cur.push(s); continue; }
      }
      systems.push([s]);
    }
    return systems;
  }

  function countMeasures(F, S) {
    const { sp } = S;
    const x0 = S.staffLeft, x1 = S.staffRight;
    const multi = S.staves.length > 1;
    const lt = Math.min(235, F.thr + 35); // 가늘고 연한 세로줄도 잡도록
    const bars = [];
    for (let x = x0; x <= Math.min(F.w - 2, x1); x++) {
      let ok;
      if (multi) {
        // 대보표 전체를 잇는 세로줄, 또는 보표마다 같은 위치에 그어진 세로줄
        ok = columnCoverage(F, x, S.coreTop, S.coreBottom, lt) >= 0.8 ||
          S.staves.every(st => columnCoverage(F, x, st.top, st.bottom, lt) >= 0.95);
      }
      else {
        ok = columnCoverage(F, x, S.coreTop, S.coreBottom, lt) >= 0.98;
        if (ok) { // 기둥(stem) 배제: 좌우가 비어 있어야 함
          const d = Math.max(2, Math.round(sp * 0.7));
          const l = x - d >= 0 ? columnCoverage(F, x - d, S.coreTop, S.coreBottom, lt) : 0;
          const r = x + d < F.w - 1 ? columnCoverage(F, x + d, S.coreTop, S.coreBottom, lt) : 0;
          ok = l < 0.6 && r < 0.6;
        }
      }
      if (ok) {
        if (bars.length && x - bars[bars.length - 1].x1 <= Math.max(2, sp * 0.6)) bars[bars.length - 1].x1 = x;
        else bars.push({ x0: x, x1: x });
      }
    }
    const pos = bars.map(b => (b.x0 + b.x1) / 2).filter(x => x > x0 + 1.5 * sp);
    const pts = [x0, ...pos];
    let m = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i] - pts[i - 1] > 3 * sp) m++;
    if (x1 - pts[pts.length - 1] > 3 * sp) m++;
    return Math.max(1, m);
  }

  // 시스템 영역 안의 가로 띠(빈 줄로 구분되는 덩어리)
  function computeBands(F, S) {
    const { w, rowCnt } = F;
    const minInk = Math.max(2, Math.round(w * 0.0015));
    const gap = Math.max(3, Math.round(S.sp * 0.7));
    const bands = [];
    let cur = null, white = 0;
    for (let y = S.regTop; y <= S.regBottom; y++) {
      if (rowCnt[y] >= minInk) {
        if (cur && white < gap) cur.y1 = y;
        else { cur = { y0: y, y1: y }; bands.push(cur); }
        white = 0;
      } else white++;
    }
    for (const b of bands) {
      b.core = b.y1 >= S.coreTop && b.y0 <= S.coreBottom;
    }
    // 코어와 겹치는 띠를 하나로
    const core = bands.filter(b => b.core);
    if (core.length) {
      const merged = { y0: Math.min(...core.map(b => b.y0)), y1: Math.max(...core.map(b => b.y1)), core: true };
      const above = bands.filter(b => !b.core && b.y1 < merged.y0);
      const below = bands.filter(b => !b.core && b.y0 > merged.y1);
      S.bands = [...above, merged, ...below];
    } else {
      S.bands = bands.length ? bands : [{ y0: S.coreTop, y1: S.coreBottom, core: true }];
      S.bands.forEach(b => (b.core = true));
    }
    for (const b of S.bands) b.removed = false;
  }

  // 제목(큰 글씨, 가운데) 존재 여부
  function detectTitle(F, S) {
    const above = S.bands.filter(b => !b.core && !b.removed);
    const mask = new Uint8Array(F.w * F.h);
    for (const b of above) {
      const hgt = b.y1 - b.y0 + 1;
      if (hgt < 2.2 * S.sp || hgt > 10 * S.sp) continue;
      for (let y = b.y0; y <= b.y1; y++) for (let x = 0; x < F.w; x++) if (F.g[y * F.w + x] < F.thr) mask[y * F.w + x] = 1;
      const letters = components(mask, F.w, F.h, 0, b.y0, F.w, b.y1 + 1)
        .filter(c => c.h >= 2 * S.sp && c.h <= 8 * S.sp && c.w <= 2.5 * c.h && c.area > 0.15 * c.w * c.h);
      if (letters.length < 3) continue;
      const xa = Math.min(...letters.map(c => c.minx)), xb = Math.max(...letters.map(c => c.maxx));
      const width = xb - xa, center = (xa + xb) / 2;
      const sw = S.staffRight - S.staffLeft, staffMid = (S.staffLeft + S.staffRight) / 2;
      if (width > 0.2 * sw && Math.abs(center - staffMid) < 0.2 * sw) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- 4. 마디번호 후보 이미지
  function grayCropCanvas(F, x0, y0, x1, y1, scale, pad) {
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const src = makeCanvas(w, h);
    const sctx = src.getContext('2d');
    const id = sctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = F.g[(y + y0) * F.w + (x + x0)] < F.thr ? 0 : 255;
        const p = (y * w + x) * 4;
        id.data[p] = id.data[p + 1] = id.data[p + 2] = v; id.data[p + 3] = 255;
      }
    }
    sctx.putImageData(id, 0, 0);
    const out = makeCanvas(Math.round(w * scale) + pad * 2, Math.round(h * scale) + pad * 2);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, pad, pad, Math.round(w * scale), Math.round(h * scale));
    return out;
  }

  function measureNumberCrop(F, S) {
    const sp = S.sp;
    const top = S.staves[0].top;
    const x0 = clamp(Math.round(S.staffLeft - 2 * sp), 0, F.w - 1);
    const x1 = clamp(Math.round(S.staffLeft + 7 * sp), 0, F.w - 1);
    const y0 = clamp(Math.round(top - 5.5 * sp), S.regTop, F.h - 1);
    const y1 = clamp(Math.round(top - 0.3 * sp), 0, F.h - 1);
    if (y1 - y0 < sp || x1 - x0 < sp) return null;
    const mask = new Uint8Array(F.w * F.h);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (F.g[y * F.w + x] < F.thr) mask[y * F.w + x] = 1;
    const comps = components(mask, F.w, F.h, x0, y0, x1 + 1, y1 + 1).filter(c => c.area >= 3);
    // (1) 네모 칸
    let box = null;
    for (const c of comps) {
      if (c.w < 1.1 * sp || c.w > 6 * sp || c.h < 1.2 * sp || c.h > 4 * sp) continue;
      if (c.minx <= x0 || c.miny <= y0) continue; // 잘린 것 제외
      const dens = c.area / (c.w * c.h);
      if (dens > 0.5) continue;
      // 테두리 확인: 위/아래 줄이 대부분 채워져 있어야 함
      const rowFill = y => { let k = 0; for (let x = c.minx; x <= c.maxx; x++) if (mask[y * F.w + x]) k++; return k / c.w; };
      const t = Math.max(rowFill(c.miny), rowFill(c.miny + 1));
      const b = Math.max(rowFill(c.maxy), rowFill(c.maxy - 1));
      if (t < 0.7 || b < 0.7) continue;
      if (!box || c.minx < box.minx) box = c;
    }
    S.numDbg = { region: [x0, y0, x1, y1], box: box && [box.minx, box.miny, box.w, box.h], comps: comps.filter(c => c.area > 20).map(c => [c.minx, c.miny, c.w, c.h, c.area]) };
    let rect = null;
    if (box) {
      const inset = Math.max(2, Math.round(Math.min(box.w, box.h) * 0.14));
      const ix0 = box.minx + inset, ix1 = box.maxx - inset, iy0 = box.miny + inset, iy1 = box.maxy - inset;
      let a = { x0: 1e9, y0: 1e9, x1: -1, y1: -1 };
      for (let y = iy0; y <= iy1; y++) for (let x = ix0; x <= ix1; x++) if (mask[y * F.w + x]) {
        if (x < a.x0) a.x0 = x; if (x > a.x1) a.x1 = x; if (y < a.y0) a.y0 = y; if (y > a.y1) a.y1 = y;
      }
      if (a.x1 >= 0) rect = a;
    }
    // (2) 네모 없이 숫자만: 음자리표 위쪽의 숫자 크기 덩어리
    if (!rect) {
      const cand = comps.filter(c => c.h >= 0.9 * sp && c.h <= 3.2 * sp && c.w <= 2.6 * sp &&
        c.maxy < top - 0.2 * sp && c.minx < S.staffLeft + 4 * sp && c.minx > x0 && c.miny > y0);
      if (cand.length) {
        cand.sort((a, b) => a.minx - b.minx);
        const first = cand[0];
        const grp = [first];
        for (const c of cand.slice(1)) {
          const last = grp[grp.length - 1];
          if (c.minx - last.maxx < 0.8 * sp && Math.abs(c.maxy - first.maxy) < 0.5 * sp) grp.push(c);
        }
        rect = {
          x0: Math.min(...grp.map(c => c.minx)), x1: Math.max(...grp.map(c => c.maxx)),
          y0: Math.min(...grp.map(c => c.miny)), y1: Math.max(...grp.map(c => c.maxy)),
        };
      }
    }
    if (!rect) return null;
    if (!box) rect = stripBoxLines(mask, F.w, rect) || rect;
    const hgt = rect.y1 - rect.y0 + 1;
    if (hgt < 5) return null;
    const scale = clamp(46 / hgt, 1, 8);
    return { canvas: grayCropCanvas(F, rect.x0, rect.y0, rect.x1, rect.y1, scale, 24), boxed: !!box, rect };
  }

  // 네모 칸 테두리(양쪽 세로줄 + 위/아래 가로줄)가 섞여 있으면 지우고 숫자 범위만 반환
  function stripBoxLines(mask, W, r) {
    const w = r.x1 - r.x0 + 1, h = r.y1 - r.y0 + 1;
    if (w < 6 || h < 6) return null;
    const colRun = x => { let c = 0; for (let y = r.y0; y <= r.y1; y++) if (mask[y * W + x]) c++; return c / h; };
    const rowRun = y => { let c = 0; for (let x = r.x0; x <= r.x1; x++) if (mask[y * W + x]) c++; return c / w; };
    // 맨 가장자리 3px 안의 긴 줄만 테두리 후보
    let lx = r.x0, rx = r.x1, ty = r.y0, by = r.y1;
    let left = false, right = false, top = false, bottom = false;
    for (let x = r.x0; x <= Math.min(r.x1, r.x0 + 3); x++) if (colRun(x) >= 0.8) { left = true; lx = x + 2; }
    for (let x = r.x1; x >= Math.max(r.x0, r.x1 - 3); x--) if (colRun(x) >= 0.8) { right = true; rx = x - 2; }
    for (let y = r.y0; y <= Math.min(r.y1, r.y0 + 3); y++) if (rowRun(y) >= 0.7) { top = true; ty = y + 2; }
    for (let y = r.y1; y >= Math.max(r.y0, r.y1 - 3); y--) if (rowRun(y) >= 0.7) { bottom = true; by = y - 2; }
    if (!((left && right) || (top && bottom))) return null;
    const a = { x0: 1e9, y0: 1e9, x1: -1, y1: -1 };
    let n = 0;
    for (let y = ty; y <= by; y++) for (let x = lx; x <= rx; x++) {
      if (!mask[y * W + x]) continue;
      n++;
      if (x < a.x0) a.x0 = x; if (x > a.x1) a.x1 = x; if (y < a.y0) a.y0 = y; if (y > a.y1) a.y1 = y;
    }
    if (a.x1 < 0 || n < 8) return null;
    // 안쪽 숫자가 테두리와 떨어져 있어야 진짜 네모 칸 (예: "11" 의 두 세로획은 여기서 걸러짐)
    const ih = a.y1 - a.y0 + 1, iw = a.x1 - a.x0 + 1;
    if (left && right && !(top && bottom) && (ih > 0.9 * h || ih < 0.3 * h)) return null;
    if (top && bottom && !(left && right) && (iw > 0.9 * w || iw < 0.15 * w)) return null;
    return a;
  }

  // ---------------------------------------------------------------- 5. 비교용 밀도 지도
  function densityMap(F, ox, oy, x0, y0, x1, y1, cell) {
    // 원점 (ox,oy) 기준 셀 격자. [x0,x1)×[y0,y1) 범위(이미지 좌표)를 담음
    const c0 = Math.floor((x0 - ox) / cell), c1 = Math.ceil((x1 - ox) / cell);
    const r0 = Math.floor((y0 - oy) / cell), r1 = Math.ceil((y1 - oy) / cell);
    const cols = Math.max(1, c1 - c0), rows = Math.max(1, r1 - r0);
    const map = new Float32Array(cols * rows);
    const ya = clamp(Math.floor(y0), 0, F.h), yb = clamp(Math.ceil(y1), 0, F.h);
    const xa = clamp(Math.floor(x0), 0, F.w), xb = clamp(Math.ceil(x1), 0, F.w);
    for (let y = ya; y < yb; y++) {
      const r = Math.floor((y - oy) / cell) - r0;
      if (r < 0 || r >= rows) continue;
      const o = y * F.w;
      for (let x = xa; x < xb; x++) {
        if (F.g[o + x] < F.thr) {
          const c = Math.floor((x - ox) / cell) - c0;
          if (c >= 0 && c < cols) map[r * cols + c]++;
        }
      }
    }
    const norm = 1 / (cell * cell);
    for (let i = 0; i < map.length; i++) map[i] = Math.min(1, map[i] * norm);
    return { map, cols, rows, c0, r0 };
  }

  // 두 지도의 피어슨 상관 (A의 (c,r) ↔ B의 (c+dc, r+dr)), 겹침이 너무 작으면 -1
  function pearson(A, B, dc, dr, minOverlap) {
    const ca = Math.max(A.c0, B.c0 - dc), cb = Math.min(A.c0 + A.cols, B.c0 + B.cols - dc);
    const ra = Math.max(A.r0, B.r0 - dr), rb = Math.min(A.r0 + A.rows, B.r0 + B.rows - dr);
    const n = (cb - ca) * (rb - ra);
    if (cb <= ca || rb <= ra || n < minOverlap) return -1;
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let r = ra; r < rb; r++) {
      const ia = (r - A.r0) * A.cols - A.c0;
      const ib = (r + dr - B.r0) * B.cols - B.c0 + dc;
      for (let c = ca; c < cb; c++) {
        const a = A.map[ia + c], b = B.map[ib + c];
        sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
      }
    }
    const va = saa - sa * sa / n, vb = sbb - sb * sb / n;
    if (va <= 1e-6 || vb <= 1e-6) return -1;
    return (sab - sa * sb / n) / Math.sqrt(va * vb);
  }

  function signature(F, S) {
    const cell = S.sp / 4;
    return densityMap(F, S.staffLeft, S.coreTop,
      S.staffLeft - 2 * S.sp, Math.max(S.regTop, S.coreTop - 3 * S.sp),
      S.staffRight, Math.min(S.regBottom + 1, S.coreBottom + 3 * S.sp), cell);
  }

  function systemSimilarity(A, B) {
    if (A.noStaff !== B.noStaff) return 0;
    if (!A.noStaff) {
      if (A.staves.length !== B.staves.length) return 0;
      const ha = (A.coreBottom - A.coreTop) / A.sp, hb = (B.coreBottom - B.coreTop) / B.sp;
      if (Math.abs(ha - hb) > 1.2) return 0;
      const la = (A.staffRight - A.staffLeft) / A.sp, lb = (B.staffRight - B.staffLeft) / B.sp;
      if (Math.min(la, lb) / Math.max(la, lb) < 0.8) return 0;
    }
    // 가로로 여러 구간으로 나눠 각각 위치를 맞춘 뒤 평균 (오선 간격 추정 오차로 인한 누적 어긋남 보정)
    const sa = A.sig, sb = B.sig;
    const tile = 24 * 4; // 24 sp (셀 = sp/4)
    const cStart = Math.max(sa.c0, sb.c0), cEnd = Math.min(sa.c0 + sa.cols, sb.c0 + sb.cols);
    if (cEnd - cStart < 8) return 0;
    let sum = 0, wsum = 0;
    for (let c = cStart; c < cEnd; c += tile) {
      const cw = Math.min(tile, cEnd - c);
      if (cw < tile / 3 && c > cStart) break;
      const ta = subMap(sa, c, cw);
      const tb = subMap(sb, c - 6, cw + 12);
      let ink = 0;
      for (let i = 0; i < ta.map.length; i++) ink += ta.map[i];
      if (ink < 4) continue;
      const minOverlap = 0.7 * ta.cols * Math.min(ta.rows, tb.rows);
      let best = -1;
      for (let dr = -4; dr <= 4; dr++) for (let dc = -6; dc <= 6; dc++) {
        const v = pearson(ta, tb, dc, dr, minOverlap);
        if (v > best) best = v;
      }
      sum += Math.max(0, best) * ink; wsum += ink;
    }
    return wsum ? sum / wsum : 0;
  }

  function subMap(M, c, cw) {
    const ca = Math.max(M.c0, c), cb = Math.min(M.c0 + M.cols, c + cw);
    const cols = Math.max(1, cb - ca);
    const map = new Float32Array(cols * M.rows);
    for (let r = 0; r < M.rows; r++) {
      for (let k = 0; k < cols; k++) map[r * cols + k] = M.map[r * M.cols + (ca - M.c0) + k];
    }
    return { map, cols, rows: M.rows, c0: ca, r0: M.r0 };
  }

  // ---------------------------------------------------------------- 7. 잔여 표시
  // 시스템 B의 사각 영역(seg)이 시스템 A의 [ya,yb] 세로 범위 어딘가와 같은 내용인지
  function bandEcho(B, seg, A, ya, yb) {
    if (yb - ya < 2) return null;
    const FB = B.frag, FA = A.frag;
    const cb = B.sp / 3, ca = A.sp / 3;
    const mb = densityMap(FB, B.staffLeft, seg.y0, seg.x0, seg.y0, seg.x1 + 1, seg.y1 + 1, cb);
    let inkCells = 0;
    for (let i = 0; i < mb.map.length; i++) if (mb.map[i] > 0.05) inkCells++;
    if (inkCells < 10) return null;
    smooth(mb);
    const ma = densityMap(FA, A.staffLeft, ya, 0, ya, FA.w, yb + 1, ca);
    smooth(ma);
    const minOverlap = 0.6 * mb.cols * mb.rows;
    let best = -1, bestDr = 0, bestDc = 0;
    for (let dr = 0; dr + mb.rows <= ma.rows + 1; dr++) {
      for (let dc = -24; dc <= 24; dc++) { // 캡처 사이 화면이 좌우로 움직인 경우까지 (±8sp)
        const v = pearson(mb, ma, dc, dr, minOverlap);
        if (v > best) { best = v; bestDr = dr; bestDc = dc; }
      }
    }
    (B.echoDbg = B.echoDbg || []).push([seg.x0, seg.x1, seg.y0, seg.y1, inkCells, +best.toFixed(3)]);
    if (best < 0.62) return null;
    // A 안에서 일치한 위치(이미지 좌표)
    const x0 = A.staffLeft + (mb.c0 + bestDc) * ca, x1 = x0 + mb.cols * ca;
    const y0 = ya + bestDr * ca, y1 = y0 + (seg.y1 - seg.y0) * A.sp / B.sp;
    return { score: best, x0, x1, y0, y1 };
  }

  function smooth(M) {
    const { cols, rows, map } = M;
    const out = new Float32Array(map.length);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      let sum = 0, n = 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr >= 0 && rr < rows && cc >= 0 && cc < cols) { sum += map[rr * cols + cc] * (dr || dc ? 1 : 2); n += dr || dc ? 1 : 2; }
      }
      out[r * cols + c] = sum / n;
    }
    M.map = out;
  }

  // 사각 영역에서 오선 쪽(dir=+1 아래, -1 위)으로 가장 가까운 잉크까지의 거리(sp)
  function localGap(S, x0, x1, yEdge, dir) {
    const F = S.frag;
    const xa = clamp(Math.round(x0), 0, F.w - 1), xb = clamp(Math.round(x1), 0, F.w - 1);
    const limit = dir > 0 ? S.coreBottom : S.coreTop;
    const rowInk = yy => { if (yy < 0 || yy >= F.h) return false; const o = yy * F.w; for (let x = xa; x <= xb; x++) if (F.g[o + x] < F.thr) return true; return false; };
    // 매칭된 내용 자신의 잉크(경계 오차)를 먼저 건너뜀
    let y = Math.round(yEdge);
    const skipEnd = y + dir * Math.round(S.sp);
    while (y !== skipEnd && rowInk(y)) y += dir;
    yEdge = y;
    for (; dir > 0 ? y <= limit : y >= limit; y += dir) {
      if (y < 0 || y >= F.h) break;
      const o = y * F.w;
      for (let x = xa; x <= xb; x++) if (F.g[o + x] < F.thr) return Math.abs(y - yEdge) / S.sp;
    }
    return Math.abs(limit - yEdge) / S.sp;
  }

  // 띠를 가로 빈칸(2sp 이상)으로 나눈 조각들
  function bandSegments(S, b) {
    const F = S.frag;
    const gap = Math.max(4, Math.round(2 * S.sp));
    const segs = [];
    let cur = null, white = 0;
    for (let x = 0; x < F.w; x++) {
      let ink = false;
      for (let y = b.y0; y <= b.y1 && !ink; y++) if (F.g[y * F.w + x] < F.thr) ink = true;
      if (ink) {
        if (cur && white < gap) cur.x1 = x; else { cur = { x0: x, x1: x, y0: b.y0, y1: b.y1 }; segs.push(cur); }
        white = 0;
      } else white++;
    }
    return segs;
  }

  // B의 띠 b 중 A에 원본이 있는 조각을 지움 (오선/음표에 더 가까운 쪽이 주인)
  // dirB: B에서 오선 방향(+1 아래/-1 위), dirA: A에서 오선 방향
  function echoBand(B, b, A, ya, yb, dirB, dirA) {
    const segs = bandSegments(B, b);
    if (!segs.length) return false;
    let removed = 0;
    for (const sg of segs) {
      const m = bandEcho(B, sg, A, ya, yb);
      if (!m) continue;
      // 반대쪽 원본이 이미 지워졌으면 이쪽은 남김 (양쪽 모두 사라지는 일 방지)
      if ((A.erase || []).some(r => r.x0 <= m.x1 && r.x1 >= m.x0 && r.y0 <= m.y1 && r.y1 >= m.y0)) continue;
      if (A.bands.some(b2 => b2.removed && b2.y0 <= m.y1 && b2.y1 >= m.y0)) continue;
      const gB = localGap(B, sg.x0, sg.x1, dirB > 0 ? sg.y1 : sg.y0, dirB);
      const gA = localGap(A, m.x0, m.x1, dirA > 0 ? m.y1 : m.y0, dirA);
      (B.echoDbg = B.echoDbg || []).push(['own', sg.x0, sg.x1, +gB.toFixed(2), +gA.toFixed(2)]);
      if (gA < 0.3) continue; // 음표 덩어리 위의 우연한 일치
      if (gB + 1 < gA) continue; // B 쪽 음표에 확실히 더 가까움 → B의 것
      // 마디번호 칸보다 위에 있는 조각은 앞 줄에서 넘어온 것으로 봄
      const aboveNum = dirB > 0 && B.numRect && sg.y1 < B.numRect.y0;
      if (!aboveNum && gB < gA + 1) continue;
      (B.erase = B.erase || []).push(sg);
      removed++;
    }
    if (removed === segs.length) { b.removed = true; return true; }
    return removed > 0;
  }

  function removeEchoes(prev, next) {
    const small = (S, b) => !b.core && !b.removed && b.y1 - b.y0 < 4 * S.sp;
    const hasNum = (S, b) => S.numRect && S.numRect.y1 >= b.y0 && S.numRect.y0 <= b.y1;
    // next 위쪽 띠 ↔ prev 아래쪽
    const topBands = [];
    for (const b of next.bands) { if (b.core) break; topBands.push(b); }
    for (let i = topBands.length - 1; i >= 0; i--) {
      const nb = topBands[i];
      if (!small(next, nb) || hasNum(next, nb)) continue;
      echoBand(next, nb, prev, prev.coreBottom, prev.regBottom, +1, -1);
    }
    // prev 아래쪽 띠 ↔ next 위쪽
    const botBands = [];
    for (let i = prev.bands.length - 1; i >= 0; i--) { if (prev.bands[i].core) break; botBands.push(prev.bands[i]); }
    for (const pb of botBands) {
      if (!small(prev, pb)) continue;
      echoBand(prev, pb, next, next.regTop, next.coreTop, -1, +1);
    }
  }

  // ---------------------------------------------------------------- 최종 잘라내기
  function levels(v) {
    if (v >= 215) return 255;
    if (v <= 80) return 0;
    return Math.round((v - 80) * 255 / 135);
  }

  function cropSystem(S) {
    const F = S.frag;
    const keep = S.bands.filter(b => !b.removed);
    let y0 = Math.min(...keep.map(b => b.y0)), y1 = Math.max(...keep.map(b => b.y1));
    const rowsKeep = new Uint8Array(F.h);
    for (const b of keep) rowsKeep.fill(1, b.y0, b.y1 + 1);
    const colCnt = new Int32Array(F.w);
    for (let y = y0; y <= y1; y++) {
      if (!rowsKeep[y]) continue;
      const o = y * F.w;
      for (let x = 0; x < F.w; x++) if (F.g[o + x] < F.thr) colCnt[x]++;
    }
    let x0 = 0, x1 = F.w - 1;
    while (x0 < x1 && colCnt[x0] < 2) x0++;
    while (x1 > x0 && colCnt[x1] < 2) x1--;
    const pad = Math.round(S.sp * 0.6);
    x0 = Math.max(0, x0 - pad); x1 = Math.min(F.w - 1, x1 + pad);
    y0 = Math.max(0, y0 - pad); y1 = Math.min(F.h - 1, y1 + pad);
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const id = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const sy = y + y0;
      const blank = !rowsKeep[sy] && !keep.some(b => sy >= b.y0 - pad && sy <= b.y1 + pad);
      for (let x = 0; x < w; x++) {
        const v = blank ? 255 : levels(F.g[sy * F.w + x + x0]);
        const p = (y * w + x) * 4;
        id.data[p] = id.data[p + 1] = id.data[p + 2] = v; id.data[p + 3] = 255;
      }
    }
    // 잘라낸 범위 안에 있는 제거 대상(띠 전체 또는 일부 조각)은 흰색으로
    for (const r of (S.erase || [])) {
      const e = 3; // 안티에일리어싱 흔적까지
      for (let y = Math.max(r.y0 - e, y0); y <= Math.min(r.y1 + e, y1); y++) {
        for (let x = Math.max(r.x0 - e, x0); x <= Math.min(r.x1 + e, x1); x++) {
          const p = ((y - y0) * w + (x - x0)) * 4;
          id.data[p] = id.data[p + 1] = id.data[p + 2] = 255;
        }
      }
    }
    for (const b of S.bands) {
      if (!b.removed) continue;
      for (let y = Math.max(b.y0 - 3, y0); y <= Math.min(b.y1 + 3, y1); y++) {
        for (let x = 0; x < w; x++) {
          const p = ((y - y0) * w + x) * 4;
          id.data[p] = id.data[p + 1] = id.data[p + 2] = 255;
        }
      }
    }
    ctx.putImageData(id, 0, 0);
    // 오선 위치(잘라낸 그림 기준) – 초등학생용에서 오선을 진하게 다시 그을 때 사용
    const staves = S.staves.map(st => ({
      lines: st.lines.map(ly => ly - y0), sp: st.sp,
      left: Math.max(0, st.left - x0), right: Math.min(w - 1, st.right - x0),
    }));
    return { canvas: c, staffLeftX: S.staffLeft - x0, coreTopY: S.coreTop - y0, staves };
  }

  function thumbnail(canvas, maxW = 420) {
    const s = Math.min(1, maxW / canvas.width);
    const t = makeCanvas(Math.round(canvas.width * s), Math.round(canvas.height * s));
    const ctx = t.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, t.width, t.height);
    return t;
  }

  // 빠진 마디 자리 빈칸 이미지 (실제 줄들의 중간 크기, sp=16px 기준)
  function makePlaceholder(real, gap, rows, idx) {
    const SP = 16;
    const wsp = median(real.map(r => r.canvas.width / r.sp));
    const hsp = median(real.map(r => r.canvas.height / r.sp)) * rows;
    const lsp = median(real.map(r => r.staffLeftX / r.sp));
    const c = makeCanvas(Math.round(wsp * SP), Math.round(hsp * SP));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    const x0 = lsp * SP, x1 = c.width - SP, y0 = SP * 1.5, y1 = c.height - SP * 1.5;
    ctx.strokeStyle = '#b5b5b5';
    ctx.lineWidth = 2;
    ctx.setLineDash([12, 9]);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setLineDash([]);
    const label = `${gap.from === gap.to ? gap.from : gap.from + '~' + gap.to}마디 — 조각 없음`;
    ctx.fillStyle = '#9a9a9a';
    ctx.font = `${Math.round(SP * 1.6)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, (x0 + x1) / 2, (y0 + y1) / 2);
    return {
      id: 'gap' + idx, placeholder: true, label,
      canvas: c, thumb: thumbnail(c), staffLeftX: x0, sp: SP,
      number: gap.from, keySource: 'gap', measures: gap.to - gap.from + 1, copies: 0, source: '', sources: [],
    };
  }

  // ---------------------------------------------------------------- 캡처 순서
  function naturalKey(name) {
    return name.toLowerCase().replace(/\d+/g, d => d.padStart(20, '0'));
  }
  function captureOrder(files) {
    const idx = files.map((f, i) => i);
    const names = files.map(f => f.name || '');
    const unique = new Set(names).size === names.length;
    const digits = names.every(n => /\d/.test(n));
    if (unique && digits) idx.sort((a, b) => (naturalKey(names[a]) < naturalKey(names[b]) ? -1 : naturalKey(names[a]) > naturalKey(names[b]) ? 1 : 0));
    return idx;
  }

  // ---------------------------------------------------------------- 전체 파이프라인
  /**
   * @param {File[]} files
   * @param {{onProgress?:(p:number,msg:string)=>void, ocr?:(canvas)=>Promise<{text:string,conf:number}>}} opts
   */
  async function analyze(files, opts = {}) {
    const progress = opts.onProgress || (() => {});
    const order = captureOrder(files);
    const frags = [];
    const occ = []; // 모든 시스템(중복 포함), 캡처 순서

    // ---- 조각 분석
    for (let k = 0; k < order.length; k++) {
      const file = files[order[k]];
      progress(k / order.length * 0.5, `조각 분석 중 (${k + 1}/${order.length})`);
      await nextFrame();
      const bmp = await decodeFile(file);
      const id = rasterize(bmp);
      if (bmp.close) bmp.close();
      const w = id.width, h = id.height;
      const { g, removedMarks } = grayAndDecolor(id);
      const bars = clearEdgeBars(g, w, h);
      let thr = otsu(g);
      const angle = estimateSkew(g, w, h, thr);
      const F = { name: file.name, index: k, w, h, thr, angle, bars, removedMarks };
      F.g = angle ? rotateGray(g, w, h, angle) : g;
      if (angle) F.thr = thr = otsu(F.g);
      const staves = findStaves(F);
      frags.push(F);

      const groups = staves.length ? groupSystems(F, staves) : [];
      const systems = groups.map(st => {
        const sp = median(st.map(s => s.sp));
        return {
          frag: F, staves: st, sp, noStaff: false,
          coreTop: st[0].top, coreBottom: st[st.length - 1].bottom,
          staffLeft: Math.min(...st.map(s => s.left)), staffRight: Math.max(...st.map(s => s.right)),
        };
      });
      if (!systems.length) {
        // 오선이 없는 조각: 전체를 한 덩어리로 취급
        let ya = h, yb = -1, xa = w, xb = -1;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (F.g[y * w + x] < F.thr) {
          if (y < ya) ya = y; if (y > yb) yb = y; if (x < xa) xa = x; if (x > xb) xb = x;
        }
        if (yb < 0) continue; // 빈 이미지
        systems.push({ frag: F, staves: [], sp: 0, noStaff: true, coreTop: ya, coreBottom: yb, staffLeft: xa, staffRight: xb });
      }
      // 시스템 영역 나누기: 시스템 사이 가장 긴 빈 구간의 가운데
      for (let i = 0; i < systems.length; i++) {
        const S = systems[i];
        S.regTop = 0; S.regBottom = h - 1;
        if (i > 0) S.regTop = systems[i - 1].split + 1;
        if (i < systems.length - 1) {
          const T = systems[i + 1];
          let best = -1, bestLen = -1, run = 0;
          const minInk = Math.max(2, Math.round(w * 0.0015));
          for (let y = S.coreBottom + 1; y < T.coreTop; y++) {
            if (F.rowCnt[y] < minInk) { run++; if (run > bestLen) { bestLen = run; best = y - (run >> 1); } } else run = 0;
          }
          S.split = best >= 0 ? best : ((S.coreBottom + T.coreTop) >> 1);
          S.regBottom = S.split;
        }
        S.occIndex = occ.length;
        S.sysIndex = i;
        occ.push(S);
      }
    }
    if (!occ.length) throw new Error('악보(오선)를 찾지 못했습니다. 이미지를 확인해 주세요.');

    // ---- 공통 값
    const sps = occ.filter(s => !s.noStaff).map(s => s.sp);
    const globalSp = sps.length ? median(sps) : median(frags.map(f => f.w)) / 100;
    for (const S of occ) if (S.noStaff) S.sp = globalSp;
    const modal = (() => {
      const cnt = {};
      occ.forEach(s => { cnt[s.staves.length] = (cnt[s.staves.length] || 0) + 1; });
      return +Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
    })();

    for (const S of occ) {
      const F = S.frag;
      if (!F.rowCnt) { // 오선 없는 조각
        F.rowCnt = new Int32Array(F.h);
        for (let y = 0; y < F.h; y++) { let c = 0; for (let x = 0; x < F.w; x++) if (F.g[y * F.w + x] < F.thr) c++; F.rowCnt[y] = c; }
      }
      computeBands(F, S);
      S.partial = !S.noStaff && S.staves.length < modal &&
        (S.coreTop - S.regTop < 2 * S.sp || S.regBottom - S.coreBottom < 2 * S.sp);
      S.hasTitle = !S.noStaff && detectTitle(F, S);
      S.measures = S.noStaff ? 0 : countMeasures(F, S);
      S.sig = signature(F, S);
    }

    // ---- 마디번호 OCR
    if (opts.ocr) {
      for (let i = 0; i < occ.length; i++) {
        const S = occ[i];
        progress(0.5 + i / occ.length * 0.3, `마디 번호 읽는 중 (${i + 1}/${occ.length})`);
        if (S.noStaff) continue;
        const crop = measureNumberCrop(S.frag, S);
        if (!crop) continue;
        S.numRect = crop.rect;
        S.ocrImg = crop.canvas.toDataURL('image/png');
        try {
          const r = await opts.ocr(crop.canvas);
          const t = (r.text || '').replace(/\D/g, '');
          if (t && t.length <= 3 && +t > 0 && (crop.boxed ? r.conf >= 30 : r.conf >= 60)) {
            S.number = +t; S.numConf = r.conf;
          }
          S.ocrRaw = r.text; S.ocrConf = r.conf;
        } catch (e) { console.warn('OCR 실패', e); }
      }
    }

    // ---- 중복 묶기
    progress(0.82, '중복 조각 확인 중');
    await nextFrame();
    const parent = occ.map((_, i) => i);
    const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const simLog = [];
    for (let i = 0; i < occ.length; i++) {
      for (let j = i + 1; j < occ.length; j++) {
        const A = occ[i], B = occ[j];
        if (A.frag === B.frag) continue;
        const sim = systemSimilarity(A, B);
        let dup;
        const na = A.number || (A.hasTitle ? 1 : 0), nb = B.number || (B.hasTitle ? 1 : 0);
        if (na && nb) dup = na === nb ? sim >= 0.45 : sim >= 0.985;
        else if (A.number && B.number) dup = A.number === B.number ? sim >= 0.45 : sim >= 0.985;
        else dup = sim >= 0.9;
        if (sim > 0.5) simLog.push([i, j, +sim.toFixed(3), dup]);
        if (dup) parent[find(j)] = find(i);
      }
      if (i % 5 === 0) await nextFrame();
    }
    const clusters = new Map();
    occ.forEach((S, i) => {
      const r = find(i);
      if (!clusters.has(r)) clusters.set(r, []);
      clusters.get(r).push(S);
    });

    // ---- 대표 선택 및 번호
    const uniq = [];
    for (const members of clusters.values()) {
      const quality = S => (S.partial ? -100 : 0) - (S.frag.bars ? 3 : 0) - (S.frag.angle ? Math.abs(S.frag.angle) : 0)
        - S.bands.filter(b => !b.core && !b.removed).length * 0.5;
      const rep = [...members].sort((a, b) => quality(b) - quality(a) || a.occIndex - b.occIndex)[0];
      const nums = members.map(m => m.number).filter(Boolean);
      const numberOf = (() => {
        if (!nums.length) return null;
        const cnt = {};
        nums.forEach(n => { cnt[n] = (cnt[n] || 0) + 1; });
        return +Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
      })();
      const U = {
        rep, members, number: numberOf, hasTitle: members.some(m => m.hasTitle),
        first: Math.min(...members.map(m => m.occIndex)), partial: members.every(m => m.partial),
        measures: rep.measures,
      };
      members.forEach(m => (m.uniq = U));
      uniq.push(U);
    }
    // 잘린 시스템인데 완전한 것이 있으면 제외는 이미 대표 선택에서 처리. 모두 잘린 것만 남은 덩어리는 유지(경고).

    // ---- 순서 결정
    const seq = occ.map(s => s.uniq);
    for (const U of uniq) {
      if (U.number) { U.key = U.number; U.keySource = 'ocr'; continue; }
      if (U.hasTitle) { U.key = 0; U.keySource = 'title'; continue; }
      const ests = [];
      for (const m of U.members) {
        const i = m.occIndex;
        let prev = null, next = null;
        for (let k = i - 1; k >= 0; k--) if (seq[k] !== U && seq[k].number) { prev = seq[k].number; break; }
        for (let k = i + 1; k < seq.length; k++) if (seq[k] !== U && seq[k].number) { next = seq[k].number; break; }
        if (next != null && (prev == null || prev < next)) ests.push(next - 0.5);
        else if (prev != null) ests.push(prev + 0.5);
      }
      if (ests.length) { U.key = median(ests); U.keySource = 'neighbor'; }
    }
    // 번호 없는 줄: 번호 사이 빈 구간 중 마디 수가 맞는 곳에 채움
    {
      const numbered = uniq.filter(U => U.keySource === 'ocr' || U.keySource === 'title')
        .map(U => ({ start: U.keySource === 'title' ? 1 : U.number, m: U.measures }))
        .sort((a, b) => a.start - b.start);
      const gaps = [];
      for (let i = 0; i + 1 < numbered.length; i++) {
        const from = numbered[i].start + numbered[i].m, to = numbered[i + 1].start - 1;
        if (to >= from) gaps.push({ from, to, used: false });
      }
      const loose = uniq.filter(U => U.key == null || U.keySource === 'neighbor');
      for (const U of loose) {
        const e = U.key;
        let g = e != null ? gaps.find(g => !g.used && e >= g.from - 0.5 && e <= g.to + 1) : null;
        if (!g && U.measures) {
          const fit = gaps.filter(g => !g.used && g.to - g.from + 1 === U.measures);
          if (fit.length) g = fit.sort((a, b) => (e == null ? 0 : Math.abs(a.from - e) - Math.abs(b.from - e)))[0];
        }
        if (g) {
          g.used = true;
          U.inferredStart = g.from;
          U.key = g.from - 0.25;
          U.keySource = 'neighbor';
        }
      }
    }
    const anyKey = uniq.some(U => U.key != null);
    if (anyKey) {
      uniq.sort((a, b) => {
        const ka = a.key != null ? a.key : 1e6 + a.first, kb = b.key != null ? b.key : 1e6 + b.first;
        return ka - kb || a.first - b.first;
      });
    } else {
      uniq.sort((a, b) => a.first - b.first);
    }

    // ---- 경고: 누락 마디, 잘린 시스템, 번호 미확인
    const warnings = [];
    const gapsAfter = new Map(); // uniq 인덱스 → 빠진 마디 {from,to}
    for (let i = 0; i + 1 < uniq.length; i++) {
      const A = uniq[i], B = uniq[i + 1];
      const aStart = A.keySource === 'title' ? 1 : (A.number || A.inferredStart);
      if (aStart && B.number && A.measures) {
        const expect = aStart + A.measures;
        if (B.number > expect) {
          const a = expect, b = B.number - 1;
          gapsAfter.set(i, { from: a, to: b });
          warnings.push(`${a === b ? a : a + '~' + b}마디가 들어 있는 조각이 없어 그 자리를 빈칸으로 두었습니다. 해당 부분을 캡처해 추가하면 채워집니다.`);
        }
      }
    }
    for (const U of uniq) if (U.partial) warnings.push('일부가 잘린 시스템이 있습니다. 해당 부분을 다시 캡처해 추가하면 좋습니다.');
    const unknown = uniq.filter(U => U.key == null).length;
    if (unknown && anyKey) warnings.push(`${unknown}개 시스템은 위치를 확정하지 못해 뒤쪽에 두었습니다. 순서를 확인해 주세요.`);
    if (!anyKey && uniq.length > 1) warnings.push('마디 번호를 찾지 못해 파일(캡처) 순서대로 배치했습니다. 순서를 확인해 주세요.');

    // ---- 잔여 표시 제거 및 잘라내기
    progress(0.9, '악보 정리 중');
    await nextFrame();
    for (let i = 0; i + 1 < uniq.length; i++) {
      if (uniq[i].rep.noStaff || uniq[i + 1].rep.noStaff) continue;
      removeEchoes(uniq[i].rep, uniq[i + 1].rep);
    }
    const real = uniq.map((U, i) => {
      const crop = cropSystem(U.rep);
      return {
        id: 'sys' + i,
        canvas: crop.canvas,
        thumb: thumbnail(crop.canvas),
        staffLeftX: crop.staffLeftX,
        staves: crop.staves,
        sp: U.rep.sp,
        number: U.keySource === 'title' ? 1 : U.number,
        keySource: U.keySource || null,
        measures: U.measures,
        copies: U.members.length,
        source: U.rep.frag.name,
        sources: U.members.map(m => m.frag.name),
      };
    });

    // 빠진 마디 자리: 빈칸(점선 테두리 + 작은 안내 글자)
    const result = [];
    const medMeasures = median(uniq.map(U => U.measures).filter(Boolean)) || 2;
    real.forEach((sys, i) => {
      result.push(sys);
      const gap = gapsAfter.get(i);
      if (gap) {
        const rows = clamp(Math.round((gap.to - gap.from + 1) / medMeasures), 1, 6);
        result.push(makePlaceholder(real, gap, rows, result.length));
      }
    });

    const unusedFrags = frags.filter(F => !occ.some(S => S.frag === F)).map(F => F.name);
    if (unusedFrags.length) warnings.push(`악보를 찾지 못한 이미지: ${unusedFrags.join(', ')}`);

    progress(1, '완료');
    return {
      systems: result,
      warnings: [...new Set(warnings)],
      stats: { fragments: frags.length, occurrences: occ.length, unique: uniq.length },
      debug: {
        occ: occ.map(S => ({
          frag: S.frag.name, sys: S.sysIndex, staves: S.staves.length, sp: +S.sp.toFixed(2),
          angle: +S.frag.angle.toFixed(2), bars: S.frag.bars, thr: S.frag.thr, links: S.sysIndex === 0 ? S.frag.links : undefined, number: S.number || null, ocrRaw: S.ocrRaw, ocrConf: S.ocrConf,
          title: S.hasTitle, measures: S.measures, echo: S.echoDbg, reg: [S.regTop, S.regBottom], core: [S.coreTop, S.coreBottom, S.staffLeft, S.staffRight], ocrImg: S.ocrImg, partial: S.partial,
          bands: S.bands.map(b => [b.y0, b.y1, b.core ? 'core' : '', b.removed ? 'removed' : '']),
        })),
        sim: simLog,
      },
    };
  }

  global.ScoreEngine = { analyze };
})(window);
