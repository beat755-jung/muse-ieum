'use strict';
/*
 * 뮤즈 이음 – 초등학생용 악보: 속이 찬 음표 머리(notehead)를 조금 키우고 완전한 검정으로
 *
 * 방법: 잉크를 오선 간격(sp)의 약 0.3배만큼 깎아 내면(거리 변환) 가는 선(오선, 기둥, 꼬리,
 * 숫자, 기호)은 사라지고 두꺼운 타원(음표 머리)의 속만 남는다. 남은 덩어리 자리에 원래
 * 잉크가 타원 모양으로 꽉 차 있는지 한 번 더 확인한 뒤, 그 위에 조금 큰 검은 타원을 덧그린다.
 * 원래 그림은 지우지 않고 위에 덧칠만 한다.
 */
(function (global) {
  const SCALE = 1.18;     // 음표 머리 크기 배율
  const TILT = -0.33;     // 음표 머리 기울기(라디안, 오른쪽 위로)

  function distanceTransform(ink, w, h) {
    // 3-4 챔퍼 거리 (값/3 ≈ 픽셀)
    const INF = 1e9;
    const d = new Float32Array(w * h);
    for (let i = 0; i < d.length; i++) d[i] = ink[i] ? INF : 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 3);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 3);
        if (x > 0) v = Math.min(v, d[i - w - 1] + 4);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4);
      }
      d[i] = v;
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 3);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4);
        if (x > 0) v = Math.min(v, d[i + w - 1] + 4);
      }
      d[i] = v;
    }
    for (let i = 0; i < d.length; i++) d[i] /= 3;
    return d;
  }

  function blobs(mask, w, h) {
    const seen = new Uint8Array(w * h), out = [], st = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || seen[i]) continue;
      seen[i] = 1; st.push(i);
      const b = { minx: w, maxx: -1, miny: h, maxy: -1, area: 0, sx: 0, sy: 0 };
      while (st.length) {
        const j = st.pop(), x = j % w, y = (j - x) / w;
        b.area++; b.sx += x; b.sy += y;
        if (x < b.minx) b.minx = x; if (x > b.maxx) b.maxx = x;
        if (y < b.miny) b.miny = y; if (y > b.maxy) b.maxy = y;
        const nb = [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, y > 0 ? j - w : -1, y < h - 1 ? j + w : -1];
        for (const k of nb) if (k >= 0 && mask[k] && !seen[k]) { seen[k] = 1; st.push(k); }
      }
      b.w = b.maxx - b.minx + 1; b.h = b.maxy - b.miny + 1;
      out.push(b);
    }
    return out;
  }

  // (cx,cy) 중심의 기울어진 타원 안이 잉크로 얼마나 차 있는지
  function ellipseFill(ink, w, h, cx, cy, a, b) {
    const c = Math.cos(TILT), s = Math.sin(TILT);
    const R = Math.ceil(Math.max(a, b));
    let tot = 0, hit = 0;
    for (let y = Math.floor(cy - R); y <= Math.ceil(cy + R); y++) {
      for (let x = Math.floor(cx - R); x <= Math.ceil(cx + R); x++) {
        const dx = x - cx, dy = y - cy;
        const u = (dx * c + dy * s) / a, v = (-dx * s + dy * c) / b;
        if (u * u + v * v > 1) continue;
        tot++;
        if (x >= 0 && y >= 0 && x < w && y < h && ink[y * w + x]) hit++;
      }
    }
    return tot ? hit / tot : 0;
  }

  // 좌우(±0.95sp) 세로 잉크 두께(sp 단위) [왼쪽, 오른쪽]
  function sideThickness(ink, w, h, cx, cy, sp) {
    const res = [];
    for (const dx of [-0.95 * sp, 0.95 * sp]) {
      const x = Math.round(cx + dx);
      let best = 0, run = 0;
      for (let y = Math.round(cy - 0.6 * sp); y <= Math.round(cy + 0.6 * sp); y++) {
        if (x >= 0 && y >= 0 && x < w && y < h && ink[y * w + x]) { run++; if (run > best) best = run; } else run = 0;
      }
      res.push(+(best / sp).toFixed(2));
    }
    return res;
  }

  /** 음표 머리 위치 찾기. canvas: 시스템 이미지(흰 바탕), sp: 오선 간격(px) */
  function findNoteheads(canvas, sp) {
    const w = canvas.width, h = canvas.height;
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const ink = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < ink.length; i++, p += 4) if (data[p] < 140) ink[i] = 1;
    // 오선 줄(가로로 긴 줄) → 검사 범위: 오선 위아래 5칸, 음자리표 구역(왼쪽 3.5칸) 제외
    const rowCnt = new Int32Array(h);
    let maxRow = 0;
    for (let y = 0; y < h; y++) { let c = 0; for (let x = 0; x < w; x++) c += ink[y * w + x]; rowCnt[y] = c; if (c > maxRow) maxRow = c; }
    const lineRows = [];
    if (maxRow > 0.3 * w) for (let y = 0; y < h; y++) if (rowCnt[y] >= 0.5 * maxRow) lineRows.push(y);
    let yMin = 0, yMax = h - 1, xMin = 0;
    if (lineRows.length) {
      yMin = lineRows[0] - 5 * sp; yMax = lineRows[lineRows.length - 1] + 5 * sp;
      let left = w;
      for (const y of lineRows) {
        let run = 0;
        for (let x = 0; x < w; x++) {
          if (ink[y * w + x]) { if (++run >= 2 * sp) { left = Math.min(left, x - run + 1); break; } } else run = 0;
        }
      }
      if (left < w) xMin = left + 3.5 * sp;
    }
    const dist = distanceTransform(ink, w, h);
    const r = 0.3 * sp;
    const core = new Uint8Array(w * h);
    for (let i = 0; i < core.length; i++) if (dist[i] > r) core[i] = 1;

    // 판정용 기본 타원(음표 머리 표준 크기보다 약간 작게)
    const ta = 0.5 * sp, tb = 0.36 * sp;
    const heads = [];
    for (const b of blobs(core, w, h)) {
      if (b.area < 0.04 * sp * sp) continue;
      if (b.w > 4 * sp || b.h > 4 * sp) continue; // 두꺼운 빔·큰 덩어리
      // 화음처럼 붙은 머리는 격자로 나눠 후보를 만듦
      const nx = Math.max(1, Math.round((b.w + 2 * r) / (1.25 * sp)));
      const ny = Math.max(1, Math.round((b.h + 2 * r) / (0.95 * sp)));
      for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
        let cx = nx === 1 ? b.sx / b.area : b.minx - r + (ix + 0.5) * (b.w + 2 * r) / nx;
        let cy = ny === 1 ? b.sy / b.area : b.miny - r + (iy + 0.5) * (b.h + 2 * r) / ny;
        // 가장 두꺼운 지점으로 살짝 이동
        let best = -1, bx = cx, by = cy;
        const R = Math.round(0.25 * sp);
        for (let y = Math.round(cy) - R; y <= Math.round(cy) + R; y++) for (let x = Math.round(cx) - R; x <= Math.round(cx) + R; x++) {
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const v = dist[y * w + x];
          if (v > best) { best = v; bx = x; by = y; }
        }
        if (best < 0.8 * r) continue;
        cx = bx; cy = by;
        const f1 = ellipseFill(ink, w, h, cx, cy, ta, tb);
        const f2 = ellipseFill(ink, w, h, cx, cy, 0.6 * sp, 0.44 * sp);
        const sides = sideThickness(ink, w, h, cx, cy, sp);
        if (cx < xMin || cy < yMin || cy > yMax) continue;      // 제목·음자리표 구역
        if (f1 < 0.88 || f2 < 0.8) continue;                    // 꽉 찬 타원이 아님
        if (sides[0] >= 0.4 && sides[1] >= 0.4) continue;       // 양옆으로 두껍게 이어짐 = 빔
        if (heads.some(q => Math.abs(q.x - cx) < 0.7 * sp && Math.abs(q.y - cy) < 0.55 * sp)) continue;
        heads.push({ x: cx, y: cy });
      }
    }
    return heads;
  }

  /** 음표 머리를 키우고 진하게 한 새 canvas */
  function enhance(canvas, sp) {
    const heads = findNoteheads(canvas, sp);
    const out = document.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    const ctx = out.getContext('2d');
    ctx.drawImage(canvas, 0, 0);
    // 표준 음표 머리(가로 반지름 ≈ 0.62sp, 세로 ≈ 0.47sp)를 배율만큼 키움
    const a = 0.62 * sp * SCALE, b = 0.47 * sp * SCALE;
    ctx.fillStyle = '#000';
    for (const p of heads) {
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, a, b, TILT, 0, Math.PI * 2);
      ctx.fill();
    }
    return { canvas: out, count: heads.length };
  }

  global.ScoreKids = { enhance, findNoteheads };
})(window);
