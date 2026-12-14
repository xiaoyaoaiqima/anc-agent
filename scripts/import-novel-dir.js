import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { createNovelLibrary, decodeNovelText } from '../src/novel-library.js';

// Batch-imports every TXT under a directory into the novel library.
// Usage: node scripts/import-novel-dir.js <dir> [--db <library.sqlite>] [--dry-run] [--force]
//
// 目录约定：<大类-子类>/书名-作者.txt。书名取文件名最后一个 "-" 之前的部分，
// 因此 "修仙-凡人流/凡人修仙传-忘语.txt" 导入为《凡人修仙传》。
// 已入库且 ready 的同名作品默认跳过；--force 时改为追加新版本。
const args = process.argv.slice(2);
const root = args.find(arg => !arg.startsWith('--'));
const option = name => {
  const index = args.indexOf('--' + name);
  return index === -1 ? undefined : args[index + 1];
};
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
if (!root) {
  console.error('用法：node scripts/import-novel-dir.js <dir> [--db <library.sqlite>] [--dry-run] [--force]');
  process.exit(1);
}
const path = option('db') || process.env.ANC_NOVEL_LIBRARY || '.data/novel.sqlite.library';
const MAX_BYTES = 20 * 1024 * 1024;

const walk = (dir, found = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else if (/\.txt$/i.test(entry.name)) found.push(full);
  }
  return found;
};

// "凡人修仙传-忘语.txt" → 书名《凡人修仙传》；没有 "-" 时整段即书名。
const titleOf = file => basename(file).replace(/\.txt$/i, '').replace(/[-－]\s*[^-－]*$/, '').trim();

const files = walk(resolve(root)).sort();
if (!files.length) {
  console.error(`目录下没有 TXT：${resolve(root)}`);
  process.exit(1);
}

const library = createNovelLibrary({ path });
const existing = new Map(library.works('').map(work => [work.title, work]));
const plan = [];
for (const file of files) {
  const title = titleOf(file);
  const size = statSync(file).size;
  const work = existing.get(title);
  const reason = size > MAX_BYTES ? `超过 20 MB（${(size / 1048576).toFixed(1)} MB）`
    : work?.status === 'ready' && !force ? '已入库'
      : work ? (force ? `追加新版本（现有 ${work.chapterCount} 章）` : `重新导入（现有状态 ${work.status}）`)
        : '新书';
  plan.push({ file, title, size, action: reason });
}

// 先小后大：小书几分钟就能读，不会让一本千万字的长篇挡住整批。
plan.sort((a, b) => a.size - b.size);

console.log(`扫描 ${plan.length} 个文件 → ${path}`);
for (const item of plan) console.log(`  ${item.action.padEnd(18, ' ')} ${item.title}  ${(item.size / 1048576).toFixed(1)} MB  (${relative(resolve(root), item.file)})`);
if (dryRun) { library.close(); process.exit(0); }

const results = [];
for (const item of plan) {
  if (item.action.startsWith('超过') || item.action === '已入库') {
    results.push({ title: item.title, outcome: item.action });
    continue;
  }
  const { text, charset } = decodeNovelText(readFileSync(item.file));
  console.log(`\n导入《${item.title}》（${charset}，${text.length} 字）…`);
  const started = Date.now();
  const created = await library.import('', { title: item.title, text });
  let stage = '';
  for (;;) {
    await new Promise(done => setTimeout(done, 2000));
    const work = library.works('').find(candidate => candidate.id === created.id);
    if (!work) throw new Error(`《${item.title}》导入后作品记录消失。`);
    if (work.stage !== stage) { stage = work.stage; console.log(`  [${Math.round((Date.now() - started) / 1000)}s] ${stage ?? ''}`); }
    if (work.status === 'ready') {
      console.log(`  完成：${work.chapterCount} 章，${work.passages} 个检索块，${Math.round((Date.now() - started) / 1000)}s`);
      results.push({ title: item.title, outcome: `${work.chapterCount} 章 / ${work.passages} 块` });
      break;
    }
    if (work.status === 'failed') {
      console.error(`  失败：${work.error}`);
      results.push({ title: item.title, outcome: `失败：${work.error}` });
      break;
    }
  }
}

console.log('\n汇总');
for (const item of results) console.log(`  ${item.title.padEnd(16, ' ')} ${item.outcome}`);
const works = library.works('');
console.log(`\n书库现有 ${works.length} 部：${works.map(work => `${work.title}(${work.chapterCount})`).join(' / ')}`);
library.close();
