// PC에서 악보 만들기: node build-score.js <조각폴더> [출력.pdf] [제목] [--e]
//   --e : 초등학생용(음표 머리 크게·진하게)만 만들어 '<이름>_e.pdf' 로 저장 (기본 PDF는 건드리지 않음)
// 앱(app/)을 Edge/Chrome 헤드리스로 실행해 폰과 똑같은 과정으로 PDF를 만듭니다.
const fs = require('fs'), path = require('path');
const puppeteer = require('puppeteer-core');
const { start } = require('./serve');

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];

(async () => {
  const kids = process.argv.includes('--e');
  const args = process.argv.slice(2).filter(a => a !== '--e');
  const dir = path.resolve(args[0] || path.join(__dirname, '..', 'Toccata_in_a_minor'));
  const title = args[2] || path.basename(dir).replace(/_/g, ' ');
  let out = path.resolve(args[1] || path.join(__dirname, '..', 'output', path.basename(dir) + '.pdf'));
  if (kids) out = out.replace(/\.pdf$/i, '') + '_e.pdf';
  const files = fs.readdirSync(dir).filter(f => /\.(jpe?g|png|webp|bmp)$/i.test(f)).map(f => path.join(dir, f));
  if (files.length < 2) throw new Error('이미지가 2장 이상 필요합니다: ' + dir);
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const srv = await start(0);
  const url = `http://localhost:${srv.address().port}/`;
  const browser = await puppeteer.launch({ executablePath: BROWSERS.find(p => fs.existsSync(p)), headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 420, height: 900, deviceScaleFactor: 2 });
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('[브라우저]', m.text()); });
    page.on('pageerror', e => console.log('[페이지 오류]', e.message));
    page.on('dialog', async d => { console.log('[알림]', d.message()); await d.dismiss(); });
    await page.goto(url, { waitUntil: 'load' });
    const input = await page.$('#fileInput');
    await input.uploadFile(...files);
    await page.type('#titleInput', title);
    const t0 = Date.now();
    await page.click('#buildBtn');
    await page.waitForFunction(() => !document.getElementById('resultCard').hidden, { timeout: 300000 });
    console.log(`처리 시간: ${((Date.now() - t0) / 1000).toFixed(1)}초`);

    if (kids) {
      await page.click('#kidsCheck');
      await page.evaluate(() => window.__museRerender());
    }
    const info = await page.evaluate(async () => {
      const r = window.__museResult;
      const blob = window.__museMakePdf();
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      const pages = [...document.querySelectorAll('#pages img')].map(i => i.src);
      return {
        pdf: btoa(bin), pages, summary: document.getElementById('summary').textContent,
        warnings: r.warnings, debug: r.debug,
        order: r.systems.map(s => ({ placeholder: s.placeholder, number: s.number, key: s.keySource, copies: s.copies, measures: s.measures, source: s.source, sources: s.sources })),
      };
    });
    fs.writeFileSync(out, Buffer.from(info.pdf, 'base64'));
    const dbgDir = path.join(path.dirname(out), kids ? 'debug_e' : 'debug');
    fs.mkdirSync(dbgDir, { recursive: true });
    fs.readdirSync(dbgDir).filter(f => /^(page\d+\.jpg|ocr\d+\.png)$/.test(f)).forEach(f => fs.unlinkSync(path.join(dbgDir, f)));
    info.pages.forEach((u, i) => fs.writeFileSync(path.join(dbgDir, `page${i + 1}.jpg`), Buffer.from(u.split(',')[1], 'base64')));
    await page.screenshot({ path: path.join(dbgDir, 'app.png'), fullPage: true });
    fs.writeFileSync(path.join(dbgDir, 'analysis.json'), JSON.stringify({ order: info.order, warnings: info.warnings, debug: info.debug }, null, 1));
    info.debug.occ.forEach((o, i) => { if (o.ocrImg) fs.writeFileSync(path.join(dbgDir, 'ocr' + i + '.png'), Buffer.from(o.ocrImg.split(',')[1], 'base64')); delete o.ocrImg; });
    fs.writeFileSync(path.join(dbgDir, 'analysis.json'), JSON.stringify({ order: info.order, warnings: info.warnings, debug: info.debug }, null, 1));
    console.log(info.summary);
    info.order.forEach((o, i) => console.log(`${String(i + 1).padStart(2)}. ${o.placeholder ? '[빈칸] ' : ''}${o.number ? o.number + '마디' : '(번호없음)'} [${o.key}] 마디수 ${o.measures} · 중복 ${o.copies} · ${o.sources.join(', ')}`));
    info.warnings.forEach(w => console.log('⚠ ' + w));
    console.log('PDF 저장: ' + out);
  } finally {
    await browser.close();
    srv.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
