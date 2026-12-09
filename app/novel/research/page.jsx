'use client';

import { useEffect, useRef, useState } from 'react';
import { apiJson, apiSse } from '../../lib/api';
import { useApp } from '../../lib/app-context';
import { MarkdownText } from '../../components/markdown-text';

const RESEARCH_PROMPTS = [
  '分析这本书前三章的开篇节奏和钩子设计',
  '总结主角的性格特征与说话风格，给出可借鉴的写作技巧',
  '梳理书中主要势力和核心矛盾是如何展开的',
];

export default function NovelResearchPage() {
  const { appState, refreshState, referenceBooks, refreshReferences } = useApp();
  const [tab, setTab] = useState('read');
  const [selectedBook, setSelectedBook] = useState(null);
  const [chapters, setChapters] = useState([]);
  const [chapterContent, setChapterContent] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Import TXT modal state
  const [importOpen, setImportOpen] = useState(false);
  const [importTitle, setImportTitle] = useState('');
  const [importFile, setImportFile] = useState(null);
  const [importing, setImporting] = useState(false);

  // Inline AI 拆书问答 state
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [pendingMsg, setPendingMsg] = useState('');
  const [streamText, setStreamText] = useState('');
  const [streamSteps, setStreamSteps] = useState([]);
  const chatBottomRef = useRef(null);

  const novelTurns = appState?.novel?.turns ?? [];

  useEffect(() => {
    void refreshReferences();
  }, [refreshReferences]);

  useEffect(() => {
    if (tab === 'chat') {
      chatBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [tab, novelTurns.length, streamText, pendingMsg]);

  async function openBook(book) {
    setError('');
    setSelectedBook(book);
    setChapterContent(null);
    setLoading(true);
    try {
      const detail = await apiJson(`/knowledge/novel/works/${book.id}`);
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
      const data = await apiJson(`/knowledge/novel/works/${selectedBook.id}/chapters/${ordinal}`);
      setChapterContent(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleImportTxt(e) {
    e.preventDefault();
    if (!importFile || !importTitle.trim()) return;
    setImporting(true);
    setError('');
    setNotice('');
    try {
      const text = await importFile.text();
      await apiJson('/knowledge/novel/works', 'POST', {
        title: importTitle.trim(),
        text,
      });
      setNotice(`《${importTitle.trim()}》已加入索引队列，稍后刷新即可查看章节与向量检索。`);
      setImportOpen(false);
      setImportTitle('');
      setImportFile(null);
      setTimeout(() => { void refreshReferences(); }, 1500);
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  }

  async function sendResearchChat(textOverride) {
    const message = (textOverride ?? chatInput).trim();
    if (!message || chatBusy) return;
    setError('');
    setChatBusy(true);
    setPendingMsg(message);
    setStreamText('');
    setStreamSteps([]);
    if (!textOverride) setChatInput('');

    try {
      await apiSse(
        '/novel/chat',
        { message, sessionId: 'main' },
        (event, data) => {
          if (event === 'delta' || event === 'text') {
            setStreamText(prev => prev + (data.delta || data.text || ''));
          } else if (event === 'step' || event === 'tool' || event === 'status') {
            const label = data.label || data.message || data.name || data.tool || '';
            if (label) setStreamSteps(prev => [...prev, label]);
          } else if (event === 'error') {
            throw new Error(data.message || '拆书问答失败');
          }
        }
      );
      await refreshState();
    } catch (err) {
      setError(err.message);
    } finally {
      setChatBusy(false);
      setPendingMsg('');
      setStreamText('');
      setStreamSteps([]);
    }
  }

  return (
    <div className="wb-container">
      <div className="wb-page-head">
        <div>
          <h1>📚 拆书研究库</h1>
          <p className="muted wb-mt-6 wb-text-md">
            翻阅参考长篇原文、导入新参考书，或直接通过 AI 拆书问答分析节奏、人物与结构（只读，不污染原创正史）。
          </p>
        </div>
        <div className="wb-row">
          <div className="wb-seg">
            <button
              type="button"
              className={`wb-pill${tab === 'read' ? ' active' : ''}`}
              onClick={() => setTab('read')}
            >
              📖 原文翻阅
            </button>
            <button
              type="button"
              className={`wb-pill${tab === 'chat' ? ' active' : ''}`}
              onClick={() => setTab('chat')}
            >
              💬 AI 拆书问答
            </button>
          </div>
          <button type="button" className="secondary" onClick={() => setImportOpen(true)}>
            + 导入参考小说 TXT
          </button>
        </div>
      </div>

      {error && <div className="wb-alert wb-alert-error">{error}</div>}
      {notice && <div className="wb-alert wb-alert-ok">{notice}</div>}

      {tab === 'read' ? (
        <div className="wb-research-grid">
          <section className="wb-card wb-p-14">
            <div className="wb-title-sm wb-mb-8">已索引参考书（{referenceBooks.length}）</div>
            <div className="wb-stack-sm">
              {referenceBooks.map(book => (
                <button
                  key={book.id}
                  type="button"
                  onClick={() => void openBook(book)}
                  className={`nav wb-nav-card${selectedBook?.id === book.id ? ' active' : ''}`}
                >
                  <span className="wb-work-title">《{book.title}》</span>
                  <span className="muted wb-text-xs">{book.chapters} 章 · 已向量化</span>
                </button>
              ))}
              {!referenceBooks.length && (
                <p className="muted wb-text-sm">当前未加载参考书库，可点击右上角导入 TXT。</p>
              )}
            </div>
          </section>

          <section className="wb-card wb-p-14 wb-scroll-panel">
            <div className="wb-title-sm wb-mb-8">
              {selectedBook ? `《${selectedBook.title}》目录` : '章节目录'}
            </div>
            {!selectedBook ? (
              <p className="muted wb-text-sm">在左侧选择一本书查看目录。</p>
            ) : loading && !chapters.length ? (
              <p className="muted wb-text-sm">加载目录中…</p>
            ) : (
              <div className="wb-stack-xs">
                {chapters.map(ch => (
                  <button
                    key={ch.ordinal}
                    type="button"
                    onClick={() => void readChapter(ch.ordinal)}
                    className={`nav wb-chapter-btn${chapterContent?.ordinal === ch.ordinal ? ' active' : ''}`}
                  >
                    第 {ch.ordinal} 章 {ch.title || ''}
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="wb-card wb-p-20 wb-scroll-panel">
            {!chapterContent ? (
              <p className="muted wb-text-md">选择章节后可在此阅读原文。</p>
            ) : (
              <article>
                <h2 className="wb-mb-12">
                  第 {chapterContent.ordinal} 章 {chapterContent.title || ''}
                </h2>
                <div className="wb-prose">{chapterContent.text || chapterContent.content}</div>
              </article>
            )}
          </section>
        </div>
      ) : (
        <section className="wb-card wb-research-chat">
          <div className="wb-chat-scroll">
            {novelTurns.length === 0 && !pendingMsg ? (
              <div className="wb-welcome-box">
                <h2>AI 拆书问答</h2>
                <p className="muted">
                  直接对已索引的参考小说库提问，AI 会自动检索原文片段并拆解情节、人设与写法。
                </p>
                <div className="wb-quick-list">
                  {RESEARCH_PROMPTS.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      className="wb-quick-btn"
                      onClick={() => void sendResearchChat(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="wb-thread">
                {novelTurns.map(turn => (
                  <div key={turn.id} className="wb-turn">
                    <div className="wb-bubble wb-bubble-user">
                      <div className="wb-bubble-meta">你</div>
                      <div>{turn.message}</div>
                    </div>
                    <div className="wb-bubble wb-bubble-ai">
                      <div className="wb-bubble-meta">
                        <span>拆书研究助手</span>
                        {turn.model?.name && <span className="muted"> · {turn.model.name}</span>}
                      </div>
                      <MarkdownText text={turn.answer || turn.text || ''} />
                    </div>
                  </div>
                ))}

                {pendingMsg && (
                  <div className="wb-turn">
                    <div className="wb-bubble wb-bubble-user">
                      <div className="wb-bubble-meta">你</div>
                      <div>{pendingMsg}</div>
                    </div>
                    <div className="wb-bubble wb-bubble-ai">
                      <div className="wb-bubble-meta">正在检索与分析…</div>
                      {streamSteps.length > 0 && (
                        <div className="wb-row-wrap wb-mb-8">
                          {streamSteps.map((s, i) => <span key={i} className="chip">{s}</span>)}
                        </div>
                      )}
                      {streamText ? (
                        <MarkdownText text={streamText} />
                      ) : (
                        <p className="muted">正在检索参考书片段…</p>
                      )}
                    </div>
                  </div>
                )}
                <div ref={chatBottomRef} />
              </div>
            )}
          </div>

          <form
            className="wb-chat-composer"
            onSubmit={e => { e.preventDefault(); void sendResearchChat(); }}
          >
            <textarea
              className="wb-textarea wb-composer-input"
              rows={2}
              placeholder="输入拆书问题，例如：分析主角的对话风格、总结前十章的爽点结构…"
              value={chatInput}
              disabled={chatBusy}
              onChange={e => setChatInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void sendResearchChat();
                }
              }}
            />
            <button type="submit" className="primary" disabled={chatBusy || !chatInput.trim()}>
              {chatBusy ? '分析中…' : '提问'}
            </button>
          </form>
        </section>
      )}

      {importOpen && (
        <div className="wb-modal-backdrop" onClick={() => setImportOpen(false)}>
          <div className="wb-modal-card" onClick={e => e.stopPropagation()}>
            <div className="wb-row-between wb-mb-12">
              <h3>导入参考小说 TXT</h3>
              <button type="button" className="quiet" onClick={() => setImportOpen(false)}>×</button>
            </div>
            <form className="wb-stack-sm" onSubmit={handleImportTxt}>
              <label>
                书名
                <input
                  className="wb-input"
                  placeholder="例如：凡人修仙传"
                  value={importTitle}
                  onChange={e => setImportTitle(e.target.value)}
                  required
                />
              </label>
              <label>
                TXT 文件（UTF-8）
                <input
                  type="file"
                  accept=".txt,text/plain"
                  className="wb-input"
                  onChange={e => setImportFile(e.target.files?.[0] || null)}
                  required
                />
              </label>
              <div className="wb-row">
                <button type="submit" className="primary" disabled={importing || !importFile}>
                  {importing ? '上传中…' : '上传并后台建索引'}
                </button>
                <button type="button" className="secondary" onClick={() => setImportOpen(false)}>取消</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
