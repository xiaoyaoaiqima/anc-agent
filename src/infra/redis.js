import Redis from 'ioredis';

let client = null;

export function redisEnabled() {
  return Boolean(process.env.REDIS_URL?.trim());
}

export function getRedis() {
  if (!redisEnabled()) return null;
  if (!client) {
    client = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: null, // required by BullMQ
      enableReadyCheck: true,
      lazyConnect: true,
    });
    client.on('error', err => {
      console.error('[redis] connection error:', err.message);
    });
  }
  return client;
}

export async function checkRedisHealth() {
  if (!redisEnabled()) return { enabled: false, status: 'disabled' };
  try {
    const start = Date.now();
    const redis = getRedis();
    if (redis.status === 'wait') await redis.connect();
    const pong = await redis.ping();
    return { enabled: true, status: pong === 'PONG' ? 'ok' : 'error', latencyMs: Date.now() - start };
  } catch (err) {
    return { enabled: true, status: 'error', error: err.message };
  }
}

export async function closeRedis() {
  if (client) {
    await client.quit().catch(() => {});
    client = null;
  }
}
