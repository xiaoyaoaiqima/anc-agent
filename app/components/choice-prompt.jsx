'use client';

export function ChoicePrompt({ prompt, disabled = false, onSelect, onRefresh }) {
  if (!prompt?.options?.length) return null;
  return (
    <div className="wb-choices-box" role="group" aria-label={prompt.question || '待选择选项'}>
      <div className="wb-choices-head">
        <span>{prompt.question || '请选择一个选项继续（或直接在下方自由输入）'}</span>
        {onRefresh && (
          <button
            type="button"
            className="wb-btn-secondary wb-btn-xs"
            disabled={disabled}
            onClick={onRefresh}
          >
            换一批
          </button>
        )}
      </div>
      <div className="wb-choices-list">
        {prompt.options.map((option, idx) => (
          <button
            key={option.label + idx}
            type="button"
            className="wb-choice-btn"
            disabled={disabled}
            onClick={() => onSelect(option.value || option.label)}
          >
            <span className="wb-choice-num">{idx + 1}</span>
            <span className="wb-flex-1">
              <span className="wb-choice-title">{option.label}</span>
              {option.hint && <div className="wb-choice-hint">{option.hint}</div>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
