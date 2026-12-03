import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { AppError } from './store.js';

const require = createRequire(import.meta.url);
const assetDirectory = dirname(require.resolve('pdfjs-dist/package.json'));

export async function parsePdf(bytes) {
  if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new AppError(400, 'PDF 需小于 2 MB。');
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new AppError(400, '文件不是有效的 PDF。');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: join(assetDirectory, 'cmaps') + sep,
    cMapPacked: true,
    standardFontDataUrl: join(assetDirectory, 'standard_fonts') + sep,
    useSystemFonts: false,
    stopAtErrors: true,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 30) throw new AppError(400, '演示版单份 PDF 最多 30 页。');
    const pages = [];
    for (let page = 1; page <= doc.numPages; page++) {
      const pdfPage = await doc.getPage(page);
      const content = await pdfPage.getTextContent();
      const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')
        .join('').replace(/[ \t]+/g, ' ').trim();
      if (text) pages.push({ page, text });
    }
    if (!pages.length) throw new AppError(422, 'PDF 没有可提取的文字层。扫描件需先做 OCR。');
    if (pages.reduce((size, item) => size + item.text.length, 0) > 60000) {
      throw new AppError(400, 'PDF 提取文本超过 6 万字。');
    }
    return { pageCount: doc.numPages, pages };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(422, 'PDF 无法解析，请检查文件是否加密或损坏。');
  } finally {
    await task.destroy();
  }
}

export function splitPages(pages, size = 260, overlap = 35) {
  return pages.flatMap(({ page, text }) => {
    const chunks = [];
    const normalized = text.replace(/\s*\n\s*/g, '\n').trim();
    let start = 0;
    while (start < normalized.length) {
      let end = Math.min(start + size, normalized.length);
      if (end < normalized.length) {
        const window = normalized.slice(start + Math.floor(size / 2), end);
        const boundary = [...window.matchAll(/[。！？；.!?\n]/g)].at(-1);
        if (boundary) end = start + Math.floor(size / 2) + boundary.index + 1;
      }
      const chunk = normalized.slice(start, end).trim();
      if (chunk) chunks.push({ page, text: chunk });
      if (end >= normalized.length) break;
      start = end - overlap;
    }
    return chunks;
  });
}
