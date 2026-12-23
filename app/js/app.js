'use strict';
/* 뮤즈 이음 – 화면 동작 */
(function () {
  const $ = id => document.getElementById(id);
  const MIN_FILES = 2, MAX_FILES = 50;

  const state = {
    files: [],
    result: null,       // ScoreEngine.analyze 결과
    order: [],          // 사용 중인 시스템 id 순서
    off: new Set(),     // 뺀 시스템 id
    pages: [],          // 렌더된 페이지 canvas
    logo: null,
  };

  // ------------------------------------------------------------ 파일
  function addFiles(list) {
    const imgs = [...list].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif|bmp|gif)$/i.test(f.name));
    const seen = new Set(state.files.map(f => f.name + '|' + f.size));
    for (const f of imgs) {
      const key = f.name + '|' + f.size;
      if (!seen.has(key)) { state.files.push(f); seen.add(key); }
    }
    if (state.files.length > MAX_FILES) {
      alert(`최대 ${MAX_FILES}장까지 넣을 수 있습니다. 앞의 ${MAX_FILES}장만 사용합니다.`);
      state.files = state.files.slice(0, MAX_FILES);
    }
    renderFiles();
  }

  function renderFiles() {
    const n = state.files.length;
    $('fileBar').hidden = !n;
    $('fileCount').textContent = `${n}장 선택됨` + (n && n < MIN_FILES ? ` · ${MIN_FILES}장 이상 넣어 주세요` : '');
    $('buildBtn').disabled = n < MIN_FILES;
    const box = $('thumbs');
    box.querySelectorAll('img').forEach(img => URL.revokeObjectURL(img.src));
    box.innerHTML = '';
    for (const f of state.files) {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(f);
      img.alt = f.name;
      img.loading = 'lazy';
      box.appendChild(img);
    }
    if (n && !$('titleInput').value) $('titleInput').placeholder = '예: Toccata in A minor';
  }

  $('fileInput').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  $('clearBtn').addEventListener('click', () => {
    state.files = []; renderFiles();
    $('resultCard').hidden = true;
  });
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));

  // ------------------------------------------------------------ 만들기
  function setProgress(p, msg) {
    $('progress').hidden = false;
    $('progressFill').style.width = Math.round(p * 100) + '%';
    $('progressText').textContent = msg;
  }

  async function getLogo() {
    if (!state.logo) state.logo = await ScoreLayout.loadImage('assets/muse_logo.png');
    return state.logo;
  }

  async function build() {
    const btn = $('buildBtn');
    btn.disabled = true;
    $('resultCard').hidden = true;
    try {
      setProgress(0, '준비 중');
      let ocr = null;
      if (window.Tesseract) {
        setProgress(0.01, '숫자 인식기 준비 중');
        const ok = await ScoreOCR.warmup();
        if (ok) ocr = ScoreOCR.readDigits;
      }
      const result = await ScoreEngine.analyze(state.files, { onProgress: setProgress, ocr });
      if (!ocr) result.warnings.unshift('숫자 인식기를 불러오지 못해 마디 번호 없이 정렬했습니다.');
      state.result = result;
      state.order = result.systems.map(s => s.id);
      state.off = new Set();
      window.__museResult = result;
      await rerender();
      $('resultCard').hidden = false;
      $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      console.error(e);
      alert('악보를 만들지 못했습니다.\n' + (e && e.message ? e.message : e));
    } finally {
      $('progress').hidden = true;
      btn.disabled = state.files.length < MIN_FILES;
    }
  }
  $('buildBtn').addEventListener('click', build);

  function activeSystems() {
    const byId = new Map(state.result.systems.map(s => [s.id, s]));
    const list = state.order.filter(id => !state.off.has(id)).map(id => byId.get(id));
    const kids = $('kidsCheck').checked;
    // 오선은 언제나 검고 또렷하게 다시 긋고, 초등학생용이면 음표 머리도 키우고 진하게 (한 번 만들면 보관)
    return list.map(s => {
      if (s.placeholder) return s;
      if (!kids) {
        if (!s.boldCanvas) s.boldCanvas = ScoreKids.boldStaff(s.canvas, s.staves);
        return { ...s, canvas: s.boldCanvas };
      }
      if (!s.kidsCanvas) s.kidsCanvas = ScoreKids.enhance(s.canvas, s.sp, s.staves).canvas;
      return { ...s, canvas: s.kidsCanvas };
    });
  }

  async function rerender() {
    const r = state.result;
    if (!r) return;
    const logo = $('logoCheck').checked ? await getLogo() : null;
    const systems = activeSystems();
    state.pages = ScoreLayout.renderPages(systems, { size: +$('sizeSelect').value, logo });

    const dupCount = r.stats.occurrences - r.stats.unique;
    const blanks = systems.filter(s => s.placeholder).length;
    $('summary').textContent = `조각 ${r.stats.fragments}장 → 악보 줄 ${systems.length - blanks}개` + (blanks ? ` + 빈칸 ${blanks}곳` : '') +
      (dupCount > 0 ? ` (겹치는 조각 ${dupCount}개 제외)` : '') + ` · A4 ${state.pages.length}쪽`;
    const wl = $('warnings');
    wl.innerHTML = '';
    for (const w of r.warnings) { const li = document.createElement('li'); li.textContent = w; wl.appendChild(li); }

    const pages = $('pages');
    pages.innerHTML = '';
    const urls = [];
    for (const c of state.pages) {
      const img = document.createElement('img');
      const url = c.toDataURL('image/jpeg', 0.85);
      img.src = url;
      img.alt = 'A4 미리보기';
      urls.push(url);
      pages.appendChild(img);
    }
    const pa = $('printArea');
    pa.innerHTML = '';
    for (const u of urls) { const img = document.createElement('img'); img.src = u; pa.appendChild(img); }
    renderList();
  }

  function renderList() {
    const byId = new Map(state.result.systems.map(s => [s.id, s]));
    const ol = $('sysList');
    ol.innerHTML = '';
    let n = 0;
    state.order.forEach((id, idx) => {
      const s = byId.get(id);
      const off = state.off.has(id);
      const li = document.createElement('li');
      if (off) li.classList.add('off');
      const no = document.createElement('span');
      no.className = 'no';
      no.textContent = off ? '–' : ++n;
      const pic = document.createElement('div');
      pic.className = 'pic';
      const img = document.createElement('img');
      img.src = s.thumb.toDataURL('image/jpeg', 0.8);
      const meta = document.createElement('div');
      meta.className = 'meta';
      const parts = [];
      if (s.placeholder) parts.push(`빈칸: ${s.label} (필요 없으면 ✕)`);
      else if (s.number) parts.push(`${s.number}마디부터` + (s.keySource === 'title' ? ' (제목)' : ''));
      else if (s.keySource === 'neighbor') parts.push('마디 번호 없음 · 앞뒤 조각으로 위치 추정');
      else parts.push('마디 번호 없음');
      if (s.copies > 1) parts.push(`같은 조각 ${s.copies}장 중 1장 사용`);
      meta.textContent = parts.join(' · ');
      pic.append(img, meta);
      const btns = document.createElement('div');
      btns.className = 'btns';
      const mk = (label, title, fn, dis) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = label; b.title = title; b.disabled = !!dis;
        b.addEventListener('click', fn);
        return b;
      };
      btns.append(
        mk('▲', '위로', () => move(idx, -1), idx === 0),
        mk('▼', '아래로', () => move(idx, 1), idx === state.order.length - 1),
        mk(off ? '↺' : '✕', off ? '다시 넣기' : '빼기', () => { off ? state.off.delete(id) : state.off.add(id); rerender(); }),
      );
      li.append(no, pic, btns);
      ol.appendChild(li);
    });
  }

  function move(idx, d) {
    const j = idx + d;
    if (j < 0 || j >= state.order.length) return;
    [state.order[idx], state.order[j]] = [state.order[j], state.order[idx]];
    rerender();
  }

  $('resetOrderBtn').addEventListener('click', () => {
    state.order = state.result.systems.map(s => s.id);
    state.off = new Set();
    rerender();
  });
  $('sizeSelect').addEventListener('change', rerender);
  $('logoCheck').addEventListener('change', rerender);
  $('kidsCheck').addEventListener('change', rerender);

  // ------------------------------------------------------------ 저장/인쇄
  function fileTitle() {
    const t = ($('titleInput').value || '').trim() || '악보';
    return t.replace(/[\\/:*?"<>|]+/g, '_') + ($('kidsCheck').checked ? '_e' : '');
  }

  function makePdfBlob() {
    return ScoreLayout.makePdf(state.pages, fileTitle());
  }
  window.__museMakePdf = makePdfBlob;

  $('pdfBtn').addEventListener('click', async () => {
    if (!state.pages.length) return;
    const blob = makePdfBlob();
    const name = fileTitle() + '.pdf';
    const file = new File([blob], name, { type: 'application/pdf' });
    const mobile = /iphone|ipad|ipod|android/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (mobile && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });

  $('printBtn').addEventListener('click', () => { if (state.pages.length) window.print(); });

  // ------------------------------------------------------------ 설치 안내
  const hint = $('installHint');
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!standalone && isIOS) {
    hint.innerHTML = '<span>홈 화면에 설치: Safari 아래쪽 <b>공유</b> 버튼 → <b>홈 화면에 추가</b></span>';
    hint.hidden = false;
  }
  let deferred = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    hint.innerHTML = '<span>이 기기에 앱으로 설치할 수 있습니다.</span>';
    const b = document.createElement('button');
    b.textContent = '앱 설치';
    b.addEventListener('click', async () => { deferred.prompt(); await deferred.userChoice; deferred = null; hint.hidden = true; });
    hint.appendChild(b);
    hint.hidden = false;
  });
  window.addEventListener('appinstalled', () => { hint.hidden = true; });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW', e)));
  }

  window.__museAddFiles = addFiles;
  window.__museRerender = rerender;
})();
