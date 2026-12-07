'use client';

import { useEffect, useState, use, useRef } from 'react';
import Link from 'next/link';
import { novelApi, useNovelWorkbench } from '../../../novel-context';

export default function WorkChapterWritePage({ params }) {
  const { id } = use(params);
  const { selectedModel, refreshWorks, referenceBooks } = useNovelWorkbench();

  const [work, setWork] = useState(null);
  const [chapterId, setChapterId] = useState('');
  const [chapterDetail, setChapterDetail] = useState(null);
  const [instruction, setInstruction] = useState('');
  const [selectedRefIds, setSelectedRefIds] = useState([]);
  const [referenceQuery, setReferenceQuery] = useState('');
  const [stageLabel, setStageLabel] = useState('');
  const [streamText, setStreamText] = useState('');
  const [activeDraft, setActiveDraft] = useState(null);
  const [editBody, setEditBody] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const abortRef = useRef(null);

  async function openChapter(cId) {
    setChapterId(cId);
    setActiveDraft(null);
    setStreamText('');
    setStageLabel('');
    setError('');
    const detail = await novelApi(`/writing/works/${id}/chapters/${cId}`);
    setChapterDetail(detail);
    setEditBody(detail.activeBody || '');
    setEditSummary(detail.summary || '');
  }

  useEffect(() => {
    let active = true;
    (async () => {
      setError('');
      try {
        const detail = await novelApi(`/writing/works/${id}`);
        if (!active) return;
        setWork(detail);
        if (detail.chapters.length) {
          const first = detail.chapters[0];
          setChapterId(first.id);
          const ch = await novelApi(`/writing/works/${id}/chapters/${first.id}`);
          if (!active) return;
          setChapterDetail(ch);
          setEditBody(ch.activeBody || '');
          setEditSummary(ch.summary || '');
        }
      } catch (err) {
        if (active) setError(err.message);
      }
    })();
    return () => { active = false; };
  }, [id]);

  async function handleGenerate() {
    if (!chapterId) return;
    setError('');
    setNotice('');
    setActiveDraft(null);
    setStreamText('');
    setStageLabel('准备中…');
    setBusy('正在起草并执行独立连续性校对…');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch(`/api/writing/works/${id}/chapters/${chapterId}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: selectedModel,
          instruction,
          referenceBookIds: selectedRefIds,
          referenceQuery,
          stream: true,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `生成失败 (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let eventName = 'message';
      let result = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('event: ')) eventName = line.slice(7).trim();
          else if (line.startsWith('data: ')) {
            const payload = JSON.parse(line.slice(6));
            if (eventName === 'stage') setStageLabel(payload.label || payload.stage);
            else if (eventName === 'delta') setStreamText(prev => prev + (payload.text || ''));
            else if (eventName === 'error') throw new Error(payload.message || '生成失败');
            else if (eventName === 'done') result = payload;
          }
        }
      }
      if (result) {
        setActiveDraft(result);
        setEditBody(result.draft);
        setEditSummary(result.review?.summary || '');
        setChapterDetail(await novelApi(`/writing/works/${id}/chapters/${chapterId}`));
        setNotice(result.review?.ok
          ? '起草与独立校对完成，未发现设定硬伤，审阅后可确认发布为正史。'
          : '起草完成，但右侧校对报告发现设定冲突，请先修改后再发布。');
      }
    } catch (err) {
      if (err.name !== 'AbortError') setError(err.message);
    } finally {
      abortRef.current = null;
      setBusy('');
      setStageLabel('');
    }
  }

  async function handleCommit(versionId) {
    if (!chapterId || !versionId) return;
    setError('');
    setBusy('正在提交为正史…');
    try {
      const res = await novelApi(`/writing/works/${id}/chapters/${chapterId}/versions/${versionId}/commit`, 'POST', {
        expectedActiveVersionId: chapterDetail?.activeVersionId ?? null,
        editedBody: editBody,
        summary: editSummary,
        canonChanged: true,
      });
      setWork(res.work);
      setChapterDetail(res.chapter);
      setActiveDraft(null);
      await refreshWorks();
      const affected = res.affectedChapters?.length
        ? `（已标记后续第 ${res.affectedChapters.map(c => c.ordinal).join('、')} 章待重审）`
        : '';
      setNotice(`✓ 第 ${res.chapter.ordinal} 章已提交为正史（v${res.work.canonRevision}）${affected}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleReject(versionId) {
    if (!chapterId || !versionId) return;
    setError('');
    setBusy('正在拒绝草稿…');
    try {
      await novelApi(`/writing/works/${id}/chapters/${chapterId}/versions/${versionId}/reject`, 'POST', {});
      setActiveDraft(null);
      setChapterDetail(await novelApi(`/writing/works/${id}/chapters/${chapterId}`));
      setNotice('已拒绝草稿，未污染作品正史。');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  if (!work) {
    return <div className="muted" style={{ fontSize: 14 }}>{error || '正在加载写作画布…'}</div>;
  }

  if (!work.chapters.length) {
    return (
      <div className="wb-card" style={{ maxWidth: 600, margin: '40px auto' }}>
        <h2 style={{ marginBottom: 8 }}>《{work.title}》还没有章节骨架</h2>
        <p className="muted" style={{ fontSize: 14, marginBottom: 16 }}>请先在「设定与大纲」锁定设定卡并拆出首批章节目标，再来专注写正文。</p>
        <Link href={`/novel/works/${id}/bible`} className="wb-btn-primary" style={{ display: 'inline-block' }}>
          前往「设定与大纲」 →
        </Link>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 1360, margin: '0 auto' }}>
      <div className="wb-page-head">
        <div>
          <h1>《{work.title}》 · 章节写作</h1>
          <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
            正史 v{work.canonRevision} · 时点隔离（写第 N 章仅注入前序 1～N-1 章定稿）
          </div>
        </div>
        <Link href={`/novel/works/${id}/bible`} className="wb-btn-secondary">
          编辑设定与大纲
        </Link>
      </div>

      {error && <div className="wb-alert wb-alert-error">{error}</div>}
      {notice && <div className="wb-alert wb-alert-ok">{notice}</div>}
      {busy && <div className="wb-alert wb-alert-info">{busy}{stageLabel ? `（${stageLabel}）` : ''}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: '195px minmax(0, 1fr) 310px', gap: 16, alignItems: 'start' }}>
        <section className="wb-card" style={{ padding: 12 }}>
          <div className="wb-label" style={{ padding: '0 4px' }}>章节目录</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {work.chapters.map(ch => (
              <button
                key={ch.id}
                type="button"
                onClick={() => openChapter(ch.id)}
                className={`nav${chapterId === ch.id ? ' active' : ''}`}
                style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2, border: '1px solid var(--line)', padding: '8px 10px' }}
              >
                <span style={{ fontSize: 13, fontWeight: 600 }}>第 {ch.ordinal} 章 {ch.title}</span>
                <span style={{ fontSize: 11, color: ch.needsReview ? '#8a5300' : ch.activeVersionId ? 'var(--green)' : 'var(--muted)' }}>
                  {ch.needsReview ? '⚠ 待重审' : ch.activeVersionId ? '✓ 已定稿' : '○ 待起草'}
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="wb-card" style={{ minWidth: 0 }}>
          {chapterDetail && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div>
                  <h2 style={{ fontSize: 18 }}>第 {chapterDetail.ordinal} 章《{chapterDetail.title}》</h2>
                  <p className="muted" style={{ marginTop: 5, fontSize: 13 }}>本章目标：{chapterDetail.goal || '自然推进剧情'}</p>
                </div>
                <button type="button" className="wb-btn-primary" disabled={Boolean(busy)} onClick={handleGenerate}>
                  起草并独立校对
                </button>
              </div>

              {chapterDetail.needsReview && (
                <div className="wb-alert wb-alert-warn" style={{ marginTop: 12, marginBottom: 0 }}>
                  ⚠ {chapterDetail.reviewReason || '前序章节已回改，请复核本章连续性。'}
                </div>
              )}

              <input
                className="wb-input"
                value={instruction}
                onChange={e => setInstruction(e.target.value)}
                placeholder="本轮起草补充指令（可选，如：对话更克制、结尾留钩子）"
                style={{ marginTop: 12 }}
              />

              {busy && streamText && (
                <div style={{ marginTop: 14, padding: 14, borderRadius: 8, background: 'var(--soft)', border: '1px solid var(--line)', whiteSpace: 'pre-wrap', fontSize: 14.5, lineHeight: 1.85 }}>
                  {streamText}
                </div>
              )}

              {(activeDraft || chapterDetail.activeBody) ? (
                <div style={{ marginTop: 14 }}>
                  <label className="wb-label">
                    {activeDraft ? '待确认草稿正文（可修改后再确认入正史）' : '当前已定稿正史正文'}
                  </label>
                  <textarea
                    className="wb-textarea"
                    rows={18}
                    value={editBody}
                    onChange={e => setEditBody(e.target.value)}
                    style={{ fontSize: 14.5, lineHeight: 1.85 }}
                  />
                  <label className="wb-label" style={{ marginTop: 12 }}>
                    本章剧情摘要（供下一章确定性装配）
                  </label>
                  <input className="wb-input" value={editSummary} onChange={e => setEditSummary(e.target.value)} />
                  <div style={{ marginTop: 14, display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                    {activeDraft && (
                      <button type="button" className="wb-btn-secondary" disabled={Boolean(busy)} onClick={() => handleReject(activeDraft.version.id)}>
                        拒绝草稿
                      </button>
                    )}
                    <button
                      type="button"
                      className="wb-btn-primary"
                      disabled={Boolean(busy) || !(activeDraft?.version?.id || chapterDetail.activeVersionId)}
                      onClick={() => handleCommit(activeDraft?.version?.id || chapterDetail.activeVersionId)}
                    >
                      {activeDraft ? '确认发布为正史' : '保存修订并更新正史'}
                    </button>
                  </div>
                </div>
              ) : (
                !busy && (
                  <div className="muted" style={{ marginTop: 20, padding: '44px 16px', textAlign: 'center', fontSize: 13.5, background: 'var(--soft)', borderRadius: 8, border: '1px dashed var(--line)' }}>
                    点击右上角 <strong>「起草并独立校对」</strong>，开始生成第 {chapterDetail.ordinal} 章草稿。
                  </div>
                )
              )}
            </>
          )}
        </section>

        <aside style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className="wb-card" style={{ padding: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>📚 参考书库借鉴（只读）</div>
            {referenceBooks.length ? (
              <>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: selectedRefIds.length ? 8 : 0 }}>
                  {referenceBooks.map(book => {
                    const checked = selectedRefIds.includes(book.id);
                    return (
                      <label key={book.id} className={`wb-pill${checked ? ' active' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setSelectedRefIds(prev => checked ? prev.filter(x => x !== book.id) : [...prev, book.id].slice(0, 3))}
                          style={{ display: 'none' }}
                        />
                        《{book.title}》
                      </label>
                    );
                  })}
                </div>
                {selectedRefIds.length > 0 && (
                  <input
                    className="wb-input"
                    style={{ padding: '6px 9px', fontSize: 12.5 }}
                    value={referenceQuery}
                    onChange={e => setReferenceQuery(e.target.value)}
                    placeholder="检索场景/语言关键词（可选）…"
                  />
                )}
              </>
            ) : (
              <div className="muted" style={{ fontSize: 12.5 }}>暂无已索引参考书。</div>
            )}
          </section>

          <section className="wb-card" style={{ padding: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>🔍 独立上下文校对</div>
            {!activeDraft?.review ? (
              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                每次起草完成后，系统会自动用全新无历史上下文对照设定卡与前文进行硬伤核查。
              </div>
            ) : (
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: activeDraft.review.ok ? 'var(--green)' : '#9b1c1c', marginBottom: 6 }}>
                  {activeDraft.review.ok ? '✓ 未发现阻断性设定冲突' : `✕ 发现 ${activeDraft.review.blocking.length} 项硬伤冲突`}
                </div>
                <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                  正史基准 v{activeDraft.manifest?.baseCanonRevision} · 注入前序 {activeDraft.manifest?.includedChapters?.length ?? 0} 章
                </div>
                {activeDraft.review.blocking.map((b, i) => (
                  <div key={i} className="wb-alert wb-alert-error" style={{ padding: 8, marginBottom: 6, fontSize: 12 }}>
                    <strong>[{b.rule}]</strong> {b.detail}
                    {b.quote && <div style={{ marginTop: 3 }}>“{b.quote}”</div>}
                  </div>
                ))}
                {activeDraft.review.advisory.map((a, i) => (
                  <div key={i} style={{ padding: 8, marginBottom: 6, borderRadius: 6, background: 'var(--soft)', border: '1px solid var(--line)', fontSize: 12 }}>
                    <strong>{a.topic}</strong>：{a.detail}
                  </div>
                ))}
                {activeDraft.manifest?.references?.length > 0 && (
                  <details style={{ marginTop: 8, fontSize: 12 }}>
                    <summary style={{ cursor: 'pointer', fontWeight: 600 }}>本次借鉴参考片段（{activeDraft.manifest.references.length}）</summary>
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {activeDraft.manifest.references.map(ref => (
                        <div key={ref.id} style={{ padding: 7, borderRadius: 6, background: 'var(--soft)', border: '1px solid var(--line)' }}>
                          <strong>{ref.title}</strong>
                          <div className="muted" style={{ marginTop: 2 }}>{ref.snippet}…</div>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}
          </section>

          {chapterDetail?.versions?.length > 0 && (
            <section className="wb-card" style={{ padding: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>版本记录（{chapterDetail.versions.length}）</div>
              <div className="muted" style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
                {chapterDetail.versions.map(v => (
                  <div key={v.id} style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span><code>{v.id.slice(0, 8)}</code> · {v.status === 'committed' ? '✓ 定稿' : v.status === 'rejected' ? '✕ 拒绝' : '○ 草稿'}</span>
                    <span>{v.charCount} 字</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
