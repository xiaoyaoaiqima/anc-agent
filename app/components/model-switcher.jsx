'use client';

export function ModelSwitcher({ models, value, onChange, disabled = false }) {
  return (
    <select
      className="mode model-switcher"
      aria-label="选择模型"
      disabled={disabled || !models?.length}
      value={value || ''}
      onChange={e => onChange?.(e.target.value)}
    >
      {models?.length
        ? models.map(m => (
          <option key={m.key} value={m.key} disabled={m.available === false}>
            {m.name}
          </option>
        ))
        : <option value="">正在连接</option>}
    </select>
  );
}
