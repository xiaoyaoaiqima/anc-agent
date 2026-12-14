'use client';

import { useState } from 'react';
import Link from 'next/link';
import { apiJson } from '../lib/api';
import { useApp } from '../lib/app-context';

export function AccountGate({ onClose } = {}) {
  const { authStatus, boot } = useApp();
  const [registering, setRegistering] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [importWorkspace, setImportWorkspace] = useState(true);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const canImport = Boolean(authStatus?.canImport || authStatus?.canImportWorkspace);

  async function handleSubmit(e) {
    e.preventDefault();
    setMessage('');
    setBusy(true);
    try {
      await apiJson(registering ? '/auth/register' : '/auth/login', 'POST', {
        username: username.trim(),
        password,
        ...(registering && canImport ? { importWorkspace } : {}),
      });
      await boot();
      onClose?.();
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={onClose ? 'wb-auth-modal-wrap' : 'account-gate'}>
      <div className="account-card" onClick={e => e.stopPropagation()}>
        <div className="wb-row-between">
          <div className="brand"><span className="mark">墨</span>小墨</div>
          {onClose && (
            <button type="button" className="quiet" aria-label="关闭登录窗口" onClick={onClose}>×</button>
          )}
        </div>
        <h1>{registering ? '注册账号' : '登录'}</h1>
        <form onSubmit={handleSubmit}>
          <label>
            用户名
            <input
              value={username}
              onChange={e => setUsername(e.target.value)}
              required
              minLength={3}
              maxLength={40}
              autoComplete="username"
              spellCheck={false}
            />
          </label>
          <label>
            密码
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              minLength={registering ? 8 : 1}
              autoComplete={registering ? 'new-password' : 'current-password'}
            />
            {registering && <span className="muted">密码至少 8 位。</span>}
          </label>
          {registering && canImport && (
            <label className="account-import">
              <input type="checkbox" checked={importWorkspace} onChange={e => setImportWorkspace(e.target.checked)} />
              带入当前游客工作区的作品与会话
            </label>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {registering ? '注册并进入' : '登录'}
          </button>
          {message && <output role="status" aria-live="polite">{message}</output>}
        </form>
        <div className="wb-row-between wb-mt-8">
          <button type="button" className="quiet" onClick={() => { setRegistering(r => !r); setMessage(''); }}>
            {registering ? '已有账号？去登录' : '注册新账号'}
          </button>
          {onClose && (
            <button type="button" className="quiet" onClick={onClose}>
              先以游客体验
            </button>
          )}
        </div>
        <Link href="/about" className="wb-gate-about-link" onClick={() => onClose?.()}>
          了解「小墨」的架构设计与更新日志 →
        </Link>
      </div>
    </section>
  );
}
