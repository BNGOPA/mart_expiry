// 테스트용 EAN-13 바코드 이미지 생성기 (의존성 없음)
//  - writeBarcodeY4M: 크롬 가짜 카메라용 영상 파일 (.y4m)
//  - writeBarcodePNG: "사진으로 스캔" 테스트용 이미지
import { writeFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** 12자리 → 체크숫자 붙인 13자리 */
export function ean13(first12) {
  const d = [...first12].map(Number);
  const sum = d.reduce((s, v, i) => s + v * (i % 2 === 0 ? 1 : 3), 0);
  return first12 + ((10 - (sum % 10)) % 10);
}

function modules(code) {
  const d = [...code].map(Number);
  const parity = PARITY[d[0]];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return bits + '101';
}

/** 흰 바탕 가운데 바코드를 그린 흑백(0~255) 이미지 */
export function renderBarcode(code, { width = 640, height = 480, moduleWidth = 4, barHeight = 200 } = {}) {
  const bits = modules(code);
  const img = new Uint8Array(width * height).fill(255);
  const x0 = Math.floor((width - bits.length * moduleWidth) / 2);
  const y0 = Math.floor((height - barHeight) / 2);
  for (let y = y0; y < y0 + barHeight; y++) {
    for (let m = 0; m < bits.length; m++) {
      if (bits[m] !== '1') continue;
      for (let k = 0; k < moduleWidth; k++) img[y * width + x0 + m * moduleWidth + k] = 0;
    }
  }
  return { img, width, height };
}

export async function writeBarcodeY4M(path, code, opts) {
  const { img, width, height } = renderBarcode(code, opts);
  const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`);
  const chroma = Buffer.alloc((width / 2) * (height / 2) * 2, 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Buffer.from(img), chroma]);
  await writeFile(path, Buffer.concat([header, frame, frame, frame]));
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

export async function writeBarcodePNG(path, code, opts) {
  const { img, width, height } = renderBarcode(code, opts);
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // 필터 없음
    Buffer.from(img.buffer, y * width, width).copy(raw, y * (width + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 비트 깊이
  ihdr[9] = 0; // 흑백
  await writeFile(
    path,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', deflateSync(raw)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]),
  );
}
