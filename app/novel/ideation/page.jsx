'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { novelApi, useNovelWorkbench } from '../novel-context';
import { MarkdownText } from '../markdown-text';

const CHAT_PROMPTS = [
  '帮我想一本凡人流修仙：要一个有记忆点的书名、谨慎型主角，和有明确代价的金手指',
  '我想写民国悬疑加一点超自然元素，帮我碰撞书名、时代背景和主角人设',
  '我现在完全没灵感，先给我抛一个反套路开局（含书名、主角、金手指）咱们边聊边改',
];

export default function NovelIdeationPage() {
  const router = useRouter();
  const { selectedModel, refreshWorks, setWorkDirection } = useNovelWorkbench();
  const [mode, setMode] = useState('chat');
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [pitch, setPitch] = useState(null);
  const [pitchBibleMd, setPitchBibleMd] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualPremise, setManualPremise] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function sendBrainstorm(text) {
    const content = (text ?? input).trim();
    if (!content || busy) return;
    setError('');
    const history = [...messages, { role: 'user', content }];
    setMessages([...history, { role: 'assistant', content: '' }]);
    setInput('');
    setBusy('AI 立项策划正在思考…');
    try {
      const res = await fetch('/api/writing/brainstorm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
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
        if (finalResult.pitch) {
          setPitch(finalResult.pitch);
          setPitchBibleMd(finalResult.bibleMd || '');
        }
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
    <div style={{ maxWidth: 1160, margin: '0 auto' }}>
      <div className="wb-page-head">
        <div>
          <h1>💡 灵感立项</h1>
          <p className="muted" style={{ marginTop: 6, fontSize: 13.5 }}>
            先通过对话自由发散书名、主角、时代背景与金手指；右侧实时收束为结构化立项卡，采纳后进入「设定与大纲」。
          </p>
        </div>
        <button type="button" className="wb-btn-secondary" onClick={() => setMode(m => m === 'chat' ? 'manual' : 'chat')}>
          {mode === 'chat' ? '已有书名，直接建书' : '← 返回聊灵感'}
        </button>
      </div>

      {error && <div className="wb-alert wb-alert-error">{error}</div>}
      {busy && <div className="wb-alert wb-alert-info">{busy}</div>}

      {mode === 'chat' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.2fr) minmax(320px, 0.8fr)', gap: 18, alignItems: 'start' }}>
          <section className="wb-card" style={{ padding: 0, display: 'flex', flexDirection: 'column', minHeight: 560, overflow: 'hidden' }}>
            <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--line)', fontWeight: 650, fontSize: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>💬 灵感发散对话</span>
              <span className="chip">立项策划 Skill</span>
            </div>
            <div style={{ flex: 1, padding: 18, overflowY: 'auto', maxHeight: 460, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {!messages.length && (
                <div>
                  <p className="muted" style={{ marginBottom: 12, fontSize: 13.5 }}>
                    灵感枯竭时，点下面任意开场白，或直接说说你想写的感觉：
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {CHAT_PROMPTS.map(prompt => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => sendBrainstorm(prompt)}
                        className="wb-btn-secondary"
                        style={{ textAlign: 'left', whiteSpace: 'normal', lineHeight: 1.55, padding: '11px 14px' }}
                      >
                        “{prompt}”
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {messages.map((m, idx) => (
                <div key={idx} className={`wb-chat-bubble ${m.role}`} style={{ whiteSpace: m.role === 'user' ? 'pre-wrap' : 'normal' }}>
                  {m.role === 'assistant' ? (m.content ? <MarkdownText text={m.content} /> : <span className="muted">思考中…</span>) : m.content}
                </div>
              ))}
            </div>
            <form
              onSubmit={e => { e.preventDefault(); void sendBrainstorm(); }}
              style={{ padding: 14, borderTop: '1px solid var(--line)', display: 'flex', gap: 8, background: 'var(--paper)' }}
            >
              <input
                className="wb-input"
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
            <div style={{ fontWeight: 700, fontSize: 14.5, marginBottom: 12 }}>📋 实时结构化立项卡</div>
            {!pitch ? (
              <div className="muted" style={{ padding: '44px 16px', textAlign: 'center', fontSize: 13, background: 'var(--soft)', borderRadius: 8, border: '1px dashed var(--line)', lineHeight: 1.8 }}>
                在左侧发起对话后，AI 会自动在此实时整理：
                <div style={{ marginTop: 6, color: 'var(--ink)', fontWeight: 600 }}>书名 · 题材 · 主角人设 · 时代背景 · 金手指 · 第一卷方向</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                <div>
                  <label className="wb-label">书名</label>
                  <input className="wb-input" style={{ fontWeight: 650 }} value={pitch.title} onChange={e => { setPitch({ ...pitch, title: e.target.value }); setPitchBibleMd(''); }} />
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
                  className="wb-btn-primary"
                  disabled={Boolean(busy) || !pitch.title.trim()}
                  onClick={adoptPitch}
                  style={{ marginTop: 6, width: '100%', padding: '11px 16px' }}
                >
                  ✨ 采纳立项，进入「设定与大纲」 →
                </button>
              </div>
            )}
          </section>
        </div>
      ) : (
        <form onSubmit={createManual} className="wb-card" style={{ maxWidth: 620 }}>
          <div style={{ marginBottom: 14 }}>
            <label className="wb-label">书名</label>
            <input className="wb-input" value={manualTitle} onChange={e => setManualTitle(e.target.value)} placeholder="输入已想好的书名…" />
          </div>
          <div style={{ marginBottom: 16 }}>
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
