/**
 * D1：跨步骤引用解析后的参数归一化。
 * 模型的 $ref 可能指向字符串，也可能指向 artifact 对象（观察/教案/玩教具）。
 * 写入/导出工具统一转成稳定、教师可读的文本，避免 precheckConfirmTool 把对象判成空。
 */
import type { AssistantPlanStep } from '../../shared/assistant/types';

type Dict = Record<string, unknown>;

function isRecord(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function pickText(obj: unknown, keys: string[]): string {
  if (!isRecord(obj)) return '';
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v) && v.length > 0) {
      const joined = v
        .map((item) => (typeof item === 'string' ? item.trim() : pickText(item, ['text', 'title', 'label', 'name', 'detail', 'description', 'content', 'summary', 'issue'])))
        .filter(Boolean)
        .join('；');
      if (joined) return joined;
    }
  }
  return '';
}

function briefValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => briefValue(item))
      .filter(Boolean)
      .join('；');
  }
  if (isRecord(value)) {
    return pickText(value, ['text', 'title', 'label', 'name', 'detail', 'description', 'content', 'summary', 'issue', 'goal', 'message']);
  }
  return '';
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => briefValue(item)).filter(Boolean);
}

function parsePossibleJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return text;
  const tryParse = (candidate: string) => {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      return null;
    }
  };
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = tryParse(trimmed);
    if (parsed && typeof parsed === 'object') return parsed;
  }
  // 兼容模型把 {"$ref":"s1.artifact"} 嵌在正文中的情况：resolveRefs 会替换成 JSON 字符串
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) {
    const inner = trimmed.slice(first, last + 1);
    if (inner.includes('"module"') || inner.includes('"childAlias"') || inner.includes('"lessonTitle"') || inner.includes('"toyName"')) {
      const parsed = tryParse(inner);
      if (parsed && typeof parsed === 'object') {
        const prefix = trimmed.slice(0, first).trim();
        return prefix ? { __prefix: prefix, ...(parsed as Dict) } : parsed;
      }
    }
  }
  return text;
}

function formatObservation(obj: Dict): string {
  const lines: string[] = [];
  const childAlias = asString(obj.childAlias) || '该幼儿';
  const ageGroup = asString(obj.ageGroup);
  const playZone = asString(obj.playZone);
  lines.push(`观察对象：${childAlias}${ageGroup || playZone ? `（${[ageGroup, playZone].filter(Boolean).join(' · ')}）` : ''}`);
  const promise = isRecord(obj.needsMoreInfo) ? obj.needsMoreInfo : null;
  if (promise) {
    const prompt = asString(promise.prompt);
    const questions = stringList(promise.questions);
    if (prompt) lines.push(`还需要确认：${prompt}`);
    if (questions.length > 0) lines.push(`补充问题：${questions.join('；')}`);
  }
  const facts = stringList(obj.objectiveFacts);
  if (facts.length > 0) lines.push(`观察事实：${facts.join('；')}`);
  const stage = isRecord(obj.partenStage) ? obj.partenStage : null;
  if (stage) {
    const stageName = asString(stage.stageName);
    const explanation = asString(stage.explanation);
    if (stageName) lines.push(`发展水平：${stageName}${explanation ? `（${explanation}）` : ''}`);
  }
  const strengths = stringList(obj.childStrengths);
  if (strengths.length > 0) lines.push(`孩子优势：${strengths.join('；')}`);
  const tierLabel = asString(obj.tierLabel);
  if (tierLabel) lines.push(`支持等级：${tierLabel}`);
  const summary = asString(obj.stateAndStageSummary);
  if (summary) lines.push(`综合小结：${summary}`);
  const iep = isRecord(obj.iepPlan) ? obj.iepPlan : null;
  if (iep) {
    const parts = [
      ['入园问好', asString(iep.arrivalTransition)],
      ['集体活动', asString(iep.groupActivity)],
      ['区域游戏', asString(iep.zonePlay)],
      ['同伴交往', asString(iep.peerSupport)],
      ['生活照料', asString(iep.dailyCare)]
    ]
      .filter(([, text]) => Boolean(text))
      .map(([label, text]) => `${label}：${text}`);
    if (parts.length > 0) lines.push(`一日五场景做法：${parts.join('；')}`);
  }
  const parentScript = asString(obj.parentScript);
  if (parentScript) lines.push(`家长沟通话术：${parentScript}`);
  const grandparentScript = asString(obj.grandparentScript);
  if (grandparentScript) lines.push(`祖辈沟通话术：${grandparentScript}`);
  const referral = asString(obj.referralNotice);
  if (referral) lines.push(`转介提示：${referral}`);
  return lines.join('\n');
}

function formatLesson(obj: Dict): string {
  const lines: string[] = [];
  const title = asString(obj.lessonTitle) || asString(obj.title) || '未命名活动';
  const ageGroup = asString(obj.ageGroup);
  lines.push(`教案：${title}${ageGroup ? `（${ageGroup}）` : ''}`);
  const strengths = stringList(obj.strengths);
  if (strengths.length > 0) lines.push(`原有优势：${strengths.join('；')}`);
  const weaknesses = stringList(obj.weaknesses);
  if (weaknesses.length > 0) lines.push(`需要加强：${weaknesses.join('；')}`);
  const note = asString(obj.specialNeedsNote);
  if (note) lines.push(`融合支持重点：${note}`);
  const sections = Array.isArray(obj.optimizedSections) ? obj.optimizedSections : [];
  if (sections.length > 0) {
    const sectionLines = sections.map((section) => {
      if (!isRecord(section)) return briefValue(section);
      const name = asString(section.title) || asString(section.name) || '环节';
      const optimized = asString(section.optimized) || asString(section.content) || briefValue(section);
      const scaffolds = stringList(section.scaffolds);
      return `${name}：${optimized}${scaffolds.length > 0 ? `（支持策略：${scaffolds.join('；')}）` : ''}`;
    }).filter(Boolean);
    if (sectionLines.length > 0) lines.push(`优化后环节：${sectionLines.join('\n')}`);
  }
  const toyBrief = isRecord(obj.suggestedToyBrief) ? obj.suggestedToyBrief : null;
  if (toyBrief) {
    const goal = asString(toyBrief.goal);
    if (goal) lines.push(`配套玩教具建议：${goal}`);
  }
  const checklist = Array.isArray(obj.prepChecklist) ? obj.prepChecklist : [];
  if (checklist.length > 0) {
    const items = checklist.map((item) => (isRecord(item) ? asString(item.text) : briefValue(item))).filter(Boolean);
    if (items.length > 0) lines.push(`备课清单：${items.join('；')}`);
  }
  return lines.join('\n');
}

function formatToy(obj: Dict): string {
  const lines: string[] = [];
  const name = asString(obj.toyName) || asString(obj.title) || '未命名玩教具';
  lines.push(`玩教具：${name}${asString(obj.moldId) ? `（${asString(obj.moldId)}）` : ''}`);
  const ageGroup = asString(obj.ageGroup);
  if (ageGroup) lines.push(`适用班型：${ageGroup}`);
  if (asString(obj.sourceContext)) lines.push(`来源需求：${asString(obj.sourceContext)}`);
  if (asString(obj.educationalValue)) lines.push(`教育价值：${asString(obj.educationalValue)}`);
  const steps = stringList(obj.inclusivePlaySteps);
  if (steps.length > 0) lines.push(`课堂玩法：${steps.join('；')}`);
  if (asString(obj.ruralAdaptationTips)) lines.push(`本地材料替代：${asString(obj.ruralAdaptationTips)}`);
  const params = isRecord(obj.recommendedParams) ? obj.recommendedParams : null;
  if (params) {
    const p = [
      ['总宽', params.widthMm, 'mm'],
      ['纵深', params.depthMm, 'mm'],
      ['厚度', params.thicknessMm, 'mm'],
      ['独立件', params.featureSizeMm, 'mm']
    ]
      .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
      .map(([label, v, unit]) => `${label}${v}${unit}`);
    if (p.length > 0) lines.push(`推荐尺寸：${p.join('、')}`);
  }
  const cad = isRecord(obj.cadResult) ? obj.cadResult : null;
  const safety = cad && isRecord(cad.safety) ? cad.safety : null;
  if (safety) {
    const badge = asString(safety.badgeText);
    if (badge) lines.push(`安全校验：${badge}`);
  }
  return lines.join('\n');
}

/** 把字符串、对象、artifact 或结构化结果统一转成稳定的教师可读文本（绝不输出 [object Object]）。 */
export function toTeacherReadableText(value: unknown, maxLen = 4000): string {
  let output = '';
  if (typeof value === 'string') {
    const parsed = parsePossibleJson(value);
    output = typeof parsed === 'string' ? parsed.trim() : toTeacherReadableText(parsed, maxLen);
  } else if (Array.isArray(value)) {
    output = value
      .map((item) => toTeacherReadableText(item, maxLen))
      .filter(Boolean)
      .join('\n');
  } else if (isRecord(value)) {
    const moduleName = asString(value.module);
    if (moduleName === 'observation-tracker') output = formatObservation(value);
    else if (moduleName === 'lesson-optimizer') output = formatLesson(value);
    else if (moduleName === 'toy-3d-studio') output = formatToy(value);
    else {
      const pieces: string[] = [];
      const prefix = asString(value.__prefix);
      if (prefix) pieces.push(prefix);
      const primary = pickText(value, ['title', 'name', 'lessonTitle', 'toyName', 'childAlias', 'summary', 'content', 'text', 'description', 'rawText', 'goal', 'message']);
      if (primary) pieces.push(primary);
      if (pieces.length === 0) {
        // 通用对象：按固定字段顺序取可读值，避免 JSON 顺序不稳定
        for (const key of Object.keys(value).sort()) {
          if (key === '__prefix' || key === 'module' || key === 'ragCitations' || key === 'ethicsLog' || key === 'cadResult') continue;
          const brief = briefValue(value[key]);
          if (brief) pieces.push(`${key}：${brief}`);
        }
      }
      output = pieces.join('\n');
    }
  } else {
    output = asString(value);
  }
  return output.replace(/\u0000/g, '').trim().slice(0, maxLen);
}

function sourceObject(value: unknown): Dict | null {
  if (isRecord(value)) return value;
  if (typeof value === 'string') {
    const parsed = parsePossibleJson(value);
    if (isRecord(parsed)) return parsed;
  }
  return null;
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (isRecord(value)) {
      const extracted = pickText(value, ['childAlias', 'title', 'name', 'lessonTitle', 'toyName']);
      if (extracted) return extracted;
    }
  }
  return '';
}

/** 写入/导出工具的预检与工具本体共用同一套归一化，确保预检与执行参数一致。 */
export function normalizeWriteArgs(tool: AssistantPlanStep['tool'] | string, args: Record<string, unknown>): Record<string, unknown> {
  const next: Dict = { ...args };
  const rawSummary = args.summary;
  const rawContent = args.content;
  const rawArtifact = args.artifact;
  const summaryValue =
    rawSummary === undefined || rawSummary === null || (typeof rawSummary === 'string' && !rawSummary.trim())
      ? rawArtifact
      : rawSummary;
  const contentValue =
    rawContent === undefined || rawContent === null || (typeof rawContent === 'string' && !rawContent.trim())
      ? rawArtifact
      : rawContent;
  const source =
    sourceObject(summaryValue) ??
    sourceObject(contentValue) ??
    sourceObject(rawArtifact);

  if (tool === 'saveArchive') {
    const childAlias = firstString(args.childAlias, source?.childAlias);
    if (childAlias) next.childAlias = childAlias.slice(0, 20);
    if (!args.ageGroup && typeof source?.ageGroup === 'string') next.ageGroup = source.ageGroup;
    if (!args.playZone && typeof source?.playZone === 'string') next.playZone = source.playZone;
    const summaryText = toTeacherReadableText(summaryValue, 2000);
    if (summaryText) next.summary = summaryText.slice(0, 2000);
    return next;
  }

  if (tool === 'savePlan') {
    const title = firstString(args.title) || pickText(source, ['lessonTitle', 'toyName', 'childAlias']);
    if (title) next.title = title.slice(0, 60);
    const summaryText = toTeacherReadableText(summaryValue, 3000);
    if (summaryText) next.summary = summaryText.slice(0, 3000);
    if (!args.category && typeof source?.module === 'string') {
      next.category =
        source.module === 'lesson-optimizer'
          ? 'lesson'
          : source.module === 'toy-3d-studio'
            ? 'toy'
            : source.sceneCategory === 'daily'
              ? 'daily'
              : 'play';
    }
    return next;
  }

  if (tool === 'exportDoc') {
    const title =
      firstString(args.title) ||
      pickText(source, ['lessonTitle', 'toyName']) ||
      (firstString(source?.childAlias) ? `${firstString(source?.childAlias)}观察记录` : '');
    if (title) next.title = title.slice(0, 80);
    const contentText = toTeacherReadableText(contentValue, 6000);
    if (contentText) next.content = contentText.slice(0, 6000);
    return next;
  }

  return next;
}