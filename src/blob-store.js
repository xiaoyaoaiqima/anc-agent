import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export function blobKey(data) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  return `blobs/${sha256.slice(0, 2)}/${sha256}`;
}

export function contentDisposition(disposition, filename) {
  const mode = disposition === 'attachment' ? 'attachment' : 'inline';
  const safe = String(filename || 'file').replace(/["\\\r\n]/g, '_');
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

function isNotFound(error) {
  return error?.name === 'NoSuchKey' || error?.Code === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404;
}

export function createBlobStore(options = {}) {
  const endpoint = options.endpoint !== undefined ? options.endpoint : process.env.S3_ENDPOINT;
  if (endpoint) {
    const bucket = options.bucket ?? process.env.S3_BUCKET;
    const region = options.region ?? process.env.S3_REGION ?? 'auto';
    const accessKeyId = options.accessKeyId ?? process.env.S3_ACCESS_KEY_ID;
    const secretAccessKey = options.secretAccessKey ?? process.env.S3_SECRET_ACCESS_KEY;
    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('已配置 S3_ENDPOINT，但缺少 S3_BUCKET、S3_ACCESS_KEY_ID 或 S3_SECRET_ACCESS_KEY。');
    }
    const client = options.client ?? new S3Client({
      region,
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
    });
    return {
      mode: 's3',
      bucket,
      async put(data, { contentType } = {}) {
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
        const sha256 = createHash('sha256').update(buffer).digest('hex');
        const key = `blobs/${sha256.slice(0, 2)}/${sha256}`;
        await client.send(new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buffer,
          ...(contentType ? { ContentType: contentType } : {}),
        }));
        return { key, sha256, size: buffer.length };
      },
      async get(key) {
        try {
          const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
          const bytes = await response.Body.transformToByteArray();
          return Buffer.from(bytes);
        } catch (error) {
          if (isNotFound(error)) return null;
          throw error;
        }
      },
      async getText(key) {
        const buffer = await this.get(key);
        return buffer ? buffer.toString('utf8') : null;
      },
      async delete(key) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      },
      async presign(key, { expiresIn = 300, contentType, filename, disposition = 'inline' } = {}) {
        const command = new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          ...(contentType ? { ResponseContentType: contentType } : {}),
          ...(filename ? { ResponseContentDisposition: contentDisposition(disposition, filename) } : {}),
        });
        const url = await getSignedUrl(client, command, { expiresIn });
        return { url, expiresIn };
      },
    };
  }

  const root = resolve(
    /* turbopackIgnore: true */
    options.dir ?? process.env.ANC_BLOB_DIR ?? (process.env.VERCEL ? join(tmpdir(), 'anc-blobs') : '.data/blobs'),
  );
  const pathFor = key => {
    const stripped = String(key).replace(/^blobs\//, '');
    const target = resolve(root, stripped);
    const rel = relative(root, target);
    if (!rel || rel.startsWith('..') || rel.includes('..')) {
      throw new Error('无效的 blob key。');
    }
    return target;
  };
  return {
    mode: 'local',
    dir: root,
    async put(data) {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const sha256 = createHash('sha256').update(buffer).digest('hex');
      const key = `blobs/${sha256.slice(0, 2)}/${sha256}`;
      const target = pathFor(key);
      await mkdir(dirname(target), { recursive: true });
      const temp = `${target}.${randomUUID()}.tmp`;
      await writeFile(temp, buffer);
      await rename(temp, target);
      return { key, sha256, size: buffer.length };
    },
    async get(key) {
      try {
        return await readFile(/* turbopackIgnore: true */ pathFor(key));
      } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
      }
    },
    async getText(key) {
      const buffer = await this.get(key);
      return buffer ? buffer.toString('utf8') : null;
    },
    async delete(key) {
      await rm(pathFor(key), { force: true });
    },
    async presign() {
      return null;
    },
  };
}
