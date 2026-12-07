export function MaterialReader() {
  return (
    <>
      <dialog id="material-reader" aria-labelledby="material-reader-title">
        <div className="material-reader-header">
          <div><h2 id="material-reader-title"></h2><p id="material-reader-meta" className="muted"></p></div>
          <button type="button" className="quiet" id="material-reader-close" aria-label="关闭阅读器" autoFocus>×</button>
        </div>
        <div id="material-reader-text" tabIndex="0" aria-live="polite" aria-label="资料正文"></div>
        <div className="materials-pagination material-reader-footer">
          <button type="button" className="secondary" id="material-reader-prev">上一页</button>
          <button type="button" className="secondary" id="material-reader-next">下一页</button>
        </div>
      </dialog>
    </>
  );
}

export function SettingsDialog() {
  return (
    <>
      <dialog id="settings-dialog" className="settings-dialog" aria-labelledby="settings-title">
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="设置分类">
            <h2 id="settings-title">设置</h2>
            <button type="button" className="nav" data-settings-section="settings-models">模型</button>
            <button type="button" className="nav" data-settings-section="settings-credentials" id="provider-settings-tab" hidden>API Key</button>
            <button type="button" className="nav" data-settings-section="settings-admin" id="admin-tab" hidden>用户管理</button>
            <button type="button" className="nav" data-settings-section="settings-account">账号</button>
          </nav>
          <div className="settings-main">
            <div className="settings-header"><h2 id="settings-section-title">模型</h2><button type="button" className="quiet" id="close-settings" aria-label="关闭设置" autoFocus>×</button></div>
            <p id="settings-notice" role="status" hidden></p>
            <section className="settings-pane" id="settings-models">
              <div id="host-status" className="card" hidden></div>
              <div id="model-projects" className="cards"></div>
              <h3 className="section-title">模型可用状态</h3><div id="model-catalog" className="cards"></div>
            </section>
            <section className="settings-pane" id="settings-credentials" hidden>
              <div id="provider-credentials" className="cards"></div>
            </section>
            <section className="settings-pane" id="settings-account" hidden>
              <div className="card">
                <div id="account-tools" className="account-tools" hidden><strong id="account-name"></strong><button className="secondary" type="button" id="logout">退出登录</button></div>
                <label className="identity" id="demo-identity" hidden><span>品牌演示身份</span><select id="identity" aria-label="品牌演示身份"></select></label>
                <p><a className="source-link" href="https://github.com/xiaoyaoaiqima/anc-agent" target="_blank" rel="noopener noreferrer">ANC 源码</a></p>
              </div>
            </section>
            <section className="settings-pane" id="settings-admin" hidden>
              <label>搜索用户、Skill 或申请人<input id="admin-filter" type="search" /></label>
              <h3 className="section-title">发布申请</h3><div id="admin-requests" className="cards"></div>
              <h3 className="section-title">用户</h3><div id="admin-users" className="cards"></div>
            </section>
          </div>
        </div>
      </dialog>
    </>
  );
}

export function SkillEditor() {
  return (
    <>
      <dialog id="edit-dialog"><form id="edit-form"><div className="page-head"><h2 id="edit-title">编辑 Skill</h2><button type="button" className="quiet" id="close-edit" aria-label="关闭">×</button></div>
        <label>运营方法<textarea name="instructions" rows="5" maxLength="1600" required></textarea></label>
        <label>排序方式<select name="ranking"><option value="engagement">互动表现优先</option><option value="hands-on">近期实拍优先</option></select></label>
        <div id="diff" className="diff"></div><button className="primary" id="edit-submit">保存</button></form></dialog>
    </>
  );
}
