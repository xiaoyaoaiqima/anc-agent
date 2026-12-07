'use client';

import { useEffect, useState, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { novelApi, useNovelWorkbench } from '../../../novel-context';

export default function WorkBibleAndOutlinePage({ params }) {
  const { id } = use(params);
  const router = useRouter();
  const { selectedModel, refreshWorks, pendingDirection } = useNovelWorkbench();

  const [work, setWork] = useState(null);
  const [premise, setPremise] = useState('');
  const [bibleDraft, setBibleDraft] = useState('');
  const [direction, setDirection] = useState('');
  const [chapterCount, setChapterCount] = useState(3);
  const [outlineDraft, setOutlineDraft] = useState('');
  const [chapterPlan, setChapterPlan] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      setError('');
      try {
        const detail = await novelApi(`/writing/works/${id}`);
        if (!active) return;
        setWork(detail);
        setBibleDraft(detail.bibleMd || '');
        setOutlineDraft(detail.outlineMd || '');
        setChapterPlan(detail.chapters.map(c => ({ ordinal: c.ordinal, title: c.title, goal: c.goal })));
        if (pendingDirection[id]) setDirection(pendingDirection[id]);
      } catch (err) {
        if (active) setError(err.message);
      }
    })();
    return () => { active = false; };
  }, [id, pendingDirection]);

  async function handleProposeBible() {
    setError('');
    setNotice('');
    setBusy('AI 正在生成/重写作品设定卡…');
    try {
      const res = await novelApi(`/writing/works/${id}/propose-bible`, 'POST', {
        premise,
        model: selectedModel,
      });
      setBibleDraft(res.bibleMd);
      setNotice('已生成设定草案（尚未锁定正史）。请审阅修改后点击「确认并锁定设定卡」。');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleSaveBible() {
    if (!bibleDraft.trim()) {
      setError('设定卡不能为空。');
      return;
    }
    setError('');
    setBusy('正在锁定设定卡为正史…');
    try {
      const updated = await novelApi(`/writing/works/${id}`, 'PATCH', { bibleMd: bibleDraft });
      setWork(updated);
      await refreshWorks();
      setNotice('设定卡已锁定为正史！现在可以在下方生成并锁定情节大纲与分章目标。');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleProposeOutline() {
    setError('');
    setNotice('');
    setBusy('AI 正在基于已锁定设定规划大纲与分章…');
    try {
      const res = await novelApi(`/writing/works/${id}/propose-outline`, 'POST', {
        direction,
        chapterCount,
        model: selectedModel,
      });
      setOutlineDraft(res.outlineMd);
      setChapterPlan(res.chapters);
      setNotice('已生成大纲与分章草案！检查后点击「锁定大纲并进入章节写作」。');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleApplyOutline() {
    if (!outlineDraft.trim() || !chapterPlan.length) {
      setError('请先生成或填写大纲及至少 1 个分章目标。');
      return;
    }
    setError('');
    setBusy('正在锁定大纲并建立章节…');
    try {
      const updated = await novelApi(`/writing/works/${id}/apply-outline`, 'POST', {
        outlineMd: outlineDraft,
        chapters: chapterPlan,
      });
      setWork(updated);
      await refreshWorks();
      router.push(`/novel/works/${id}/write`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  if (!work) {
    return <div className="muted" style={{ fontSize: 14 }}>{error || '正在加载作品设定与大纲…'}</div>;
  }

  const bibleLocked = Boolean(work.bibleMd.trim());

  return (
    <div style={{ maxWidth: 1040, margin: '0 auto' }}>
      <div className="wb-page-head">
        <div>
          <h1>《{work.title}》 · 设定与大纲</h1>
          <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
            正史版本 v{work.canonRevision} · {bibleLocked ? '✓ 设定已锁定' : '待锁定设定'} · {work.chapters.length ? `已建 ${work.chapters.length} 章` : '待建章节'}
          </div>
        </div>
        {work.chapters.length > 0 && (
          <Link href={`/novel/works/${id}/write`} className="wb-btn-primary">
            前往章节写作 →
          </Link>
        )}
      </div>

      {error && <div className="wb-alert wb-alert-error">{error}</div>}
      {notice && <div className="wb-alert wb-alert-ok">{notice}</div>}
      {busy && <div className="wb-alert wb-alert-info">{busy}</div>}

      <section className="wb-card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <h2 style={{ fontSize: 16 }}>① 作品设定卡（世界环境 / 人设 / 金手指 / 硬约束）</h2>
          <span className="chip">{bibleLocked ? '已锁定正史' : '未锁定'}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <input
            className="wb-input"
            value={premise}
            onChange={e => setPremise(e.target.value)}
            placeholder="补充修改意见或新构想（可选），点右侧让 AI 重新生成设定卡…"
          />
          <button type="button" className="wb-btn-secondary" disabled={Boolean(busy)} onClick={handleProposeBible}>
            AI 生成/重写设定
          </button>
        </div>
        <textarea
          className="wb-textarea"
          rows={12}
          value={bibleDraft}
          onChange={e => setBibleDraft(e.target.value)}
          placeholder="## 一、世界与环境&#10;## 二、核心人设&#10;## 三、金手指与核心卖点&#10;## 四、不可违背的硬约束"
          style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13 }}
        />
        <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="wb-btn-primary" disabled={Boolean(busy) || !bibleDraft.trim()} onClick={handleSaveBible}>
            确认并锁定设定卡
          </button>
        </div>
      </section>

      <section className="wb-card" style={{ opacity: bibleLocked ? 1 : 0.65 }}>
        <h2 style={{ fontSize: 16, marginBottom: 12 }}>② 第一部分情节大纲与分章目标</h2>
        {!bibleLocked ? (
          <p className="muted" style={{ fontSize: 13.5 }}>请先完成并锁定上方「① 作品设定卡」，再规划情节大纲。</p>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
              <div style={{ flex: 1 }}>
                <label className="wb-label">第一部分剧情方向</label>
                <input
                  className="wb-input"
                  value={direction}
                  onChange={e => setDirection(e.target.value)}
                  placeholder="例如：前三章写主角遇险、初用金手指脱身并引出主线阴谋…"
                />
              </div>
              <div>
                <label className="wb-label">章数</label>
                <select className="wb-select" style={{ width: 'auto' }} value={chapterCount} onChange={e => setChapterCount(Number(e.target.value))}>
                  {[2, 3, 4, 5].map(n => <option key={n} value={n}>{n} 章</option>)}
                </select>
              </div>
              <button type="button" className={!outlineDraft.trim() ? 'wb-btn-primary' : 'wb-btn-secondary'} disabled={Boolean(busy)} onClick={handleProposeOutline}>
                基于设定生成大纲
              </button>
            </div>

            <textarea
              className="wb-textarea"
              rows={5}
              value={outlineDraft}
              onChange={e => setOutlineDraft(e.target.value)}
              placeholder="第一部分整体情节大纲…"
              style={{ marginBottom: 14 }}
            />

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span className="wb-label" style={{ margin: 0 }}>分章目标计划</span>
              <button
                type="button"
                className="wb-btn-secondary"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setChapterPlan(prev => [...prev, { ordinal: prev.length + 1, title: `第${prev.length + 1}章`, goal: '' }])}
              >+ 增加一章</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {chapterPlan.map((item, idx) => (
                <div key={item.ordinal} style={{ padding: 12, borderRadius: 8, border: '1px solid var(--line)', background: '#f6f8f2' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ fontSize: 13 }}>第 {item.ordinal} 章</strong>
                    <input
                      className="wb-input"
                      style={{ padding: '6px 9px' }}
                      value={item.title}
                      onChange={e => setChapterPlan(prev => prev.map((c, i) => i === idx ? { ...c, title: e.target.value } : c))}
                    />
                  </div>
                  <textarea
                    className="wb-textarea"
                    rows={2}
                    value={item.goal}
                    onChange={e => setChapterPlan(prev => prev.map((c, i) => i === idx ? { ...c, goal: e.target.value } : c))}
                  />
                </div>
              ))}
            </div>

            <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="wb-btn-primary" disabled={Boolean(busy) || !outlineDraft.trim() || !chapterPlan.length} onClick={handleApplyOutline}>
                锁定大纲并进入「章节写作」 →
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
