import React, { useEffect, useRef } from 'react';
import type {
  AgeGroup,
  CanvasArtifact,
  LessonOutput,
  ObservationOutput,
  Toy3DInput,
  Toy3DOutput
} from '@shared/types';
import { ArrowLeft, Maximize2, Minimize2, X } from 'lucide-react';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { LessonCanvas } from './LessonCanvas';
import { ObservationCanvas } from './ObservationCanvas';
import { Toy3DCanvas } from './Toy3DCanvas';

interface ArtifactCanvasProps {
  artifact: CanvasArtifact;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onClose: () => void;
  printerBedMm: number;
  defaultAgeGroup: AgeGroup;
  isObservationSaved?: (obs: ObservationOutput) => boolean;
  isPlanSaved?: (artifact: CanvasArtifact) => boolean;
  onUpdateArtifact: (next: CanvasArtifact) => void;
  onSaveObservationArchive: (obs: ObservationOutput) => void;
  onSaveArtifactToPlans: (artifact: CanvasArtifact, title: string) => void;
  onOpenArchiveForAlias: (alias: string) => void;
  onCreateToyFromBrief: (brief: Toy3DInput) => void;
  onGenerateCompanionActivity: (toy: Toy3DOutput) => void;
  onToast: (msg: string) => void;
}

const ARTIFACT_LABELS: Record<CanvasArtifact['module'], string> = {
  'lesson-optimizer': '活动调整方案画布',
  'observation-tracker': '观察评估与支持方案画布',
  'toy-3d-studio': '玩教具小工坊'
};

export const ArtifactCanvas: React.FC<ArtifactCanvasProps> = ({
  artifact,
  fullscreen,
  onToggleFullscreen,
  onClose,
  printerBedMm,
  defaultAgeGroup,
  isObservationSaved,
  isPlanSaved,
  onUpdateArtifact,
  onSaveObservationArchive,
  onSaveArtifactToPlans,
  onOpenArchiveForAlias,
  onCreateToyFromBrief,
  onGenerateCompanionActivity,
  onToast
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [artifact]);

  return (
    <section
      aria-label={ARTIFACT_LABELS[artifact.module]}
      className={`print-area flex h-full flex-col border-l border-[rgba(28,43,37,0.09)] bg-white @container ${
        fullscreen
          ? 'fixed inset-0 z-30 w-full'
          : 'fixed inset-0 z-30 w-full lg:static lg:z-auto lg:w-[55%] xl:w-[56%] lg:shrink-0'
      }`}
    >
      <div className="no-print flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[rgba(28,43,37,0.08)] px-4 sm:px-6">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#2B6E57]" />
          <span className="truncate text-[14.5px] font-semibold text-[#1C2B25]">
            {ARTIFACT_LABELS[artifact.module]}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label={fullscreen ? '恢复分屏显示' : '全屏展开画布'}
            className="hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-xl text-[#53635C] hover:bg-[#F2EDE2] hover:text-[#1C2B25]"
          >
            {fullscreen ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="收起右侧画布"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3 text-[13.5px] font-semibold text-[#53635C] hover:bg-[#F2EDE2] hover:text-[#1C2B25]"
          >
            <ArrowLeft className="h-4 w-4 lg:hidden" aria-hidden="true" />
            <X className="hidden h-4 w-4 lg:inline" aria-hidden="true" />
            <span className="lg:hidden">返回对话</span>
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-6 sm:px-7">
        <div className="mx-auto max-w-[820px]">
          <ErrorBoundary fallbackTitle="右侧方案卡片展示异常">
            {artifact.module === 'lesson-optimizer' && (
              <LessonCanvas
                lesson={artifact as LessonOutput}
                fullscreen={fullscreen}
                isPlanSaved={isPlanSaved}
                onUpdateLesson={(next) => onUpdateArtifact(next)}
                onSaveToClassPlans={(lesson) => onSaveArtifactToPlans(lesson, lesson.lessonTitle)}
                onCreateToyFromBrief={onCreateToyFromBrief}
                onToast={onToast}
              />
            )}

            {artifact.module === 'observation-tracker' && (
              <ObservationCanvas
                observation={artifact as ObservationOutput}
                fullscreen={fullscreen}
                alreadySaved={isObservationSaved?.(artifact as ObservationOutput) ?? false}
                isPlanSaved={isPlanSaved}
                onUpdateObservation={(next) => onUpdateArtifact(next)}
                onSaveToArchive={onSaveObservationArchive}
                onSaveToClassPlans={(obs) =>
                  onSaveArtifactToPlans(obs, `${obs.playZone}：${obs.childAlias}`)
                }
                onOpenArchive={() => onOpenArchiveForAlias((artifact as ObservationOutput).childAlias)}
                onCreateToyFromBrief={onCreateToyFromBrief}
                onToast={onToast}
              />
            )}

            {artifact.module === 'toy-3d-studio' && (
              <Toy3DCanvas
                toy={artifact as Toy3DOutput}
                printerBedMm={printerBedMm}
                defaultAgeGroup={defaultAgeGroup}
                onUpdateToy={(next) => onUpdateArtifact(next)}
                onGenerateCompanionActivity={onGenerateCompanionActivity}
                onToast={onToast}
              />
            )}
          </ErrorBoundary>
        </div>
      </div>
    </section>
  );
};
