'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useApp } from '../lib/app-context';
import { ModelSwitcher } from './model-switcher';
import { SettingsDialog } from './settings-dialog';
import { AccountGate } from './account-gate';

export function AppShell({ children }) {
  const pathname = usePathname() || '/novel/ideation';
  const {
    loaded,
    authBlocked,
    models,
    selectedModel,
    setSelectedModel,
    works,
  } = useApp();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const isPublicAbout = pathname === '/about';

  if (isPublicAbout && (!loaded || authBlocked)) {
    return (
      <div className="wb-shell">
        <header className="top">
          <div className="brand">
            <span className="mark" aria-hidden="true">墨</span>
            <Link href="/about" className="wb-brand-link">小墨</Link>
          </div>
          <div className="tools">
            <Link href="/novel/ideation" className="button secondary">
              登录 / 进入工作台
            </Link>
          </div>
        </header>
        <div className="wb-content wb-public-content">
          {children}
        </div>
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="wb-shell">
        <header className="top">
          <div className="brand">
            <span className="mark" aria-hidden="true">墨</span>
            <span>小墨</span>
          </div>
        </header>
        <div className="wb-empty-state">正在加载创作工作台…</div>
      </div>
    );
  }

  if (authBlocked) {
    return <AccountGate />;
  }

  return (
    <div className="wb-shell">
      <header className="top">
        <div className="brand">
          <span className="mark" aria-hidden="true">墨</span>
          <Link href="/novel/ideation" className="wb-brand-link">
            小墨
          </Link>
        </div>

        <div className="tools">
          <ModelSwitcher
            models={models}
            value={selectedModel}
            onChange={key => { void setSelectedModel(key); }}
          />
        </div>
      </header>

      <div className="wb-body">
        <aside className="rail">
          <section className="rail-group">
            <h2>创作流程</h2>
            <Link
              href="/novel/ideation"
              className={`nav${pathname === '/novel/ideation' ? ' active' : ''}`}
            >
              💡 灵感立项
            </Link>
            <Link
              href="/novel/research"
              className={`nav${pathname === '/novel/research' ? ' active' : ''}`}
            >
              📚 拆书研究
            </Link>
          </section>

          <section className="rail-group">
            <h2>我的原创作品 ({works.length})</h2>
            {works.length === 0 ? (
              <p className="muted wb-rail-hint">
                在「灵感立项」聊出方向后，点击创建即可开始写书。
              </p>
            ) : (
              <div className="wb-work-list">
                {works.map(w => {
                  const activeBible = pathname === `/novel/works/${w.id}/bible`;
                  const activeWrite = pathname === `/novel/works/${w.id}/write`;
                  const activeWork = activeBible || activeWrite;
                  return (
                    <div key={w.id} className={`wb-work-item${activeWork ? ' active' : ''}`}>
                      <div className="wb-work-title" title={w.title}>{w.title}</div>
                      <div className="wb-work-sub">
                        <Link
                          href={`/novel/works/${w.id}/bible`}
                          className={`nav wb-sub-link${activeBible ? ' active' : ''}`}
                        >
                          ① 设定与大纲
                        </Link>
                        <Link
                          href={`/novel/works/${w.id}/write`}
                          className={`nav wb-sub-link${activeWrite ? ' active' : ''}`}
                        >
                          ② 章节写作
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="rail-footer">
            <Link href="/about" className={`nav${pathname === '/about' ? ' active' : ''}`}>
              📘 架构与更新
            </Link>
            <button type="button" className="nav" onClick={() => setSettingsOpen(true)}>
              ⚙ 设置
            </button>
          </div>
        </aside>

        <div className="wb-content">
          {children}
        </div>
      </div>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
