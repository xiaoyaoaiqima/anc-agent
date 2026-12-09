import { Queue } from 'bullmq';
import { getRedis, redisEnabled } from './redis.js';

export const NOVEL_QUEUE_NAME = 'novel-jobs';

let novelQueue = null;

export function getNovelQueue() {
  if (!redisEnabled()) return null;
  if (!novelQueue) {
    novelQueue = new Queue(NOVEL_QUEUE_NAME, {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: { count: 200 },
        removeOnFail: { count: 200 },
      },
    });
  }
  return novelQueue;
}

export async function enqueueNovelImport({ workspace, workId, title, blobKey }) {
  const queue = getNovelQueue();
  if (!queue) return null;
  return queue.add('import-novel', { workspace, workId, title, blobKey }, {
    jobId: `import:${workspace}:${workId}`,
  });
}

export async function enqueueCanonExtract({ workspace, workId, chapterId, ordinal }) {
  const queue = getNovelQueue();
  if (!queue) return null;
  return queue.add('extract-canon', { workspace, workId, chapterId, ordinal });
}

export async function getQueueMetrics() {
  const queue = getNovelQueue();
  if (!queue) return { enabled: false };
  try {
    const counts = await queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
    return { enabled: true, queue: NOVEL_QUEUE_NAME, ...counts };
  } catch (err) {
    return { enabled: true, status: 'error', error: err.message };
  }
}
