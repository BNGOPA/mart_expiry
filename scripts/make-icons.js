// icons/*.svg → PNG 아이콘 생성 (개발용, Playwright 크로미움 사용)
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const dir = fileURLToPath(new URL('../icons/', import.meta.url));

const jobs = [
  { svg: 'icon.svg', out: 'icon-192.png', size: 192, transparent: true },
  { svg: 'icon.svg', out: 'icon-512.png', size: 512, transparent: true },
  { svg: 'icon-maskable.svg', out: 'icon-maskable-512.png', size: 512, transparent: false },
  { svg: 'icon-maskable.svg', out: 'apple-touch-icon.png', size: 180, transparent: false },
];

const browser = await chromium.launch();
try {
  for (const job of jobs) {
    const svg = await readFile(dir + job.svg, 'utf8');
    const page = await browser.newPage({ viewport: { width: job.size, height: job.size } });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">` +
        svg.replace('<svg ', `<svg width="${job.size}" height="${job.size}" `) +
        `</body></html>`,
    );
    await page.screenshot({ path: dir + job.out, omitBackground: job.transparent });
    await page.close();
    console.log('생성:', job.out);
  }
} finally {
  await browser.close();
}
