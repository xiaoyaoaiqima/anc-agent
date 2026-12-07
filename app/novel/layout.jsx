'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { NovelWorkbenchProvider, useNovelWorkbench } from './novel-context';

function NovelShell({ children }) {
  const pathname = usePathname() || '';
  const { authBlocked, models, selectedModel, setSelectedModel, works } = useNovelWorkbench();

  if (authBlocked) {
    return (
      <div className="wb-card" style={{ maxWidth: 480, margin: '80px auto' }}>
        <h2 style={{ marginBottom: 8 }}>请先登录</h2>
        <p className="muted" style={{ marginBottom: 16 }}>小说创作工作台与当前账号工作区绑定，请先在首页登录后返回。</p>
        <a href="/" className="wb-btn-primary" style={{ display: 'inline-block' }}>前往首页登录</a>
      </div>
    );
  }

  return (
    <div>
      <header className="top">
        <a className="brand" href="/" aria-label="ANC Agent 首页">
          <span className="mark">A</span>ANC Agent
        </a>
        <nav className="wb-switch" aria-label="工作台切换">
          <a href="/">品牌营销工作台</a>
          <Link href="/novel/ideation" className="active">小说创作工作台</Link>
        </nav>
        <div className="identity" style={{ marginLeft: 'auto' }}>
          <span>创作模型</span>
          <select
            className="wb-select"
            style={{ width: 'auto', padding: '5px 10px', fontSize: 13 }}
            value={selectedModel}
            onChange={e => setSelectedModel(e.target.value)}
          >
            {models.map(m => <option key={m.key} value={m.key}>{m.name}</option>)}
          </select>
        </div>
      </header>

      <div className="wb-body">
        <aside className="rail" aria-label="小说创作导航">
          <Link href="/novel/ideation" className="nav sidebar-new">
            <span aria-hidden="true">＋</span> 聊灵感 / 新建作品
          </Link>
          <div className="sidebar-scroll">
            <h2>前期筹备与参考</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 18 }}>
              <Link href="/novel/ideation" className={`nav${pathname.startsWith('/novel/ideation') ? ' active' : ''}`}>
                <span>💡 灵感立项</span>
              </Link>
              <Link href="/novel/research" className={`nav${pathname.startsWith('/novel/research') ? ' active' : ''}`}>
                <span>📚 拆书研究</span>
              </Link>
            </div>

            <h2>我的原创作品</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {works.map(item => {
                const isThisWork = pathname.startsWith(`/novel/works/${item.id}`);
                const isBible = pathname === `/novel/works/${item.id}/bible`;
                const isWrite = pathname === `/novel/works/${item.id}/write`;
                return (
                  <div key={item.id} className={`wb-work-group${isThisWork ? ' active' : ''}`}>
                    <div style={{ padding: '2px 8px 4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontWeight: 650, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>《{item.title}》</span>
                      <span className="muted" style={{ fontSize: 11.5, color: item.dirtyFromChapter !== null ? '#8a5300' : undefined, flexShrink: 0 }}>
                        {item.dirtyFromChapter !== null ? '待重审' : `${item.committedCount}/${item.chapterCount}章`}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <Link href={`/novel/works/${item.id}/bible`} className={`wb-subnav${isBible ? ' active' : ''}`}>
                        ① 设定与大纲
                      </Link>
                      <Link href={`/novel/works/${item.id}/write`} className={`wb-subnav${isWrite ? ' active' : ''}`}>
                        ② 章节写作
                      </Link>
                    </div>
                  </div>
                );
              })}
              {!works.length && (
                <p className="muted" style={{ padding: '4px 8px', fontSize: 12.5 }}>
                  还没有作品，先在「灵感立项」和 AI 聊出书名吧。
                </p>
              )}
            </div>
          </div>
        </aside>

        <div className="wb-content">
          {children}
        </div>
      </div>
    </div>
  );
}

export default function NovelLayout({ children }) {
  return (
    <NovelWorkbenchProvider>
      <NovelShell>{children}</NovelShell>
    </NovelWorkbenchProvider>
  );
}
