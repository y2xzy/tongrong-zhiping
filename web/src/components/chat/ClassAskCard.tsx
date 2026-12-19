import React, { useState } from 'react';
import { CLASS_TYPE_LABELS, type ClassType } from '@shared/classContext';
import type { ClassAskState } from '@shared/types';
import { HelpCircle } from 'lucide-react';

export interface ClassAskAnswer {
  classType: ClassType;
  className?: string | null;
  classCount?: number | null;
}

interface ClassAskCardProps {
  ask: ClassAskState;
  onAnswer: (answer: ClassAskAnswer) => void;
  disabled?: boolean;
}

const STANDARD_OPTIONS: ClassType[] = ['toddler', 'small', 'middle', 'large', 'other', 'none'];

/**
 * 班型确认卡片：模型只提出建议，最终由教师点选确认。
 * 选择“其他班”时可填班名（2–12 字）；除“没有”外均可选填班级数量。
 */
export const ClassAskCard: React.FC<ClassAskCardProps> = ({ ask, onAnswer, disabled }) => {
  const [selected, setSelected] = useState<ClassType | null>(null);
  const [className, setClassName] = useState('');
  const [classCount, setClassCount] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (ask.answered) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-[#2B6E57]/20 bg-[#E5F2EC]/50 px-3.5 py-2.5 text-[13.5px] text-[#1C2B25]">
        <span className="font-semibold text-[#2B6E57]">班型已确认：</span>
        <span>{ask.answerLabel || '已选择'}</span>
      </div>
    );
  }

  const parseCount = (): number | null | 'invalid' => {
    const trimmed = classCount.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 99) return 'invalid';
    return n;
  };

  const submit = (type: ClassType) => {
    if (disabled) return;
    setError(null);
    const count = type === 'none' ? null : parseCount();
    if (count === 'invalid') {
      setError('班级数量请填 1–99 的整数，或者留空。');
      return;
    }
    if (type === 'other') {
      const name = className.trim();
      if (name.length < 2 || name.length > 12) {
        setError('请填写班名（2–12 个字），比如“混龄班”“K1 班”。');
        return;
      }
      onAnswer({ classType: type, className: name, classCount: count });
      return;
    }
    onAnswer({ classType: type, className: null, classCount: count });
  };

  return (
    <div className="rounded-xl border border-[#2B6E57]/25 bg-[#F4FAF6] p-3.5 space-y-3" data-testid="class-ask-card">
      <div className="flex items-start gap-2">
        <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-[14px] font-semibold text-[#1C2B25]">先确认一下：您现在带的是什么班？</p>
          <p className="text-[12.5px] leading-relaxed text-[#53635C]">
            确认后我才能按正确的班型继续。选好班型，刚才的请求会自动接着处理。
            {ask.paused ? '（已暂停超过 10 分钟，选好后会继续原任务。）' : ''}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="选择班型">
        {STANDARD_OPTIONS.map((type) => {
          const active = selected === type;
          return (
            <button
              key={type}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => {
                setError(null);
                setSelected(type);
                // 标准班型 / 没有：点选即确认；其他班需要先填班名再点“确定”
                if (type !== 'other') submit(type);
              }}
              className={`min-h-[38px] rounded-xl border px-3.5 text-[13.5px] font-medium transition-colors ${
                active
                  ? 'border-[#2B6E57] bg-[#2B6E57] text-white'
                  : 'border-[rgba(28,43,37,0.14)] bg-white text-[#1C2B25] hover:border-[#2B6E57] hover:text-[#2B6E57]'
              } disabled:opacity-60`}
            >
              {type === 'none' ? '没有（不带固定班）' : CLASS_TYPE_LABELS[type]}
            </button>
          );
        })}
      </div>

      {selected && selected !== 'none' && (
        <div className="flex flex-wrap items-center gap-3">
          {selected === 'other' && (
            <label className="flex items-center gap-2 text-[13px] text-[#53635C]">
              班名
              <input
                type="text"
                aria-label="班名"
                value={className}
                maxLength={12}
                onChange={(e) => setClassName(e.target.value)}
                placeholder="如：混龄班、K1 班"
                className="min-h-[36px] w-40 rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[13.5px] text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
              />
            </label>
          )}
          <label className="flex items-center gap-2 text-[13px] text-[#53635C]">
            班级数量（选填）
            <input
              type="number"
              aria-label="班级数量"
              min={1}
              max={99}
              value={classCount}
              onChange={(e) => setClassCount(e.target.value)}
              placeholder="如：2"
              className="min-h-[36px] w-20 rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[13.5px] text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
            />
            个
          </label>
          {selected === 'other' && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => submit('other')}
              className="min-h-[36px] rounded-xl bg-[#2B6E57] px-4 text-[13.5px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
            >
              确定
            </button>
          )}
        </div>
      )}

      {error && <p className="text-[12.5px] text-[#C96432]">{error}</p>}
    </div>
  );
};