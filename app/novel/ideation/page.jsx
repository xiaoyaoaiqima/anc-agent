'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { apiJson as novelApi } from '../../lib/api';
import { useApp as useNovelWorkbench } from '../../lib/app-context';
import { MarkdownText } from '../../components/markdown-text';
import { ChoicePrompt } from '../../components/choice-prompt';

const CHAT_PROMPTS = [
  '帮我想一本凡人流修仙：要一个有记忆点的书名、谨慎型主角，和有明确代价的金手指',
  '我想写民国悬疑加一点超自然元素，帮我碰撞书名、时代背景和主角人设',
  '我现在完全没灵感，先给我抛一个反套路开局（含书名、主角、金手指）咱们边聊边改',
];

export default function NovelIdeationPage() {
  const router = useRouter();
  const { selectedModel, refreshWorks, setWorkDirection } = useNovelWorkbench();
  const [mode, setMode] = useState('chat');
  const [sessions, setSessions] = useState([]);
  const [sessionId, setSessionId] = useState('');
  const [messages, setMessages] = useState([]);
  const [pendingPrompt, setPendingPrompt] = useState(null);
  const [input, setInput] = useState('');
  const [pitch, setPitch] = useState(null);
  const [pitchBibleMd, setPitchBibleMd] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualPremise, setManualPremise] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const loadSessionDetail = useCallback(async id => {
    const detail = await novelApi(`/writing/ideation/sessions/${id}`);
    setSessionId(detail.id);
    setMessages(detail.messages ?? []);
    setPendingPrompt(detail.prompt ?? null);
    setPitch(detail.pitch ?? null);
    setPitchBibleMd(detail.bibleMd || '');
  }, []);

  const refreshSessions = useCallback(async () => {
    const list = await novelApi('/writing/ideation/sessions');
    setSessions(list);
    return list;
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const list = await novelApi('/writing/ideation/sessions');
        if (!active) return;
        setSessions(list);
        if (list.length) {
          const detail = await novelApi(`/writing/ideation/sessions/${list[0].id}`);
          if (!active) return;
          setSessionId(detail.id);
          setMessages(detail.messages ?? []);
          setPendingPrompt(detail.prompt ?? null);
          setPitch(detail.pitch ?? null);
          setPitchBibleMd(detail.bibleMd || '');
        }
      } catch (err) {
        if (active && err.status !== 401) setError(err.message);
      }
    })();
    return () => { active = false; };
  }, []);

  async function createNewSession() {
    setError('');
    try {
      const created = await novelApi('/writing/ideation/sessions', 'POST', { title: '新灵感对话' });
      setSessionId(created.id);
      setMessages([]);
      setPendingPrompt(null);
      setPitch(null);
      setPitchBibleMd('');
      await refreshSessions();
      return created.id;
    } catch (err) {
      setError(err.message);
      return null;
    }
  }

  async function removeSession(id) {
    setError('');
    try {
      await novelApi(`/writing/ideation/sessions/${id}`, 'DELETE');
      const list = await refreshSessions();
      if (sessionId === id) {
        if (list.length) {
          await loadSessionDetail(list[0].id);
        } else {
          setSessionId('');
          setMessages([]);
          setPendingPrompt(null);
          setPitch(null);
          setPitchBibleMd('');
        }
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function sendBrainstorm(text) {
    const content = (text ?? input).trim();
    if (!content || busy) return;
    setError('');
    let activeSessionId = sessionId;
    if (!activeSessionId) {
      activeSessionId = await createNewSession();
      if (!activeSessionId) return;
    }
    const history = [...messages, { role: 'user', content }];
    setMessages([...history, { role: 'assistant', content: '' }]);
    setPendingPrompt(null);
    setInput('');
    setBusy('AI 立项策划正在思考…');
    try {
      const res = await fetch('/api/writing/brainstorm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: activeSessionId,
          messages: history,
          model: selectedModel,
          stream: true,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `请求失败 (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let eventName = 'message';
      let streamed = '';
      let finalResult = null;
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
            if (eventName === 'delta' && payload.text) {
              streamed += payload.text;
              setMessages([...history, { role: 'assistant', content: streamed }]);
            } else if (eventName === 'stage' && payload.label) {
              setBusy(payload.label);
            } else if (eventName === 'error') {
              throw new Error(payload.message || '灵感对话失败');
            } else if (eventName === 'done') {
              finalResult = payload;
            }
          }
        }
      }
      if (finalResult) {
        setMessages([...history, { role: 'assistant', content: finalResult.reply }]);
        setPendingPrompt(finalResult.prompt ?? null);
        if (finalResult.pitch) {
          setPitch(finalResult.pitch);
          setPitchBibleMd(finalResult.bibleMd || '');
        }
        await refreshSessions();
      }
    } catch (err) {
      setMessages(history);
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function adoptPitch() {
    if (!pitch?.title?.trim()) {
      setError('请先在左侧聊出一个书名，或在右侧立项卡中填写书名。');
      return;
    }
    setError('');
    setBusy('正在创建作品并进入「设定与大纲」…');
    try {
      const rules = (pitch.hardRules ?? []).filter(Boolean).map(r => `- ${r}`).join('\n') || '- 已确认死亡的角色不得在后续章节中活着出场。';
      const bibleMd = pitchBibleMd || [
        '## 一、世界与环境',
        `- 题材：${pitch.genre || '长篇连载'}`,
        `- 时代与格局：${pitch.setting || ''}`,
        '',
        '## 二、核心人设',
        `- 主角：${pitch.protagonist || ''}`,
        '',
        '## 三、金手指与核心卖点',
        `- 机制与边界：${pitch.goldenFinger || ''}`,
        '',
        '## 四、不可违背的硬约束',
        rules,
      ].join('\n');
      const created = await novelApi('/writing/works', 'POST', {
        title: pitch.title.trim(),
        bibleMd,
      });
      if (sessionId) {
        await novelApi(`/writing/ideation/sessions/${sessionId}`, 'PATCH', {
          title: `《${pitch.title.trim().replace(/^[《「“]|[》」”]$/g, '')}》`,
          pitch,
          bibleMd,
          adoptedWorkId: created.id,
        }).catch(() => {});
      }
      if (pitch.coreConflict) setWorkDirection(created.id, pitch.coreConflict);
      await refreshWorks();
      router.push(`/novel/works/${created.id}/bible`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function createManual(e) {
    e.preventDefault();
    if (!manualTitle.trim()) return;
    setError('');
    setBusy('正在创建作品…');
    try {
      const created = await novelApi('/writing/works', 'POST', {
        title: manualTitle.trim(),
        bibleMd: manualPremise.trim() ? `## 一、世界与环境\n- 初始构想：${manualPremise.trim()}` : '',
      });
      await refreshWorks();
      router.push(`/novel/works/${created.id}/bible`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="wb-container">
      <div className="wb-page-head">
        <div>
          <h1>💡 灵感立项</h1>
          <p className="muted wb-mt-6 wb-text-md">
            每个灵感会话都会自动落库保存；聊出满意的书名与设定后，一键采纳送入「设定与大纲」。
          </p>
        </div>
        <button type="button" className="wb-btn-secondary" onClick={() => setMode(m => m === 'chat' ? 'manual' : 'chat')}>
          {mode === 'chat' ? '已有书名，直接建书' : '← 返回聊灵感'}
        </button>
      </div>

      {error && <div className="wb-alert wb-alert-error">{error}</div>}
      {busy && <div className="wb-alert wb-alert-info">{busy}</div>}

      {mode === 'chat' ? (
        <>
          <div className="wb-session-bar">
            <button type="button" className="wb-btn-secondary wb-btn-xs" disabled={Boolean(busy)} onClick={createNewSession}>
              ＋ 新灵感会话
            </button>
            {sessions.map(s => (
              <span key={s.id} className={`wb-session-pill${s.id === sessionId ? ' active' : ''}`}>
                <button
                  type="button"
                  className="wb-session-pill-btn"
                  disabled={Boolean(busy)}
                  onClick={() => void loadSessionDetail(s.id)}
                >
                  {s.title}
                  {s.adoptedWorkId ? ' · ✓已立项' : s.messageCount ? ` (${Math.ceil(s.messageCount / 2)}轮)` : ''}
                </button>
                <button
                  type="button"
                  className="wb-session-del"
                  aria-label={`删除 ${s.title}`}
                  disabled={Boolean(busy)}
                  onClick={() => void removeSession(s.id)}
                >
                  ×
                </button>
              </span>
            ))}
            {!sessions.length && <span className="muted wb-text-xs">发第一句消息将自动创建并保存会话</span>}
          </div>

          <div className="wb-ideation-grid">
            <section className="wb-card wb-chat-card">
              <div className="wb-chat-head">
                <span>💬 灵感发散对话</span>
                <span className="chip">自动保存</span>
              </div>
              <div className="wb-chat-body">
                {!messages.length && (
                  <div>
                    <p className="muted wb-mb-12 wb-text-md">
                      灵感枯竭时，点下面任意开场白，或直接说说你想写的感觉：
                    </p>
                    <div className="wb-stack">
                      {CHAT_PROMPTS.map(prompt => (
                        <button
                          key={prompt}
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => sendBrainstorm(prompt)}
                          className="wb-btn-secondary wb-prompt-btn"
                        >
                          “{prompt}”
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {messages.map((m, idx) => (
                  <div key={idx} className={`wb-chat-bubble ${m.role} ${m.role === 'user' ? 'wb-prewrap' : 'wb-normal-wrap'}`}>
                    {m.role === 'assistant' ? (m.content ? <MarkdownText text={m.content} /> : <span className="muted">思考中…</span>) : m.content}
                  </div>
                ))}
                {!busy && messages.length > 0 && pendingPrompt && (
                  <ChoicePrompt
                    prompt={pendingPrompt}
                    disabled={Boolean(busy)}
                    onSelect={value => void sendBrainstorm(value)}
                    onRefresh={() => void sendBrainstorm('这几个选项不太满意，请再换 3 个更有记忆点的新方案供我选择')}
                  />
                )}
              </div>
              <form onSubmit={e => { e.preventDefault(); void sendBrainstorm(); }} className="wb-chat-form">
                <input
                  className="wb-input wb-flex-1"
                  value={input}
                  onChange={e => setInput(e.target.value)}
                  placeholder="继续碰撞：换个更狠的书名 / 主角改成女扮男装 / 金手指代价改重一点…"
                />
                <button type="submit" className="wb-btn-primary" disabled={Boolean(busy) || !input.trim()}>
                  发送
                </button>
              </form>
            </section>

            <section className="wb-card">
              <div className="wb-title-md wb-mb-12">📋 实时结构化立项卡</div>
              {!pitch ? (
                <div className="muted wb-placeholder-box">
                  在左侧发起对话后，AI 会自动在此实时整理并随会话一起保存：
                  <div className="wb-mt-6 wb-title-sm">书名 · 题材 · 主角人设 · 时代背景 · 金手指 · 第一卷方向</div>
                </div>
              ) : (
                <div className="wb-stack-md">
                  <div>
                    <label className="wb-label">书名</label>
                    <input className="wb-input wb-title-sm" value={pitch.title} onChange={e => { setPitch({ ...pitch, title: e.target.value }); setPitchBibleMd(''); }} />
                  </div>
                  <div>
                    <label className="wb-label">题材</label>
                    <input className="wb-input" value={pitch.genre} onChange={e => { setPitch({ ...pitch, genre: e.target.value }); setPitchBibleMd(''); }} />
                  </div>
                  <div>
                    <label className="wb-label">主角人设</label>
                    <textarea className="wb-textarea" rows={2} value={pitch.protagonist} onChange={e => { setPitch({ ...pitch, protagonist: e.target.value }); setPitchBibleMd(''); }} />
                  </div>
                  <div>
                    <label className="wb-label">时代背景与环境</label>
                    <textarea className="wb-textarea" rows={2} value={pitch.setting} onChange={e => { setPitch({ ...pitch, setting: e.target.value }); setPitchBibleMd(''); }} />
                  </div>
                  <div>
                    <label className="wb-label">金手指与代价</label>
                    <textarea className="wb-textarea" rows={2} value={pitch.goldenFinger} onChange={e => { setPitch({ ...pitch, goldenFinger: e.target.value }); setPitchBibleMd(''); }} />
                  </div>
                  <div>
                    <label className="wb-label">第一卷方向</label>
                    <textarea className="wb-textarea" rows={2} value={pitch.coreConflict} onChange={e => setPitch({ ...pitch, coreConflict: e.target.value })} />
                  </div>
                  <button
                    type="button"
                    className="wb-btn-primary wb-w-full wb-mt-6"
                    disabled={Boolean(busy) || !pitch.title.trim()}
                    onClick={adoptPitch}
                  >
                    ✨ 采纳立项，进入「设定与大纲」 →
                  </button>
                </div>
              )}
            </section>
          </div>
        </>
      ) : (
        <form onSubmit={createManual} className="wb-card wb-container-sm">
          <div className="wb-mb-14">
            <label className="wb-label">书名</label>
            <input className="wb-input" value={manualTitle} onChange={e => setManualTitle(e.target.value)} placeholder="输入已想好的书名…" />
          </div>
          <div className="wb-mb-16">
            <label className="wb-label">初始构想（可选）</label>
            <textarea className="wb-textarea" rows={3} value={manualPremise} onChange={e => setManualPremise(e.target.value)} />
          </div>
          <button type="submit" className="wb-btn-primary" disabled={Boolean(busy) || !manualTitle.trim()}>
            创建作品，进入「设定与大纲」 →
          </button>
        </form>
      )}
    </div>
  );
}
