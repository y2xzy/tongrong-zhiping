import type { AssistantRunStatus } from './assistant/types';

export type ModuleId =
  | 'lesson-optimizer'
  | 'observation-tracker'
  | 'toy-3d-studio'
  | 'agent-studio'
  | 'comparison-lab';

export type RegistryModuleId = ModuleId | 'digital-human-lessons' | 'printer-direct-link';

export type AgeGroup = '3-4' | '4-5' | '5-6';

export type DomainKey = 'language' | 'social' | 'emotion' | 'cognition' | 'sensory';

export type PlayZone =
  | '入园问好'
  | '进餐'
  | '午睡'
  | '盥洗如厕'
  | '游戏活动'
  | '同伴交往'
  | '集体活动'
  | '生活过渡环节'
  | '建构区'
  | '角色区'
  | '美工区'
  | '户外感统'
  | '绘本阅读';

export type SceneCategory = 'daily' | 'play';

export type GentleSupportLevel =
  | '可以继续观察'
  | '可以提供少量支持'
  | '建议进一步观察或转介';

export interface StructuredSupportBlocks {
  behavior: string;
  support: string;
  firstAction: string;
  parentTip: string;
  labels?: [string, string, string, string];
}

export type MoldId =
  | 'tactile_board'
  | 'emotion_wheel'
  | 'adaptive_pegboard'
  | 'visual_schedule'
  | 'shape_sorter'
  | 'grip_helper'
  | 'calm_maze'
  | 'turn_token_tray';

export interface ModuleRegistryItem {
  id: RegistryModuleId;
  title: string;
  subtitle: string;
  stageTag: '课前备课' | '课后追踪' | '教具赋能' | '赛事支撑' | '后续扩展';
  status: 'active' | 'planned';
  iconName: string;
  description: string;
}

export interface KnowledgeEntry {
  id: string;
  source: string;
  category: 'guide' | 'udl' | 'parten' | 'rti' | 'custom';
  title: string;
  ageGroups: AgeGroup[];
  domains: DomainKey[];
  keywords: string[];
  content: string;
  score?: number;
}

export interface EthicsLogItem {
  original: string;
  replacement: string;
  reason: string;
}

export interface AgentStageEvent {
  stage: 1 | 2 | 3 | 4;
  name: string;
  status: 'running' | 'done' | 'warn';
  summary: string;
  detail?: unknown;
}

export interface LessonInput {
  title: string;
  ageGroup: AgeGroup;
  rawText: string;
  needsFocus: string[];
  inputSource?: 'text' | 'file' | 'photo';
  photoDataUrl?: string;
}

export interface LessonWeakness {
  section: string;
  risk: string;
  affectedNeeds: string[];
}

export interface LessonOptimizedSection {
  title: string;
  original: string;
  optimized: string;
  scaffolds: string[];
  ruralMaterials: string;
  emergencyTip: string;
}

export interface LessonOutput {
  module: 'lesson-optimizer';
  needsMoreInfo?: {
    prompt: string;
    questions: string[];
  };
  lessonTitle: string;
  ageGroup: AgeGroup;
  strengths: string[];
  weaknesses: LessonWeakness[];
  radarScores: {
    goalLayering: number;
    multiSensory: number;
    environmentInclusion: number;
    peerSupport: number;
    ruralFeasibility: number;
  };
  optimizedSections: LessonOptimizedSection[];
  suggestedToyBrief: {
    moldId: MoldId;
    goal: string;
    targetDomains: DomainKey[];
    ageGroup: AgeGroup;
    constraints: string;
  };
  ragCitations: KnowledgeEntry[];
  ethicsLog: EthicsLogItem[];
  disclaimer: string;
  specialNeedsNote?: string;
  structuredSummary?: StructuredSupportBlocks;
  prepChecklist?: Array<{ id: string; text: string; done?: boolean }>;
}

export interface ObservationInput {
  childAlias: string;
  ageGroup: AgeGroup;
  playZone: PlayZone;
  rawText: string;
  selectedTags: string[];
  inputSource?: 'text' | 'file' | 'photo';
  photoDataUrl?: string;
}

export interface ObservationIEPPlan {
  arrivalTransition: string;
  groupActivity: string;
  zonePlay: string;
  peerSupport: string;
  dailyCare: string;
}

export interface ObservationOutput {
  module: 'observation-tracker';
  needsMoreInfo?: {
    prompt: string;
    questions: string[];
  };
  childAlias: string;
  ageGroup: AgeGroup;
  playZone: PlayZone;
  sceneCategory?: SceneCategory;
  observationMethod?: string;
  gentleSupportLevel?: GentleSupportLevel;
  objectiveFacts: string[];
  partenStage: {
    stageName: string;
    explanation: string;
  };
  childStrengths: string[];
  radarScores: Record<DomainKey, number>;
  domainEvidence: Record<DomainKey, string>;
  supportTier: 1 | 2 | 3;
  tierLabel: string;
  stateAndStageSummary: string;
  iepPlan: ObservationIEPPlan;
  parentScript: string;
  grandparentScript?: string;
  referralNotice: string;
  checklistSteps?: Array<{ id: string; text: string; done?: boolean }>;
  suggestedToyBrief: {
    moldId: MoldId;
    goal: string;
    targetDomains: DomainKey[];
    ageGroup: AgeGroup;
    constraints: string;
  };
  ragCitations: KnowledgeEntry[];
  ethicsLog: EthicsLogItem[];
  disclaimer: string;
  structuredSummary?: StructuredSupportBlocks;
}

export interface ToyParams {
  widthMm: number;
  depthMm: number;
  thicknessMm: number;
  featureCount: number;
  featureSizeMm: number;
  reliefHeightMm: number;
  clearanceMm: number;
  textureStyle?: 'dots' | 'stripes' | 'waves';
  slotAngleDeg?: number;
  includeHangingHole?: boolean;
}

export interface SafetyViolation {
  field: keyof ToyParams;
  label: string;
  currentMm: number;
  minMm?: number;
  maxMm?: number;
  standardRef: string;
  message: string;
}

export interface SafetyCheckResult {
  passed: boolean;
  standardName: string;
  minPartCheckMm: number;
  minWallMm: number;
  maxBedMm: number;
  violations: SafetyViolation[];
  badgeText: string;
}

export interface Triangle {
  normal: [number, number, number];
  vertices: [
    [number, number, number],
    [number, number, number],
    [number, number, number]
  ];
}

export interface MeshData {
  moldId: MoldId;
  triangleCount: number;
  triangles: Triangle[];
  bounds: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
    widthMm: number;
    depthMm: number;
    heightMm: number;
  };
  estimatedVolumeCm3: number;
}

export interface CostEstimate {
  material: string;
  weightGrams: number;
  materialCostYuan: number;
  printTimeHours: number;
  sliceSettings: {
    layerHeightMm: number;
    infillPercent: number;
    supports: string;
    nozzleTempC: number;
    bedTempC: number;
  };
}

export interface CADGenerationResult {
  moldId: MoldId;
  params: ToyParams;
  mesh: MeshData;
  stlText: string;
  scadText: string;
  blueprintSvg: string;
  safety: SafetyCheckResult;
  costEstimate: CostEstimate;
}

export interface Toy3DInput {
  sourceModule: 'lesson-optimizer' | 'observation-tracker' | 'standalone';
  sourceTitle: string;
  ageGroup: AgeGroup;
  targetDomains: DomainKey[];
  designGoal: string;
  constraints: string;
  preferredMoldId?: MoldId;
}

export interface Toy3DOutput {
  module: 'toy-3d-studio';
  moldId: MoldId;
  toyName: string;
  ageGroup?: AgeGroup;
  sourceContext: string;
  educationalValue: string;
  inclusivePlaySteps: string[];
  ruralAdaptationTips: string;
  recommendedParams: ToyParams;
  cadResult: CADGenerationResult;
  ragCitations: KnowledgeEntry[];
  ethicsLog: EthicsLogItem[];
  disclaimer: string;
}

export type AnyModulePayload =
  | { module: 'lesson-optimizer'; input: LessonInput }
  | { module: 'observation-tracker'; input: ObservationInput }
  | { module: 'toy-3d-studio'; input: Toy3DInput };

export type AnyModuleOutput = LessonOutput | ObservationOutput | Toy3DOutput;

export type CustomPromptMap = {
  'lesson-optimizer': string;
  'observation-tracker': string;
  'toy-3d-studio': string;
};

export interface LLMConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: number;
  printerBedMm: number;
}

export interface ChildArchiveRecord {
  id: string;
  childAlias: string;
  dateLabel: string;
  ageGroup: AgeGroup;
  playZone: PlayZone;
  supportTier: 1 | 2 | 3;
  partenStageName: string;
  radarScores: Record<DomainKey, number>;
  summary: string;
  isPreset?: boolean;
  teacherNote?: string;
  fullOutput?: ObservationOutput;
}

export interface InteractionLogEntry {
  id: string;
  timestamp: string;
  module: ModuleId;
  inputPreview: string;
  stages: AgentStageEvent[];
  citationIds: string[];
  ethicsCount: number;
  manualEdited?: boolean;
}

export type ChatIntent = 'auto' | 'lesson-optimizer' | 'observation-tracker' | 'toy-3d-studio';

export type CanvasArtifact = LessonOutput | ObservationOutput | Toy3DOutput;

export type SessionCategory = 'daily' | 'play' | 'lesson' | 'toy';

export interface SavedClassPlan {
  id: string;
  title: string;
  category: SessionCategory;
  createdAt: string;
  summary: string;
  note?: string;
  blocks?: StructuredSupportBlocks;
  artifact?: CanvasArtifact;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  intent?: ChatIntent;
  photoDataUrl?: string;
  attachmentName?: string;
  stages?: AgentStageEvent[];
  artifact?: CanvasArtifact;
  followUps?: string[];
  structuredBlocks?: StructuredSupportBlocks;
  savedToFavorites?: boolean;
  assistant?: { runId: string; status: AssistantRunStatus; replyText?: string };
  /** 助手入口的班型追问卡片（教师选择/确认后 answered=true） */
  classAsk?: ClassAskState;
}

export interface ClassAskState {
  askId: string;
  answered: boolean;
  /** 已选结果的白话标签，例如“中班”“其他班（K1班）”“没有固定班级” */
  answerLabel?: string;
  /** 等待超过 10 分钟无回复 → true（卡片保留，回答后继续原任务） */
  paused?: boolean;
}

/** 班型未确认时暂存的原始请求；教师回答后从原步骤继续。 */
export interface PendingAssistantTurn {
  text: string;
  intent?: ChatIntent;
  /** 只读旧数据兼容，不作为运行时输入；待续任务的班型只取当前会话 classContext */
  ageGroup?: AgeGroup;
  sceneHint?: PlayZone;
  childAliasHint?: string;
  specialNeedsNote?: string;
  createdAt: number;
}

export interface ChatSession {
  id: string;
  /** chat＝普通聊天教研记录；assistant＝融合教研助手独立工作区（不进聊天会话列表） */
  kind?: 'chat' | 'assistant';
  /** 只读旧数据兼容，不作为运行时输入：新任务班型只看 classContext，不再写入此字段 */
  ageGroup?: AgeGroup;
  workshopPreview?: boolean;
  activeMessageId?: string;
  title: string;
  category?: SessionCategory;
  updatedAt: number;
  messages: ChatMessage[];
  activeArtifact?: CanvasArtifact;
  /** 本会话的班型确认状态（小班/中班/大班/其他班/没有），按会话隔离 */
  classContext?: import('./classContext').ClassContext;
  /** 等待教师回答班型期间暂存的原任务 */
  pendingAssistantTurn?: PendingAssistantTurn;
}

export interface ChatTurnRequest {
  message: string;
  preferredIntent?: ChatIntent;
  ageGroupHint?: AgeGroup;
  sceneHint?: PlayZone;
  childAliasHint?: string;
  specialNeedsNote?: string;
  allowCreateCompanionActivity?: boolean;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  activeArtifact?: CanvasArtifact;
  photoDataUrl?: string;
  attachmentName?: string;
}

export interface ChatTurnResponse {
  replyText: string;
  resolvedModule: 'lesson-optimizer' | 'observation-tracker' | 'toy-3d-studio' | 'clarify';
  artifact?: CanvasArtifact;
  stages: AgentStageEvent[];
  followUps: string[];
  suggestedTitle?: string;
  suggestedCategory?: SessionCategory;
  structuredBlocks?: StructuredSupportBlocks;
}

// ============================================================================
// 服务端知识库（依据层）类型契约
// 与上面的 KnowledgeEntry（判据层/旧对话层）分开定义：KnowledgeChunk 是服务端
// BM25 检索库里的条目，category 使用清洗后的五类 + 'custom'（园本补充库专用）。
// 需要交给旧对话/模块层时，必须走 toKnowledgeEntry() 显式转换，禁止 as 强转。
// ============================================================================

/** 内置清洗数据的五类 + 开发者维护的园本补充库 'custom' */
export type KnowledgeCategory = 'policy' | 'observation' | 'curriculum' | 'theory' | 'case' | 'custom';

export interface KnowledgeChunk {
  id: string;
  source: string;
  category: KnowledgeCategory;
  title: string;
  ageGroups: AgeGroup[];
  domains: DomainKey[];
  keywords: string[];
  content: string;
  docId: string;
  docTitle: string;
  docType?: string;
  sensitive?: boolean;
  year?: number | null;
  docNumber?: string | null;
  privacyChecked?: boolean;
  contentHash?: string;
  mergedFrom?: string[];
  /** 开发者后台确认入库 / 教师个人库条目的入库时间 */
  createdAt?: string;
}

/** POST /api/kb/search 的命中条目（KnowledgeHit 接口契约） */
export interface KnowledgeHit {
  id: string;
  docId: string;
  docTitle: string;
  source: string;
  category: KnowledgeCategory;
  ageGroups: AgeGroup[];
  domains: DomainKey[];
  title: string;
  content: string;
  score: number;
  matchedTerms: string[];
  sensitive: boolean;
  year: number | null;
  docNumber: string | null;
}

export interface KbSearchRequest {
  query: string;
  topK?: number;
  categories?: KnowledgeCategory[];
  ageGroup?: AgeGroup;
  domains?: DomainKey[];
  allowSensitive?: boolean;
}

export type KbConfidence = 'high' | 'low' | 'none';

export interface KbSearchResponse {
  hits: KnowledgeHit[];
  noEvidence: boolean;
  confidence: KbConfidence;
  /** 最终检索词（空格拼接的字符串），不是数组 */
  rewritten: string;
  /** 可选：仅调试用，保留扩展过程 */
  rewrittenTerms?: string[];
  /** 本次检索耗时（ms，不含 LLM 改写等待） */
  took: number;
}

export interface KbStats {
  builtin: number;
  custom: number;
  sensitive: number;
  /** 0–1 的小数 */
  policyYearCoverage: number;
  terms: number;
  memoryMB: number;
  loadedAt: string;
}
