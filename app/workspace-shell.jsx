export function WorkspaceHeader() {
  return (
    <>
      <header className="top" id="app-header" hidden>
        <button className="secondary mobile-navigation" id="sidebar-toggle" type="button" aria-controls="workspace-sidebar" aria-expanded="false">会话</button>
        <a className="brand" href="/" aria-label="ANC Agent 首页"><span className="mark">A</span>ANC Agent</a>
        <nav className="wb-switch" aria-label="工作台切换">
          <a href="/" className="active">品牌营销工作台</a>
          <a href="/novel/ideation">小说创作工作台</a>
        </nav>
        <span className="top-label" id="active-workspace-label"></span>
        <span className="mode" id="mode">正在连接</span>
      </header>
    </>
  );
}

export function AccountGate() {
  return (
    <>
      <section className="account-gate" id="account-gate" hidden>
        <div className="account-card">
          <a className="brand" href="/" aria-label="ANC Agent 首页"><span className="mark">A</span>ANC Agent</a>
          <h1 id="account-title">登录</h1>
          <form id="account-form">
            <label>用户名<input id="account-username" name="username" required minLength="3" maxLength="40" autoComplete="username" spellCheck="false" /></label>
            <label>密码<input id="account-password" name="password" type="password" required autoComplete="current-password" /><span id="account-hint" className="muted" hidden>密码至少 8 位。</span></label>
            <label className="account-import" id="account-import" hidden><input name="importWorkspace" type="checkbox" defaultChecked />带入当前浏览器的旧工作区</label>
            <button type="submit" className="primary" id="account-submit">登录</button>
            <output id="account-message" role="status" aria-live="polite"></output>
          </form>
          <button className="quiet" type="button" id="account-switch">注册账号</button>
        </div>
      </section>
    </>
  );
}

export function WorkspaceSidebar() {
  return (
    <>
      <aside className="rail" id="workspace-sidebar" aria-label="工作区和会话">
        <button className="nav sidebar-new" type="button" id="new-session"><span aria-hidden="true">＋</span> 新建会话</button>
        <div className="sidebar-scroll">
          <h2>工作区</h2>
          <nav id="workspace-groups" aria-label="会话"></nav>
          <button type="button" className="nav" data-tab="skills" id="skills-nav">Skill 管理 <span id="pending-count"></span></button>
          <button type="button" className="nav" data-tab="knowledge">资料空间</button>
          <nav className="workspace-tools" id="workspace-tools" aria-label="品牌工作区工具">
            <button type="button" className="nav" data-tab="handoff">生文交接</button>
          </nav>
        </div>
        <div className="rail-footer">
          <button type="button" className="nav sidebar-settings" id="open-settings" aria-haspopup="dialog">
            <span aria-hidden="true">⚙</span> 设置
          </button>
        </div>
      </aside>
      <button type="button" className="sidebar-scrim" id="sidebar-scrim" aria-label="关闭侧边栏" hidden></button>
    </>
  );
}

export function RunInspector() {
  return (
    <>
      <aside className="inspector" id="inspector"><h2>运行记录</h2><div id="trace"><p className="muted">发起对话后，可在这里查看 Skill 版本、工具调用和引用来源。</p></div></aside>
    </>
  );
}
