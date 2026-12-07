import { randomBytes } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hashPassword } from '../src/security.js';
import { createStore } from '../src/store.js';

const databasePath = process.env.ANC_DB || '.data/anc.sqlite';
if (databasePath === ':memory:') throw new Error('管理员账号需要持久化数据库。');
const passwordPath = join(dirname(databasePath), 'admin-initial-password.txt');
mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
const store = createStore(databasePath);
try {
  if (store.userByName('admin')) throw new Error('admin 已存在，请核对现有账号。');
  const password = randomBytes(24).toString('base64url');
  const saved = await hashPassword(password);
  writeFileSync(passwordPath, password + '\n', { flag: 'wx', mode: 0o600 });
  try {
    store.createUser('admin', saved, undefined, 'admin');
  } catch (error) {
    unlinkSync(passwordPath);
    throw error;
  }
  console.log('已创建系统管理员账号 admin。');
} finally {
  store.close();
}
