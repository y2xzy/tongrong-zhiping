import { generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '../cad';
import { attachEvidence, bundleToKnowledgeEntries, noEvidenceBundle } from '../evidence';
import { sanitizeTextAndLog } from '../ethics/guardrail';
import type { EvidenceBundle, KnowledgeEntry, Toy3DInput, Toy3DOutput } from '../types';
import { AGE_PROFILES } from './ageProfiles';
import { chooseMoldByContext } from './rules';

export interface ToyBuildResult {
  facts: string[];
  citations: KnowledgeEntry[];
  output: Toy3DOutput;
}

/**
 * 确定性装配：按目录选型、取默认参数并按年龄微调、生成 CAD 网格。
 *
 * 只服务于两种场景：
 * 1. 前端“玩教具小工坊”的目录预览（不算 AI 生成，不调用模型）；
 * 2. 模型已给出 moldId / recommendedParams 后的确定性参数装配。
 * 严禁在模型调用失败时用它冒充 AI 结果。
 *
 * P1-3：本函数是纯本地目录预览，不再用旧 shared/rag 静态判据充当“依据”；
 * 只有调用方传入统一依据链（evidence）时才附带 EvidenceRef，否则明确返回 noEvidence。
 */
export function buildToyFromCatalog(
  input: Toy3DInput,
  _legacyCustomKnowledge: KnowledgeEntry[] = [],
  bedSizeMm = 200,
  evidence?: EvidenceBundle
): ToyBuildResult {
  const combined = `${input.sourceTitle} ${input.designGoal} ${input.constraints}`;
  const moldId = chooseMoldByContext(combined, input.targetDomains, input.preferredMoldId);
  const catalogItem = MOLD_CATALOG.find((m) => m.moldId === moldId) ?? MOLD_CATALOG[0];

  const params = getDefaultMoldParams(moldId);
  if (input.ageGroup === '3-4') {
    params.featureSizeMm = Math.max(params.featureSizeMm, 42);
    params.thicknessMm = Math.max(params.thicknessMm, 9);
  } else if (input.ageGroup === '5-6') {
    params.featureCount = Math.min(6, Math.max(params.featureCount, 4));
  }

  const bundle: EvidenceBundle =
    evidence ?? noEvidenceBundle(`${combined} 玩教具 低成本 材料 安全`, 'no_search_provider');
  const citations = bundle.status === 'ok' ? bundleToKnowledgeEntries(bundle) : [];

  const cadResult = generateToyCAD(moldId, params, bedSizeMm);
  const { sanitized: cleanValue, logs: l1 } = sanitizeTextAndLog(catalogItem.educationalValue);
  const { sanitized: cleanGoal } = sanitizeTextAndLog(input.designGoal);

  const facts = [
    `需求来源：${input.sourceModule === 'lesson-optimizer' ? '教师教案直接推导' : input.sourceModule === 'observation-tracker' ? '幼儿日常/游戏观察定制' : '玩教具小工坊定制'}（《${input.sourceTitle}》）`,
    `选定模具：${catalogItem.name}（适配 ${AGE_PROFILES[input.ageGroup]?.classLabel ?? input.ageGroup}）`,
    `已完成 GB 6675.2 防吞咽安全校验：${cadResult.safety.passed ? '通过' : '发现超限'}（PLA 成本约 ¥${cadResult.costEstimate.materialCostYuan}）`
  ];

  return {
    facts,
    citations,
    output: attachEvidence(
      {
        module: 'toy-3d-studio',
        moldId,
        toyName: catalogItem.name,
        ageGroup: input.ageGroup,
        sourceContext: `${input.sourceTitle} — ${cleanGoal}`,
        educationalValue: cleanValue,
        inclusivePlaySteps: catalogItem.inclusivePlaySteps,
        ruralAdaptationTips: catalogItem.ruralAdaptationTips,
        recommendedParams: cadResult.params,
        cadResult,
        ragCitations: citations,
        ethicsLog: l1,
        disclaimer:
          '【3D 玩教具安全提示】导出标准 .STL 图纸与打印说明单后，发给学校机房或打印店线下制作即可（暂不硬件直连打印机）。打印完成后请用细砂纸轻磨边角毛刺，确认光滑无尖锐再投入班级。'
      },
      bundle
    )
  };
}