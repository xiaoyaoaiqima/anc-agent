import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBlobStore, blobKey } from '../src/blob-store.js';
import { createNovelLibrary, quantizeInt8 } from '../src/novel-library.js';

const fakeEmbed = async texts => texts.map(text => {
  const vector = new Float32Array(512);
  vector[0] = text.length;
  vector[1] = 1;
  return vector;
});

async function waitReady(library, workspace, id, tries = 100) {
  for (let i = 0; i < tries; i++) {
    const work = library.works(workspace).find(item => item.id === id);
    if (work?.status === 'ready' || work?.status === 'failed') return work;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('导入任务没有在预期时间内结束');
}

test('blob store local fallback puts, gets, deduplicates, deletes and blocks traversal', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-blob-local-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const blobs = createBlobStore({ endpoint: '', dir: folder });
  assert.equal(blobs.mode, 'local');

  const payload = Buffer.from('hello r2 fallback');
  const first = await blobs.put(payload, { contentType: 'text/plain' });
  const second = await blobs.put(payload, { contentType: 'text/plain' });
  assert.equal(first.key, blobKey(payload));
  assert.match(first.key, /^blobs\/[0-9a-f]{2}\/[0-9a-f]{64}$/);
  assert.equal(first.key, second.key);
  assert.equal(first.size, payload.length);

  assert.deepEqual(await blobs.get(first.key), payload);
  assert.equal(await blobs.getText(first.key), 'hello r2 fallback');
  assert.equal(await blobs.presign(first.key), null);

  await blobs.delete(first.key);
  assert.equal(await blobs.get(first.key), null);
  assert.equal(await blobs.getText(first.key), null);

  await assert.rejects(() => blobs.get('../escape'), /无效的 blob key/);
});

test('blob store S3 mode sends commands and generates presigned URLs', async () => {
  const objects = new Map();
  const fakeClient = {
    async send(command) {
      const name = command.constructor.name;
      if (name === 'PutObjectCommand') {
        objects.set(command.input.Key, Buffer.from(command.input.Body));
        return {};
      }
      if (name === 'GetObjectCommand') {
        const value = objects.get(command.input.Key);
        if (!value) {
          const error = new Error('NoSuchKey');
          error.name = 'NoSuchKey';
          throw error;
        }
        return { Body: { transformToByteArray: async () => new Uint8Array(value) } };
      }
      if (name === 'DeleteObjectCommand') {
        objects.delete(command.input.Key);
        return {};
      }
      throw new Error(`Unexpected command ${name}`);
    },
  };
  const blobs = createBlobStore({
    endpoint: 'https://example.r2.cloudflarestorage.com',
    bucket: 'demo-bucket',
    region: 'auto',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    client: fakeClient,
  });
  assert.equal(blobs.mode, 's3');

  const put = await blobs.put('r2 content', { contentType: 'text/plain; charset=utf-8' });
  assert.equal(await blobs.getText(put.key), 'r2 content');
  assert.equal(await blobs.get('blobs/00/missing'), null);
  await blobs.delete(put.key);
  assert.equal(await blobs.get(put.key), null);

  // Real S3Client instance (no network call) verifies presigner builds a signed R2 URL.
  const presignStore = createBlobStore({
    endpoint: 'https://example.r2.cloudflarestorage.com',
    bucket: 'demo-bucket',
    region: 'auto',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
  });
  const signed = await presignStore.presign(put.key, {
    expiresIn: 120,
    contentType: 'application/pdf',
    filename: '出行指南.pdf',
    disposition: 'attachment',
  });
  assert.equal(signed.expiresIn, 120);
  assert.match(signed.url, /^https:\/\/demo-bucket\.example\.r2\.cloudflarestorage\.com\/blobs\//);
  assert.match(signed.url, /X-Amz-Signature=/);
  assert.match(signed.url, /X-Amz-Expires=120/);
  assert.match(signed.url, /response-content-disposition=/);
});

test('novel library stores raw text in blob store without keeping raw_text column in SQLite', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-novel-blob-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const dbPath = join(folder, 'novel.sqlite');
  const blobs = createBlobStore({ endpoint: '', dir: join(folder, 'blobs') });
  const library = createNovelLibrary({ path: dbPath, embed: fakeEmbed, blobs });
  t.after(() => library.close());

  const novelText = '第1章 起步\n　　长路漫漫。\n\n第2章 前行\n　　风起青萍之末。\n';
  const imported = await library.import('ws-1', { title: '测试长篇', text: novelText });
  const ready = await waitReady(library, 'ws-1', imported.id);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.chapterCount, 2);

  // Verify SQLite stores only raw_blob_key and has no raw_text column, and embeddings are int8 (512 bytes).
  const inspect = new DatabaseSync(dbPath);
  const columns = inspect.prepare('PRAGMA table_info(novel_versions)').all().map(col => col.name);
  assert.ok(!columns.includes('raw_text'));
  assert.ok(columns.includes('raw_blob_key'));
  const row = inspect.prepare('SELECT raw_blob_key FROM novel_versions WHERE id=?').get(imported.versionId);
  const passage = inspect.prepare('SELECT length(embedding) AS bytes FROM novel_passages LIMIT 1').get();
  inspect.close();
  assert.equal(row.raw_blob_key, blobKey(Buffer.from(novelText, 'utf8')));
  assert.equal(await blobs.getText(row.raw_blob_key), novelText);
  assert.equal(passage.bytes, 512);

  // Verify quantizeInt8 preserves full dynamic range and sign.
  const q = quantizeInt8(new Float32Array([0.2, -0.1, 0, 0.05]));
  assert.deepEqual([...q], [127, -63, 0, 32]);
});
