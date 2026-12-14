'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { AccountGate } from './account-gate';
import './guest-demo.css';

// Fixed, original sample. Never hydrate from a workspace, library or model.
const steps = [
  {
    label: '灵感立项', title: '一座熄灯七年的灯塔，昨夜亮了。',
    source: '作者的想法', input: '我想写一个海岛悬疑故事。主角是个看不见光的人，却是全岛第一个知道灯塔亮了的人。',
    result: '立项笔记', text: '守塔人林岚失明后，靠听齿轮转动的声音修钟。台风夜，她听见停了七年的透镜转盘又转了起来。\n\n午夜前，她必须弄清是谁重启了灯塔。最后一班渡轮正朝旧航线上的暗礁驶来。',
    note: '作者选定“靠声音发现异常”这条线索，后续的设定和第一章都要守住这个视角。',
  },
  {
    label: '拆书研究', title: '怎样让读者先听见危险？',
    source: '内置参考片段 ·《夜班》', input: '售票窗里传来两声轻响。老周把找零的手缩了回来。末班车早走了，敲窗的人却还夹着一张湿票。',
    result: '拆书笔记', text: '先给声音，再写人物不合常理的反应，最后揭示反常的原因。读者会跟着人物一起追问。\n\n用在《雾灯》里，可以先让扳手停在半空，再让读者听清墙里的齿轮声。',
    note: '只借用叙事节奏。售票员和湿票不会进入《雾灯》的故事设定，校对时也不作为事实依据。',
  },
  {
    label: '设定与大纲', title: '锁定人物能知道的事',
    source: '人物设定卡 · 林岚', input: '七年前失明。修钟师，熟悉旧灯塔的机械结构。能凭齿轮声判断转盘是否启动，无法直接看见灯光。',
    result: '分章目标', text: '第一章 · 墙里的钟\n林岚在修钟铺听见每隔十二秒一次的卡顿声。她要确认声音来自山顶的灯塔。\n\n第二章 · 旧航线\n林岚联系渡轮，请船长描述灯光。船长却说自己收到了改道通知。',
    note: '起草第一章时只带入人物设定和本章目标。第二章的改道通知要留到船长开口时再揭晓。',
  },
  {
    label: '章节起草', title: '第一章 · 墙里的钟',
    source: '本章输入', input: '限知视角，跟随林岚。用一个重复的声音引出灯塔，结尾留下疑问。',
    result: '草稿 v1 · 待校对', text: '林岚的扳手停在半空。\n\n十二秒。又一声。\n\n铺子里的钟都拆了摆在桌上。她把耳朵贴向墙，听见一枚磨坏的齿牙，转过一圈，轻轻绊了一下。\n\n她望向窗外，看见白光扫过屋顶。\n\n谁把那座塔又点亮了？',
    note: '这一版还没有写入正史。下一步，独立校对会把草稿与已确认的人物设定逐条对照。',
  },
  {
    label: '独立校对', title: '她怎么会看见白光？',
    source: '冲突依据 · 人物设定卡', input: '林岚七年前失明。她可以辨认齿轮声，但无法直接看到灯光。',
    result: '发现 1 处视角冲突', text: '原句\n她望向窗外，看见白光扫过屋顶。\n\n作者修订\n“妈，天亮了？”里屋的孩子揉着眼睛问。林岚摸到盲文表，指腹下的短针还停在十一点。',
    note: '孩子的误判替代了林岚的视觉描写。转盘声和孩子的问话一起指向灯塔，保留了原本的悬念。',
  },
  {
    label: '提交正史', title: '把修订稿交给下一章',
    source: '版本记录', input: '草稿 v1 · 保留原稿和校对意见\n修订稿 v2 · 作者确认，提交为正史',
    result: '第一章定稿 · 节选', text: '她把耳朵贴向墙，听见一枚磨坏的齿牙，转过一圈，轻轻绊了一下。\n\n“妈，天亮了？”里屋的孩子揉着眼睛问。林岚摸到盲文表，指腹下的短针还停在十一点。\n\n谁把那座塔又点亮了？',
    note: '第二章沿用已提交的修订稿。若作者回改第一章，系统会标记受影响的后续章节，提醒作者复核。',
  },
];

export function GuestDemo({ canLogin }) {
  const [index, setIndex] = useState(0);
  const [login, setLogin] = useState(false);
  const dialog = useRef(null);
  const step = steps[index];
  const next = steps[index + 1];
  function go(i) {
    setIndex(i);
    window.scrollTo(0, 0);
  }
  return (
    <div className="demo">
      <header className="top">
        <Link href="/about" className="brand"><span className="mark">墨</span>小墨</Link>
        <span className="demo-badge">游客 · 只读</span>
        <div className="tools">
          <Link href="/about">关于小墨</Link>
          {canLogin && <button className="primary" onClick={() => {
            setLogin(true);
            dialog.current.showModal();
          }}>登录 / 注册</button>}
        </div>
      </header>
      <main className="demo-layout">
        <aside>
          <div className="demo-book">
            <small>内置样书　/　海岛悬疑</small>
            <strong>雾灯</strong>
            <svg viewBox="0 0 200 120" aria-hidden="true">
              <path fill="#f8e2a3" opacity=".36" d="M139 37 0 8v54l139-20Z"/>
              <path fill="#f3edce" d="m145 24 11 8h-22ZM137 34h16v10h-16zm-2 13h20l6 52h-32Z"/>
              <path stroke="#173e37" strokeWidth="8" d="m133 69 24-9"/>
              <path fill="#12352e" d="m0 109 69-10 24-11 21 4 24-10 62 14v24H0Z"/>
              <path stroke="#dfebd6" fill="none" opacity=".65" d="M0 88h57M8 94h28m12 0h22m-46 10h18m32 4h44m-12-5h52"/>
            </svg>
          </div>
          <nav aria-label="样书创作流程">
            {steps.map(({ label }, i) => (
              <button key={label} aria-current={index === i ? 'step' : undefined} onClick={() => go(i)}>
                <span>0{i + 1}</span>{label}
              </button>
            ))}
          </nav>
        </aside>
        <article aria-live="polite">
          <div className="demo-intro">创作流程演示 · {index + 1} / {steps.length}　{step.label}</div>
          <h1>{step.title}</h1>
          <p className="demo-help">以下内容均为预置示例。浏览时不调用模型，也不保存改动。</p>
          <section className="demo-source"><h2>{step.source}</h2><p>{step.input}</p></section>
          <section className="demo-result"><h2>{step.result}</h2><p>{step.text}</p></section>
          <p className="demo-note">{step.note}</p>
          <footer>
            {index > 0 && <button className="secondary" onClick={() => go(index - 1)}>上一步</button>}
            <button className="primary" onClick={() => go(next ? index + 1 : 0)}>
              {next ? '下一步 · ' + next.label + ' →' : '重新浏览 ↺'}
            </button>
          </footer>
        </article>
      </main>
      {canLogin && <dialog ref={dialog} aria-label="登录或注册" onClose={() => setLogin(false)}>
        {login && <AccountGate onClose={() => dialog.current?.close()} />}
      </dialog>}
    </div>
  );
}
