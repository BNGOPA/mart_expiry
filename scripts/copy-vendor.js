// node_modules 의 html5-qrcode 를 vendor/ 로 복사 (CDN 없이 오프라인에서도 동작하도록 앱에 포함)
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(`${root}vendor`, { recursive: true });
await copyFile(
  `${root}node_modules/html5-qrcode/html5-qrcode.min.js`,
  `${root}vendor/html5-qrcode.min.js`,
);
await copyFile(`${root}node_modules/html5-qrcode/LICENSE`, `${root}vendor/html5-qrcode.LICENSE`);
console.log('vendor/html5-qrcode.min.js 복사 완료');
