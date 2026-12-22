// 간단한 정적 서버: node serve.js [port]  → http://localhost:port (같은 Wi-Fi 기기는 PC IP로 접속)
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..', 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json', '.gz': 'application/gzip',
  '.wasm': 'application/wasm', '.json': 'application/json' };
function start(port = 0) {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(buf);
      });
    });
    srv.listen(port, () => resolve(srv));
  });
}
module.exports = { start };
if (require.main === module) {
  const port = +process.argv[2] || 8080;
  start(port).then(() => {
    const ips = Object.values(require('os').networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log(`뮤즈 이음 서버 실행 중: http://localhost:${port}`);
    ips.forEach(ip => console.log(`  같은 Wi-Fi 기기: http://${ip}:${port}`));
  });
}
