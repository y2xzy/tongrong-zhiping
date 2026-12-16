import React from 'react';
import type {
  CanvasArtifact,
  LessonOutput,
  ObservationOutput,
  Toy3DInput,
  Toy3DOutput
} from '@shared/types';
import { ArrowLeft, Maximize2, Minimize2, X } from 'lucide-react';
import { LessonCanvas } from './LessonCanvas';
import { ObservationCanvas } from './ObservationCanvas';
import { Toy3DCanvas } from './Toy3DCanvas';

interface ArtifactCanvasProps {
  artifact: CanvasArtifact;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onClose: () => void;
  printerBedMm: number;
  onUpdateArtifact: (next: CanvasArtifact) => void;
  onSaveObservationArchive: (obs: ObservationOutput) => void;
  onOpenArchive: () => void;
  onCreateToyFromBrief: (brief: Toy3DInput) => void;
  onGenerateCompanionActivity: (toy: Toy3DOutput) => void;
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
  onUpdateArtifact,
  onSaveObservationArchive,
  onOpenArchive,
  onCreateToyFromBrief,
  onGenerateCompanionActivity
}) => {
  return (
    <section
      aria-label={ARTIFACT_LABELS[artifact.module]}
      className={`print-area flex h-full flex-col border-l border-[rgba(26,40,36,0.08)] bg-white ${
        fullscreen
          ? 'fixed inset-0 z-30 w-full'
          : 'fixed inset-0 z-30 w-full lg:static lg:z-auto lg:w-[56%] xl:w-[57%] lg:shrink-0'
      }`}
    >
      <div className="no-print flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[rgba(26,40,36,0.08)] px-4 sm:px-6">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#2E735C]" />
          <span className="truncate text-[14.5px] font-semibold text-[#1A2824]">
            {ARTIFACT_LABELS[artifact.module]}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label={fullscreen ? '恢复分屏显示' : '全屏展开画布'}
            className="hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-xl text-[#53635E] hover:bg-[#F4F1E8] hover:text-[#1A2824]"
          >
            {fullscreen ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="返回对话"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3 text-[13.5px] font-semibold text-[#53635E] hover:bg-[#F4F1E8] hover:text-[#1A2824]"
          >
            <ArrowLeft className="h-4 w-4 lg:hidden" aria-hidden="true" />
            <X className="hidden h-4 w-4 lg:inline" aria-hidden="true" />
            <span className="lg:hidden">返回对话</span>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-6 sm:px-7">
        <div className="mx-auto max-w-[820px]">
          {artifact.module === 'lesson-optimizer' && (
            <LessonCanvas
              lesson={artifact as LessonOutput}
              fullscreen={fullscreen}
              onUpdateLesson={(next) => onUpdateArtifact(next)}
              onCreateToyFromBrief={onCreateToyFromBrief}
            />
          )}

          {artifact.module === 'observation-tracker' && (
            <ObservationCanvas
              observation={artifact as ObservationOutput}
              fullscreen={fullscreen}
              onUpdateObservation={(next) => onUpdateArtifact(next)}
              onSaveToArchive={onSaveObservationArchive}
              onOpenArchive={onOpenArchive}
              onCreateToyFromBrief={onCreateToyFromBrief}
            />
          )}

          {artifact.module === 'toy-3d-studio' && (
            <Toy3DCanvas
              toy={artifact as Toy3DOutput}
              printerBedMm={printerBedMm}
              onUpdateToy={(next) => onUpdateArtifact(next)}
              onGenerateCompanionActivity={onGenerateCompanionActivity}
            />
          )}
        </div>
      </div>
    </section>
  );
};
