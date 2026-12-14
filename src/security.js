import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { AppError } from './store.js';

const derivePassword = promisify(scrypt);
const sessionAge = 7 * 24 * 60 * 60 * 1000;
const loginWindow = 15 * 60 * 1000;
// Failed sign-ins per user, and failed sign-ins plus registrations per address.
const loginLimits = { user: 12, address: 30 };
const cookieName = 'anc_session';
const tokenHash = token => createHash('sha256').update(token).digest('hex');

// Fixed-window counter. take() reserves a slot and returns the count taken before it,
// untake() gives a slot back, and reset() clears the key.
export function createLimiter(windowMs, now = Date.now) {
  const entries = new Map();
  return {
    take(key) {
      const time = now();
      for (const [id, entry] of entries) if (entry.until <= time) entries.delete(id);
      const entry = entries.get(key) ?? { count: 0, until: time + windowMs };
      entries.set(key, { ...entry, count: entry.count + 1 });
      return entry.count;
    },
    untake(key) {
      const entry = entries.get(key);
      if (entry?.count > 1) entries.set(key, { ...entry, count: entry.count - 1 });
      else entries.delete(key);
    },
    reset(key) { entries.delete(key); },
  };
}

// Express reads X-Forwarded-For only from the hops it is told to trust. A public origin
// sits behind one TLS proxy unless ANC_TRUST_PROXY names another hop count or range.
export function trustProxy(configured, proxied) {
  if (!configured) return proxied ? 1 : false;
  const value = configured.trim();
  return /^\d+$/.test(value) ? Number(value) : value;
}

export function loadMasterKey(path, configured) {
  if (configured) return Buffer.from(configured, 'base64url');
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + randomBytes(12).toString('hex');
  try { return readFileSync(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  writeFileSync(temporary, randomBytes(32), { mode: 0o600, flag: 'wx' });
  try { linkSync(temporary, path); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { unlinkSync(temporary); }
  return readFileSync(path);
}

export function createVault(key) {
  if (key.length !== 32) throw new Error('API Key 加密主密钥必须为 32 字节。');
  return {
    seal(workspace, provider, secret) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(workspace + ':' + provider));
      const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
    },
    open(workspace, provider, value) {
      const bytes = Buffer.from(value, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(workspace + ':' + provider));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

export async function hashPassword(password, salt = randomBytes(16)) {
  const hash = await derivePassword(password, salt, 32);
  return salt.toString('hex') + ':' + hash.toString('hex');
}

async function checkPassword(password, saved) {
  const [salt, expected] = (saved ?? '0'.repeat(32) + ':' + '0'.repeat(64)).split(':');
  const candidate = await derivePassword(password, Buffer.from(salt, 'hex'), 32);
  return timingSafeEqual(candidate, Buffer.from(expected, 'hex')) && Boolean(saved);
}

function values(body) {
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = body?.password;
  if (!/^[a-z0-9][a-z0-9_.-]{2,39}$/.test(username)) throw new AppError(400, '用户名需为 3–40 个字母、数字或常用符号。');
  if (typeof password !== 'string' || !password) throw new AppError(400, '请填写密码。');
  return { username, password };
}

function cookie(req, key) {
  return req.headers.cookie?.match(new RegExp('(?:^|;\\s*)' + key + '=([^;]+)'))?.[1];
}

export function allowGuestAccess(env = process.env) {
  return env.NODE_ENV !== 'production' && env.ANC_REQUIRE_LOGIN !== '1';
}

export function mountAuth(api, store, { publicOrigin, allowHttpOrigin = process.env.ANC_ALLOW_HTTP_ORIGIN === '1', allowGuest = false } = {}) {
  const canonical = publicOrigin ? new URL(publicOrigin) : null;
  if (canonical && canonical.protocol !== 'https:' && !allowHttpOrigin) throw new Error('公网账号登录需要 HTTPS。');
  const failures = createLimiter(loginWindow);
  const address = req => 'ip:' + req.ip;
  const blocked = (key, limit) => failures.take(key) >= limit;
  const options = req => ({ httpOnly: true, sameSite: 'strict', secure: (canonical ? canonical.protocol === 'https:' : false) || req.secure, path: '/' });
  const findToken = req => {
    const token = cookie(req, cookieName);
    return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token) ? tokenHash(token) : null;
  };

  api.use((req, _res, next) => {
    if (canonical ? req.get('host') !== canonical.host : !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(req.hostname)) {
      throw new AppError(403, '此地址未配置账号登录。');
    }
    req.authToken = findToken(req);
    req.user = req.authToken ? store.userForSession(req.authToken) : null;
    next();
  });
  const signIn = (req, res, user) => {
    if (req.authToken) store.revokeAuthSession(req.authToken);
    const token = randomBytes(32).toString('hex');
    store.addAuthSession(tokenHash(token), user.id, Date.now() + sessionAge);
    res.cookie(cookieName, token, { ...options(req), maxAge: sessionAge });
    res.clearCookie('anc_ws', options(req));
    res.json({ username: user.username });
  };
  api.get('/auth/status', (req, res) => res.json({
    enabled: true, username: req.user?.username ?? null, readOnlyDemo: !allowGuest && !req.user,
    canImport: !req.user && store.isGuestWorkspace(cookie(req, 'anc_ws')),
  }));
  api.post('/auth/register', async (req, res) => {
    if (req.user) throw new AppError(409, '请先退出当前账号。');
    const { username, password } = values(req.body);
    if (username === 'admin') throw new AppError(403, 'admin 是系统保留账号。');
    if (password.length < 8) throw new AppError(400, '密码至少需要 8 位。');
    if (blocked(address(req), loginLimits.address)) throw new AppError(429, '注册过于频繁，请稍后再试。');
    const guest = req.body.importWorkspace === true ? cookie(req, 'anc_ws') : undefined;
    const user = store.createUser(username, await hashPassword(password), guest);
    signIn(req, res, user);
  });
  api.post('/auth/login', async (req, res) => {
    const { username, password } = values(req.body);
    const ip = address(req), name = 'user:' + username;
    if (blocked(ip, loginLimits.address) || blocked(name, loginLimits.user)) throw new AppError(429, '登录尝试过多，请稍后再试。');
    const user = store.userByName(username);
    if (!await checkPassword(password, user?.passwordHash) || user.disabled) throw new AppError(401, '用户名或密码错误。');
    // Only failures stay counted, so sign-ins from one shared address never lock each other out.
    failures.untake(ip);
    failures.reset(name);
    signIn(req, res, user);
  });
  api.post('/auth/logout', (req, res) => {
    if (req.authToken) store.revokeAuthSession(req.authToken);
    res.clearCookie(cookieName, options(req));
    res.json({ username: null });
  });
  api.use((req, _res, next) => {
    if (!req.user && !allowGuest) throw new AppError(401, '请先登录。');
    next();
  });
}
