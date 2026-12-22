'use strict';
/* 뮤즈 이음 – A4 페이지 배치, PDF 만들기 */
(function (global) {

  const DPI = 200;
  const MM = DPI / 25.4;               // 1mm 당 픽셀
  const PAGE_W = Math.round(210 * MM); // 1654
  const PAGE_H = Math.round(297 * MM); // 2339

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  /**
   * @param systems [{canvas, staffLeftX, sp}]
   * @param opts {size: 0.6~1 (악보 크기), logo: HTMLImageElement|null, pageNumbers: bool}
   * @returns HTMLCanvasElement[]
   */
  function renderPages(systems, opts = {}) {
    // 마지막 쪽에 한 줄만 남으면 크기를 조금(최대 8%) 줄여 쪽수를 줄여 봄
    const base = opts.size || 1;
    const count = f => paginate(systems, { ...opts, size: base * f }).pages.length;
    const n0 = count(1);
    let factor = 1;
    if (n0 > 1) {
      const p = paginate(systems, { ...opts, size: base }).pages;
      if (p[p.length - 1].length === 1) {
        for (const f of [0.98, 0.96, 0.94, 0.92]) if (count(f) < n0) { factor = f; break; }
      }
    }
    return draw(paginate(systems, { ...opts, size: base * factor }), opts);
  }

  function paginate(systems, opts) {
    const size = opts.size || 1;
    const margin = { top: 14 * MM, side: 12 * MM, bottom: 10 * MM };
    const logoH = opts.logo ? 11 * MM : 0;
    const footer = Math.max(logoH, 5 * MM) + 3 * MM;
    const contentW = PAGE_W - 2 * margin.side;
    const contentH = PAGE_H - margin.top - margin.bottom - footer;
    if (!systems.length) return { pages: [], margin, contentH, minGap: 0, pxPerSp: 0, staffX: 0, logoH };

    // 오선 간격(sp)을 기준으로 모든 시스템을 같은 크기로
    let L = 0, R = 0;
    for (const s of systems) {
      L = Math.max(L, s.staffLeftX / s.sp);
      R = Math.max(R, (s.canvas.width - s.staffLeftX) / s.sp);
    }
    let pxPerSp = Math.min(contentW / (L + R), 2.3 * MM) * size;
    // 가장 큰 시스템이 한 페이지 높이를 넘지 않게
    const maxHsp = Math.max(...systems.map(s => s.canvas.height / s.sp));
    pxPerSp = Math.min(pxPerSp, contentH / maxHsp);
    const blockW = (L + R) * pxPerSp;
    const staffX = margin.side + (contentW - blockW) / 2 + L * pxPerSp;
    const minGap = 1.2 * pxPerSp;

    const items = systems.map(s => {
      const k = pxPerSp / s.sp;
      return { s, k, w: s.canvas.width * k, h: s.canvas.height * k };
    });

    // 페이지 나누기
    const pages = [];
    let cur = [], used = 0;
    for (const it of items) {
      const need = (cur.length ? minGap : 0) + it.h;
      if (cur.length && used + need > contentH) { pages.push(cur); cur = []; used = 0; }
      used += (cur.length ? minGap : 0) + it.h;
      cur.push(it);
    }
    if (cur.length) pages.push(cur);
    return { pages, margin, contentH, minGap, pxPerSp, staffX, logoH };
  }

  function draw(geo, opts) {
    const { pages, margin, contentH, minGap, pxPerSp, staffX, logoH } = geo;
    const out = [];
    pages.forEach((pg, pi) => {
      const c = document.createElement('canvas');
      c.width = PAGE_W; c.height = PAGE_H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, PAGE_W, PAGE_H);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      const total = pg.reduce((a, it) => a + it.h, 0);
      const free = contentH - total;
      const isLast = pi === pages.length - 1;
      let gap = minGap;
      if (pg.length > 1) {
        const justified = free / (pg.length - 1);
        // 마지막 페이지는 70% 이상 찼을 때만 고르게 펼침
        if (!isLast || total + minGap * (pg.length - 1) > contentH * 0.7) gap = Math.min(justified, 6 * pxPerSp);
        gap = Math.max(gap, minGap);
      }
      let y = margin.top;
      for (const it of pg) {
        const x = staffX - it.s.staffLeftX * it.k;
        ctx.drawImage(it.s.canvas, Math.round(x), Math.round(y), Math.round(it.w), Math.round(it.h));
        y += it.h + gap;
      }

      const baseY = PAGE_H - margin.bottom;
      if (opts.logo) {
        const lw = logoH * opts.logo.width / opts.logo.height;
        ctx.globalAlpha = 0.9;
        ctx.drawImage(opts.logo, PAGE_W - margin.side - lw, baseY - logoH, lw, logoH);
        ctx.globalAlpha = 1;
      }
      if (opts.pageNumbers !== false && pages.length > 1) {
        ctx.fillStyle = '#777';
        ctx.font = `${Math.round(3.2 * MM)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(`${pi + 1} / ${pages.length}`, PAGE_W / 2, baseY - 1 * MM);
      }
      out.push(c);
    });
    return out;
  }

  function makePdf(pages, title) {
    const { jsPDF } = global.jspdf;
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
    doc.setProperties({ title: title || '악보', creator: '뮤즈 이음' });
    pages.forEach((c, i) => {
      if (i) doc.addPage('a4', 'p');
      doc.addImage(c.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    });
    return doc.output('blob');
  }

  global.ScoreLayout = { renderPages, makePdf, loadImage, PAGE_W, PAGE_H };
})(window);
