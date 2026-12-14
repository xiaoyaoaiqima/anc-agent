'use client';

import { useEffect, useRef, useState } from 'react';
import { apiJson } from '../lib/api';
import { useApp } from '../lib/app-context';

const providerNames = {
  deepseek: 'DeepSeek（对话 / 写作）',
  openai: 'OpenAI（对话 / 写作）',
  dashscope: '阿里云百炼（Embedding · text-embedding-v3）',
  siliconflow: '硅基流动（免费 Embedding · BAAI/bge-m3）',
};

export function SettingsDialog({ open, onClose, initialSection = 'models' }) {
  const dialogRef = useRef(null);
  const { appState, refreshState, allModels, selectedModel, setSelectedModel, setLoginOpen } = useApp();
  const [section, setSection] = useState(initialSection);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [keyInputs, setKeyInputs] = useState({ deepseek: '', openai: '', dashscope: '', siliconflow: '' });
  const [adminData, setAdminData] = useState(null);

  const account = appState?.account;
  const isAdmin = Boolean(account?.isAdmin);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      setNotice('');
      setSection(initialSection || 'models');
      el.showModal();
      void refreshState();
      if (isAdmin) {
        void apiJson('/admin').then(setAdminData).catch(() => {});
      }
      const timer = setTimeout(() => { void refreshState(); }, 1500);
      return () => clearTimeout(timer);
    }
    if (!open && el.open) el.close();
  }, [open, refreshState, isAdmin]);

  const host = appState?.host;
  const credentials = appState?.providerCredentials ?? [];
  const hasCredentials = credentials.length > 0;
  const brandProject = appState?.projects?.brand;
  const serverDefaultModel = allModels.find(m => m.key === brandProject?.serverDefault);
  const identities = appState?.identities ?? [];
  const currentActor = appState?.actor;

  async function handleResetDefault() {
    setBusy(true);
    setNotice('');
    try {
      await setSelectedModel(null);
      setNotice('已恢复服务端默认模型。');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleModelChange(modelKey) {
    setBusy(true);
    setNotice('');
    try {
      await setSelectedModel(modelKey);
      setNotice('全局默认模型已更新。');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveKey(provider) {
    const apiKey = keyInputs[provider]?.trim();
    if (!apiKey) return;
    setBusy(true);
    setNotice('');
    try {
      await apiJson(`/models/credentials/${provider}`, 'PUT', { apiKey });
      setKeyInputs(prev => ({ ...prev, [provider]: '' }));
      await refreshState();
      setNotice(`${providerNames[provider] ?? provider} API Key 已校验并加密保存。`);
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleClearKey(provider) {
    setBusy(true);
    setNotice('');
    try {
      await apiJson(`/models/credentials/${provider}`, 'PUT', { apiKey: null });
      await refreshState();
      setNotice(`已清除 ${providerNames[provider] ?? provider} API Key。`);
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleUser(userId, disabled) {
    setBusy(true);
    setNotice('');
    try {
      await apiJson(`/admin/users/${userId}`, 'PATCH', { disabled });
      const data = await apiJson('/admin');
      setAdminData(data);
      setNotice(disabled ? '已停用该账号。' : '已启用该账号。');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideRequest(reqId, approve) {
    setBusy(true);
    setNotice('');
    try {
      const res = await apiJson(`/admin/publication-requests/${reqId}/decide`, 'POST', { approve });
      setAdminData(prev => (prev ? { ...prev, publicationRequests: res.publicationRequests } : prev));
      await refreshState();
      setNotice(approve ? '已通过并发布全员共享。' : '已退回共享申请。');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitchIdentity(actorId) {
    setBusy(true);
    setNotice('');
    try {
      await apiJson('/identity', 'POST', { actorId });
      await refreshState();
      setNotice('已切换演示身份。');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await apiJson('/auth/logout', 'POST', {}).catch(() => {});
    window.location.href = '/';
  }

  const sectionTitles = {
    models: '模型与负载',
    credentials: 'API Key',
    admin: '用户与审批',
    account: '账号',
  };

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      aria-labelledby="app-settings-title"
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => { if (e.target === dialogRef.current) onClose(); }}
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          <h2 id="app-settings-title">设置</h2>
          <button
            type="button"
            className={`nav${section === 'models' ? ' active' : ''}`}
            onClick={() => setSection('models')}
          >模型</button>
          {hasCredentials && (
            <button
              type="button"
              className={`nav${section === 'credentials' ? ' active' : ''}`}
              onClick={() => setSection('credentials')}
            >API Key</button>
          )}
          {isAdmin && (
            <button
              type="button"
              className={`nav${section === 'admin' ? ' active' : ''}`}
              onClick={() => setSection('admin')}
            >用户管理</button>
          )}
          <button
            type="button"
            className={`nav${section === 'account' ? ' active' : ''}`}
            onClick={() => setSection('account')}
          >账号</button>
        </nav>

        <div className="settings-main">
          <div className="settings-header">
            <h2>{sectionTitles[section]}</h2>
            <button type="button" className="quiet" aria-label="关闭设置" onClick={onClose}>×</button>
          </div>
          {notice && <p className="wb-alert wb-alert-ok">{notice}</p>}

          {section === 'models' && (
            <section className="settings-pane">
              {host?.machine && (
                <div className="card wb-mb-12">
                  <strong>运行环境与本地模型负载</strong>
                  <p className="muted wb-mt-4">
                    {host.machine.cpu} · {host.machine.cores} 核 · 内存 {host.machine.ramGB} GB
                  </p>
                  {host.ollamaModels?.length > 0 && (
                    <div className="wb-row-wrap wb-mt-8">
                      {!host.ollama?.reachable ? (
                        <span className="chip">Ollama 未运行</span>
                      ) : (
                        host.ollamaModels.map(id => {
                          const info = host.ollama?.models?.find(m => m.id === id);
                          if (!info) return null;
                          const label = !info.installed
                            ? '未安装'
                            : info.loaded
                              ? (info.onGpu ? `已加载 GPU ${info.loadedGB} GB` : `已加载 ${info.loadedGB} GB（部分在 CPU）`)
                              : '已安装，未加载';
                          return (
                            <span key={id} className="chip">
                              {id} · {label}{info.sizeGB && !info.fits ? ' · 内存可能不足' : ''}
                            </span>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="cards wb-mb-16">
                <article className="card">
                  <label>
                    全局默认创作模型
                    <select
                      disabled={busy}
                      value={selectedModel}
                      onChange={e => void handleModelChange(e.target.value)}
                    >
                      {allModels.map(m => (
                        <option key={m.key} value={m.key} disabled={!m.available}>
                          {m.name}{m.available ? '' : '（未配置）'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="secondary" disabled={busy} onClick={() => void handleResetDefault()}>
                    恢复服务端默认
                  </button>
                  {serverDefaultModel && <p className="muted">服务端默认：{serverDefaultModel.name}</p>}
                </article>
              </div>

              <h3 className="section-title">模型可用状态</h3>
              <div className="cards">
                {allModels.map(m => (
                  <article key={m.key} className="card">
                    <div className="wb-row-between">
                      <strong>{m.name}</strong>
                      <span className="chip">
                        {m.available ? (m.cloud ? '云端可用' : m.mode === 'scripted' ? '内置脚本' : '本地可用') : '未配置 API Key'}
                      </span>
                    </div>
                    <p className="muted wb-text-xs wb-mt-4">{m.provider} · {m.id}</p>
                  </article>
                ))}
              </div>
            </section>
          )}

          {section === 'credentials' && hasCredentials && (
            <section className="settings-pane">
              {appState?.embedding && (
                <div className="card wb-mb-12">
                  <div className="wb-row-between">
                    <strong>当前生效的向量引擎（Embedding）</strong>
                    <span className="chip">
                      {appState.embedding.mode === 'api' ? '云端 API' : '本地模式'}
                    </span>
                  </div>
                  <p className="muted wb-text-xs wb-mt-4">
                    {appState.embedding.provider} · {appState.embedding.model}（{appState.embedding.dimensions} 维）
                  </p>
                </div>
              )}
              <div className="cards">
                {credentials.map(item => (
                  <article key={item.provider} className="card">
                    <div className="wb-row-between wb-mb-8">
                      <strong>{providerNames[item.provider] ?? item.provider}</strong>
                      <span className="chip">
                        {item.updatedAt ? '已加密存入数据库' : item.serverConfigured ? '使用服务端 Key' : '未配置'}
                      </span>
                    </div>
                    <div className="wb-row">
                      <input
                        type="password"
                        className="wb-input wb-flex-1"
                        placeholder={`输入 ${providerNames[item.provider] ?? item.provider} API Key`}
                        value={keyInputs[item.provider] || ''}
                        onChange={e => setKeyInputs(prev => ({ ...prev, [item.provider]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className="primary"
                        disabled={busy || !keyInputs[item.provider]?.trim()}
                        onClick={() => void handleSaveKey(item.provider)}
                      >校验并保存</button>
                      {item.updatedAt && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => void handleClearKey(item.provider)}
                        >清除</button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {section === 'admin' && isAdmin && (
            <section className="settings-pane">
              <h3 className="section-title">账号列表</h3>
              <div className="cards">
                {(adminData?.users ?? []).map(u => (
                  <article key={u.id} className="card">
                    <div className="wb-row-between">
                      <div>
                        <strong>{u.username}</strong>
                        <span className="muted wb-text-xs"> · {u.role === 'admin' ? '管理员' : '成员'}</span>
                      </div>
                      {u.role !== 'admin' && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => void handleToggleUser(u.id, !u.disabled)}
                        >
                          {u.disabled ? '启用' : '停用'}
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {section === 'account' && (
            <section className="settings-pane">
              <div className="card">
                {account ? (
                  <div className="account-tools wb-mb-12">
                    <strong>{account.username}{account.isAdmin ? '（管理员）' : ''}</strong>
                    <button type="button" className="secondary" onClick={handleLogout}>退出登录</button>
                  </div>
                ) : appState?.guest ? (
                  <div className="wb-mb-12">
                    <div className="account-tools wb-mb-8">
                      <strong>游客试用模式</strong>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => { onClose(); setLoginOpen(true); }}
                      >
                        登录 / 注册账号
                      </button>
                    </div>
                    <p className="muted wb-text-sm">
                      当前作品暂存在浏览器工作区；注册或登录后可永久保存作品，并在「API Key」中配置自己的模型密钥。
                    </p>
                  </div>
                ) : (
                  <div className="wb-mb-12">
                    <p className="muted wb-mb-8">当前为免登录演示工作区。</p>
                    {identities.length > 0 && (
                      <label>
                        切换演示身份
                        <select
                          disabled={busy}
                          value={currentActor?.id || ''}
                          onChange={e => void handleSwitchIdentity(e.target.value)}
                        >
                          {identities.map(id => (
                            <option key={id.id} value={id.id}>
                              {id.name}（{id.role}）
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                )}
                <p>
                  <a className="source-link" href="https://github.com/xiaoyaoaiqima/anc-agent" target="_blank" rel="noopener noreferrer">
                    ANC 源码
                  </a>
                </p>
              </div>
            </section>
          )}
        </div>
      </div>
    </dialog>
  );
}
