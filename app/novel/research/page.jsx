'use client';

import { useEffect, useState } from 'react';
import { novelApi, useNovelWorkbench } from '../novel-context';

export default function NovelResearchPage() {
  const { referenceBooks, refreshReferences } = useNovelWorkbench();
  const [selectedBook, setSelectedBook] = useState(null);
  const [chapters, setChapters] = useState([]);
  const [chapterContent, setChapterContent] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void refreshReferences();
  }, [refreshReferences]);

  async function openBook(book) {
    setError('');
    setSelectedBook(book);
    setChapterContent(null);
    setLoading(true);
    try {
      const detail = await novelApi(`/knowledge/novel/works/${book.id}`);
      setChapters(detail.chapters ?? []);
    } catch (err) {
      setError(err.message);
      setChapters([]);
    } finally {
      setLoading(false);
    }
  }

  async function readChapter(ordinal) {
    if (!selectedBook) return;
    setError('');
    setLoading(true);
    try {
      const data = await novelApi(`/knowledge/novel/works/${selectedBook.id}/chapters/${ordinal}`);
      setChapterContent(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ maxWidth: 1180, margin: '0 auto' }}>
      <div className="wb-page-head">
        <div>
          <h1>📚 拆书研究库</h1>
          <p className="muted" style={{ marginTop: 6, fontSize: 13.5 }}>
            翻阅参考长篇原文，或在「章节写作」中勾选参考书借鉴场景描写、人物语言与节奏（只读，不污染你的正史设定）。
          </p>
        </div>
        <a href="/chat/novel/main" className="wb-btn-primary">
          打开 AI 拆书问答对话 ↗
        </a>
      </div>

      {error && <div className="wb-alert wb-alert-error">{error}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: '250px 240px minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <section className="wb-card" style={{ padding: 14 }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>已索引参考书（{referenceBooks.length}）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {referenceBooks.map(book => (
              <button
                key={book.id}
                type="button"
                onClick={() => openBook(book)}
                className={`nav${selectedBook?.id === book.id ? ' active' : ''}`}
                style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 3, border: '1px solid var(--line)' }}
              >
                <span style={{ fontWeight: 650, fontSize: 13.5 }}>《{book.title}》</span>
                <span className="muted" style={{ fontSize: 11.5 }}>{book.chapters} 章 · 已向量化</span>
              </button>
            ))}
            {!referenceBooks.length && (
              <p className="muted" style={{ fontSize: 12.5 }}>当前未加载参考书库。</p>
            )}
          </div>
        </section>

        <section className="wb-card" style={{ padding: 14, maxHeight: '72vh', overflowY: 'auto' }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>章节目录</div>
          {!selectedBook ? (
            <p className="muted" style={{ fontSize: 12.5 }}>选择左侧参考书查看章节。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {chapters.slice(0, 200).map(ch => (
                <button
                  key={ch.ordinal}
                  type="button"
                  onClick={() => readChapter(ch.ordinal)}
                  className={`nav${chapterContent?.ordinal === ch.ordinal ? ' active' : ''}`}
                  style={{ padding: '7px 9px', fontSize: 12.5, fontWeight: 500 }}
                >
                  <span>{ch.label} {ch.title === ch.label ? '' : ch.title}</span>
                </button>
              ))}
              {chapters.length > 200 && <div className="muted" style={{ fontSize: 11.5, padding: 6 }}>仅展示前 200 章，共 {chapters.length} 章</div>}
            </div>
          )}
        </section>

        <section className="wb-card" style={{ minHeight: 440 }}>
          {loading && <div className="muted" style={{ fontSize: 13 }}>加载中…</div>}
          {!loading && !chapterContent && (
            <div className="muted" style={{ fontSize: 13.5, lineHeight: 1.8 }}>
              在这里翻阅参考书原文段落，或点击右上角进入 <strong>AI 拆书问答对话</strong> 拆解写法、桥段与金手指设计。
            </div>
          )}
          {!loading && chapterContent && (
            <div>
              <h2 style={{ marginBottom: 14, fontSize: 17 }}>{chapterContent.label} {chapterContent.title}</h2>
              <div style={{ whiteSpace: 'pre-wrap', fontSize: 14.5, lineHeight: 1.9 }}>
                {chapterContent.text}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
