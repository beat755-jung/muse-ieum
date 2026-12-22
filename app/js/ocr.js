'use strict';
/* 뮤즈 이음 – 마디번호 숫자 인식 (Tesseract.js, 오프라인 파일 사용) */
(function (global) {
  let workerPromise = null;

  function abs(p) { return new URL(p, global.location.href).href; }

  function getWorker() {
    if (!workerPromise) {
      workerPromise = (async () => {
        const w = await global.Tesseract.createWorker('eng', 1, {
          workerPath: abs('vendor/worker.min.js'),
          corePath: abs('vendor/tesseract-core'),
          langPath: abs('vendor/lang'),
          gzip: true,
        });
        await w.setParameters({
          tessedit_char_whitelist: '0123456789',
          tessedit_pageseg_mode: '7',
        });
        return w;
      })().catch(e => { workerPromise = null; throw e; });
    }
    return workerPromise;
  }

  async function readDigits(canvas) {
    const w = await getWorker();
    const { data } = await w.recognize(canvas);
    return { text: (data.text || '').trim(), conf: data.confidence || 0 };
  }

  global.ScoreOCR = { readDigits, warmup: () => getWorker().then(() => true, () => false) };
})(window);
