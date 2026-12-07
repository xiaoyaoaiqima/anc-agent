export function BrandChat() {
  return (
    <>
      <section className="panel" id="chat">
        <div className="page-head"><div><h1 id="brand-title">运营对话</h1><p>用品牌资料和近期作品，验证运营建议。</p></div><span className="chip">Pi SDK</span></div>
        <div id="turns" className="turns" aria-live="polite"></div>
        <form id="chat-form" className="composer">
          <div className="suggestions" role="group" aria-label="快速选择 Skill">
            <button type="button" className="suggest" data-skill="creator-match" aria-pressed="false">+ 匹配达人</button>
            <button type="button" className="suggest" data-skill="sentiment" aria-pressed="false">+ 品牌舆情</button>
          </div>
          <div className="composer-input">
            <div id="selected-skill" className="selected-skill" hidden><span id="selected-skill-name"></span><button type="button" className="remove-skill" id="remove-skill" aria-label="移除 Skill 标签">×</button></div>
            <label className="sr" htmlFor="message">消息</label><textarea id="message" rows="3" maxLength="1000" placeholder="输入你的运营需求…"></textarea>
          </div>
          <div className="compose-footer">
            <div className="compose-settings">
              <label className="sr" htmlFor="skill-select">选择 Skill</label><select id="skill-select"></select>
              <div className="product-scope" role="group" aria-label="资料范围">
                <span className="scope-brand">演示品牌 A</span><span aria-hidden="true">/</span>
                <label className="sr" htmlFor="product-select">所属产品</label>
                <select id="product-select"><option value="daily">常备款</option><option value="family">家庭款</option></select>
              </div>
            </div>
            <button className="primary" id="send">发送</button>
          </div>
          <details className="example-picker"><summary>示例需求</summary><div className="suggestions"><button type="button" className="suggest" data-example="creators">达人匹配示例</button><button type="button" className="suggest" data-example="sentiment">舆情分析示例</button><button type="button" className="suggest" data-example="preference">保存筛选偏好示例</button></div></details>
        </form>
      </section>
    </>
  );
}

export function NovelChat() {
  return (
    <>
      <section className="panel" id="novel" hidden>
        <div className="page-head"><div><h1 id="novel-title">小说对话</h1><p id="novel-scope"></p></div><span className="chip">Pi SDK</span></div>
        <p id="novel-cloud-notice" className="muted" hidden>该会话的问题和相关小说片段会发送给所选云模型。</p>
        <div id="novel-turns" className="turns" aria-live="polite"></div>
        <form id="novel-form" className="composer">
          <div id="novel-books" className="suggestions" role="group" aria-label="检索作品范围" hidden></div>
          <label className="sr" htmlFor="novel-message">小说问题</label>
          <textarea id="novel-message" rows="3" required maxLength="1000" placeholder="韩立的金手指是什么？"></textarea>
          <div className="compose-footer">
            <button type="button" className="secondary" id="novel-example">试试参考作品拆解</button>
            <label className="sr" htmlFor="novel-skill-select">选择 Skill</label><select id="novel-skill-select" hidden></select>
            <button className="primary" id="novel-send">发送</button>
          </div>
        </form>
      </section>
    </>
  );
}

export function SkillLibrary() {
  return (
    <>
      <section className="panel" id="skills" hidden>
        <div className="page-head"><h1>Skill 管理</h1></div>
        <label className="sr" htmlFor="skill-filter">搜索 Skill</label><input id="skill-filter" type="search" placeholder="搜索 Skill 或所有者" />
        <div id="skill-list" className="cards"></div>
        <section id="published-skill-section" hidden><h2 className="section-title">全员共享</h2><div id="published-skill-list" className="cards"></div></section>
        <section id="proposal-section" hidden><h2 className="section-title">发布草案</h2><div id="proposals" className="cards"></div></section>
      </section>
    </>
  );
}

export function KnowledgeLibrary() {
  return (
    <>
      <section className="panel" id="knowledge" hidden>
        <div className="page-head"><h1>资料空间</h1></div>
        <div className="materials-tabs" role="group" aria-label="资料分类">
          <button type="button" className="nav" data-materials="brand" aria-pressed="true">品牌资料</button>
          <button type="button" className="nav" data-materials="novel" aria-pressed="false">《凡人修仙传》</button>
        </div>
        <div className="materials-toolbar">
          <label className="sr" htmlFor="materials-search">搜索资料</label>
          <input id="materials-search" type="search" maxLength="100" placeholder="搜索品牌资料" />
          <p id="materials-status" className="muted" aria-live="polite"></p>
        </div>
        <section id="brand-materials" aria-label="品牌资料">
          <div id="knowledge-list" className="materials-list"></div>
          <details id="knowledge-import" hidden>
            <summary>导入品牌 PDF</summary>
            <form id="knowledge-form" className="job-form">
              <label>资料标题<input name="title" maxLength="120" required /></label>
              <label>资料 ID <span className="muted">同一产品下沿用 ID，上传后生成新版本。</span><input name="key" pattern="[a-z0-9][a-z0-9-]*" required maxLength="48" placeholder="例如 daily-usage-guide" /></label>
              <label>所属产品<select name="product"><option value="daily">常备款</option><option value="family">家庭款</option></select></label>
              <label>PDF 文件（需包含文字层）<input name="file" type="file" accept="application/pdf,.pdf" required /></label>
              <button className="primary">解析并入库</button><output id="knowledge-result"></output>
            </form>
          </details>
        </section>
        <section id="novel-materials" aria-label="小说作品与章节" hidden>
          <div id="novel-works" className="cards"></div>
          <details id="novel-import"><summary>导入小说 TXT</summary>
            <form id="novel-import-form" className="job-form">
              <label>作品名 <span className="muted">默认取文件名，可修改。</span><input name="title" maxLength="120" required placeholder="例如 玄鉴仙族" /></label>
              <label>TXT 文件（UTF-8，最大 20 MB）<input name="file" type="file" accept=".txt,text/plain" required /></label>
              <button className="primary">导入并建立索引</button><output id="novel-import-result"></output>
            </form>
          </details>
          <h2 className="section-title" id="novel-chapter-heading">章节</h2>
          <div id="chapter-list" className="materials-list"></div>
          <div className="materials-pagination" id="chapter-pages" hidden>
            <button type="button" className="secondary" id="chapter-list-prev">上一页</button>
            <span id="chapter-page-number"></span>
            <button type="button" className="secondary" id="chapter-list-next">下一页</button>
          </div>
        </section>
      </section>
    </>
  );
}

export function ProductionHandoff() {
  return (
    <>
      <section className="panel" id="handoff" hidden><div className="page-head"><div><h1>生文交接</h1><p>核对配置后，将任务交给 Mock 生文接口。</p></div><span className="chip">Mock</span></div>
        <form id="job-form" className="job-form">
          <label>卖点<input name="sellingPoint" required maxLength="200" /></label><label>人设<input name="persona" required maxLength="200" /></label><label>体裁<input name="format" required maxLength="200" /></label>
          <fieldset><legend>KOC 账号</legend><label><input type="checkbox" name="creator" value="koc-xiaoman" />小满的周末</label><label><input type="checkbox" name="creator" value="koc-yuandao" />远岛的收纳簿</label><label><input type="checkbox" name="creator" value="koc-haowu" />好物放映室</label></fieldset>
          <button className="primary">确认并提交</button><output id="receipt"></output>
        </form>
      </section>
    </>
  );
}
