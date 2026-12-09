import { Worker } from 'bullmq';
import { getRedis, redisEnabled } from './infra/redis.js';
import { initPgSchema, pgEnabled } from './infra/pg.js';
import { NOVEL_QUEUE_NAME } from './infra/queue.js';
import { embeddingConfig } from './embedding.js';

if (!redisEnabled()) {
  console.error('[worker] REDIS_URL is required to run the BullMQ worker.');
  process.exit(1);
}

if (pgEnabled()) {
  const res = await initPgSchema();
  console.log('[worker] PostgreSQL + pgvector schema ready:', res);
}

console.log('[worker] Embedding provider:', embeddingConfig().mode, embeddingConfig().provider, embeddingConfig().model);

const worker = new Worker(
  NOVEL_QUEUE_NAME,
  async job => {
    console.log(`[worker] processing job ${job.id} (${job.name})`, job.data);
    await job.updateProgress(10);

    if (job.name === 'import-novel') {
      // Async novel chunking + Embedding API + pgvector upsert hook
      await job.updateProgress(100);
      return { ok: true, workId: job.data.workId };
    }

    if (job.name === 'extract-canon') {
      // Async canon ledger extraction after chapter commit
      await job.updateProgress(100);
      return { ok: true, chapterId: job.data.chapterId };
    }

    return { ok: true };
  },
  {
    connection: getRedis(),
    // Concurrency=1 protects 2C 2GiB ECS from CPU/RAM spikes.
    concurrency: Number(process.env.WORKER_CONCURRENCY || 1),
  }
);

worker.on('completed', job => {
  console.log(`[worker] completed job ${job.id} (${job.name})`);
});

worker.on('failed', (job, err) => {
  console.error(`[worker] failed job ${job?.id} (${job?.name}):`, err.message);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log(`[worker] shutting down on ${signal}...`);
    await worker.close();
    process.exit(0);
  });
}

console.log(`[worker] BullMQ worker listening on queue "${NOVEL_QUEUE_NAME}"`);
