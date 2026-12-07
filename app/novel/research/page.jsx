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
    <div className="wb-container">
      <div className="wb-page-head">
        <div>
          <h1>📚 拆书研究库</h1>
          <p className="muted wb-mt-6 wb-text-md">
            翻阅参考长篇原文，或在「章节写作」中勾选参考书借鉴场景描写、人物语言与节奏（只读，不污染你的正史设定）。
          </p>
        </div>
        <a href="/chat/novel/main" className="wb-btn-primary">
          打开 AI 拆书问答对话 ↗
        </a>
      </div>

      {error && <div className="wb-alert wb-alert-error">{error}</div>}

      <div className="wb-research-grid">
        <section className="wb-card wb-p-14">
          <div className="wb-title-sm wb-mb-8">已索引参考书（{referenceBooks.length}）</div>
          <div className="wb-stack-sm">
            {referenceBooks.map(book => (
              <button
                key={book.id}
                type="button"
                onClick={() => openBook(book)}
                className={`nav wb-nav-card${selectedBook?.id === book.id ? ' active' : ''}`}
              >
                <span className="wb-work-title">《{book.title}》</span>
                <span className="muted wb-text-xs">{book.chapters} 章 · 已向量化</span>
              </button>
            ))}
            {!referenceBooks.length && (
              <p className="muted wb-text-sm">当前未加载参考书库。</p>
            )}
          </div>
        </section>

        <section className="wb-card wb-p-14 wb-scroll-panel">
          <div className="wb-title-sm wb-mb-8">章节目录</div>
          {!selectedBook ? (
            <p className="muted wb-text-sm">选择左侧参考书查看章节。</p>
          ) : (
            <div className="wb-stack-xs">
              {chapters.slice(0, 200).map(ch => (
                <button
                  key={ch.ordinal}
                  type="button"
                  onClick={() => readChapter(ch.ordinal)}
                  className={`nav wb-nav-compact${chapterContent?.ordinal === ch.ordinal ? ' active' : ''}`}
                >
                  <span>{ch.label} {ch.title === ch.label ? '' : ch.title}</span>
                </button>
              ))}
              {chapters.length > 200 && <div className="muted wb-text-xs wb-mt-6">仅展示前 200 章，共 {chapters.length} 章</div>}
            </div>
          )}
        </section>

        <section className="wb-card wb-reader-panel">
          {loading && <div className="muted wb-text-sm">加载中…</div>}
          {!loading && !chapterContent && (
            <div className="muted wb-text-md">
              在这里翻阅参考书原文段落，或点击右上角进入 <strong>AI 拆书问答对话</strong> 拆解写法、桥段与金手指设计。
            </div>
          )}
          {!loading && chapterContent && (
            <div>
              <h2 className="wb-title-lg wb-mb-14">{chapterContent.label} {chapterContent.title}</h2>
              <div className="wb-prewrap wb-text-lg">
                {chapterContent.text}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
