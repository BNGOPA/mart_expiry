// 로컬 확인용 정적 파일 서버 (의존성 없음)
//   npm start            → http://localhost:8080
//   PORT=3000 npm start  → 포트 변경
// localhost 는 브라우저가 HTTPS와 같은 "안전한 주소"로 취급하므로 PC에서 카메라·오프라인 캐시도 동작한다.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};
// 앱에 필요 없는 폴더는 내보내지 않는다
const BLOCKED = ['node_modules', 'tests', 'scripts', '.git'];

export function createServer(root = ROOT) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let path = decodeURIComponent(url.pathname);
      if (path.endsWith('/')) path += 'index.html';
      const file = normalize(join(root, path));
      const top = path.split('/').filter(Boolean)[0];
      if (!file.startsWith(root + sep) || BLOCKED.includes(top)) {
        res.writeHead(404).end('Not found');
        return;
      }
      const info = await stat(file);
      if (!info.isFile()) throw new Error('not a file');
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  createServer().listen(port, () => {
    console.log(`앱 실행 중: http://localhost:${port}`);
  });
}
