'use client';

import { useState } from 'react';
import Link from 'next/link';
import { apiJson } from '../lib/api';
import { useApp } from '../lib/app-context';

export function AccountGate() {
  const { authStatus, boot } = useApp();
  const [registering, setRegistering] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [importWorkspace, setImportWorkspace] = useState(true);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setMessage('');
    setBusy(true);
    try {
      await apiJson(registering ? '/auth/register' : '/auth/login', 'POST', {
        username: username.trim(),
        password,
        ...(registering && authStatus?.canImportWorkspace ? { importWorkspace } : {}),
      });
      await boot();
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="account-gate">
      <div className="account-card">
        <div className="brand"><span className="mark">墨</span>小墨</div>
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
          {registering && authStatus?.canImportWorkspace && (
            <label className="account-import">
              <input type="checkbox" checked={importWorkspace} onChange={e => setImportWorkspace(e.target.checked)} />
              带入当前浏览器的旧工作区
            </label>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {registering ? '注册并进入' : '登录'}
          </button>
          {message && <output role="status" aria-live="polite">{message}</output>}
        </form>
        <button type="button" className="quiet" onClick={() => { setRegistering(r => !r); setMessage(''); }}>
          {registering ? '已有账号？去登录' : '注册账号'}
        </button>
        <Link href="/about" className="wb-gate-about-link">
          了解「小墨」的架构设计与更新日志 →
        </Link>
      </div>
    </section>
  );
}
