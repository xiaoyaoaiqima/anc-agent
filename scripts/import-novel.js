import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { createNovelLibrary, decodeNovelText } from '../src/novel-library.js';

// Imports a TXT into the novel library and waits for the background index to finish.
// Usage: node scripts/import-novel.js <file.txt> [--title 书名] [--db <library.sqlite>]
const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('--'));
const option = name => {
  const index = args.indexOf('--' + name);
  return index === -1 ? undefined : args[index + 1];
};
if (!file) {
  console.error('用法：node scripts/import-novel.js <file.txt> [--title 书名] [--db <library.sqlite>]');
  process.exit(1);
}
const path = option('db') || process.env.ANC_NOVEL_LIBRARY || '.data/novel.sqlite.library';
const title = option('title') || file.replace(/\.txt$/i, '').split(/[\\/]/).at(-1);
const size = statSync(file).size;
if (size > 20 * 1024 * 1024) throw new Error(`TXT 需小于 20 MB，当前 ${Math.round(size / 1048576)} MB。`);
const { text, charset } = decodeNovelText(readFileSync(resolve(file)));
console.log(`导入《${title}》到 ${path}（${(size / 1048576).toFixed(1)} MB，${charset}，${text.length} 字）…`);
const library = createNovelLibrary({ path });
// Shared scope ('') makes the work visible to every workspace, like the built-in book.
const created = await library.import('', { title, text });
console.log(`作品 ${created.id}，任务 ${created.jobId}，后台建立索引中…`);
let stage = '';
const started = Date.now();
for (;;) {
  await new Promise(resolve => setTimeout(resolve, 2000));
  const work = library.works('').find(item => item.id === created.id);
  if (!work) throw new Error('作品消失了吗？');
  if (work.stage !== stage) { stage = work.stage; console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${stage ?? ''}`); }
  if (work.status === 'ready') {
    console.log(`完成：${work.chapterCount} 章，${work.passages} 个检索块，用时 ${Math.round((Date.now() - started) / 1000)}s。`);
    break;
  }
  if (work.status === 'failed') { console.error(`失败：${work.error}`); process.exitCode = 1; break; }
}
library.close();
