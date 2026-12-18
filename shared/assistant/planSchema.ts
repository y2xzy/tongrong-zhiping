import { MAX_PLAN_STEPS } from './limits';
import {
  ASSISTANT_TOOL_NAMES,
  type AssistantMissingField,
  type AssistantPlan,
  type AssistantPlanStep,
  type AssistantToolName
} from './types';

export type ValidateAssistantPlanResult =
  | { ok: true; plan: AssistantPlan }
  | { ok: false; errors: string[] };

const SCHEMA_VERSION = 'assistant-plan-v1';
const INTENTS = ['multi-step', 'single', 'clarify'] as const;
const REF_PATTERN = /^s([1-4])\.(artifact|citations|data|data\.[A-Za-z0-9_\u4e00-\u9fa5]+)$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function jsonDepth(value: unknown): number {
  if (Array.isArray(value)) {
    let max = 0;
    for (const item of value) max = Math.max(max, jsonDepth(item));
    return 1 + max;
  }
  if (isPlainObject(value)) {
    let max = 0;
    for (const key of Object.keys(value)) max = Math.max(max, jsonDepth(value[key]));
    return 1 + max;
  }
  return 0;
}

/** 检查参数里所有形如 { "$ref": "..." } 的引用对象是否合法、且只引用前面的步骤。 */
function validateRefObjects(
  value: unknown,
  currentStepNumber: number,
  location: string,
  errors: string[]
): void {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => validateRefObjects(item, currentStepNumber, `${location}[${idx}]`, errors));
    return;
  }
  if (!isPlainObject(value)) return;

  if (Object.prototype.hasOwnProperty.call(value, '$ref')) {
    const keys = Object.keys(value);
    const ref = value.$ref;
    if (keys.length !== 1 || typeof ref !== 'string') {
      errors.push(`${location} 的引用对象格式不对，只能写成 {"$ref":"s1.artifact"} 这种样子`);
      return;
    }
    const match = REF_PATTERN.exec(ref.trim());
    if (!match) {
      errors.push(`${location} 的引用 "${ref}" 不认识，只能引用已生成成果、标题、孩子化名或班型`);
      return;
    }
    const refStepNumber = Number(match[1]);
    if (refStepNumber >= currentStepNumber) {
      errors.push(`${location} 的引用 "${ref}" 指向了后面的步骤，只能引用前面的步骤`);
    }
    return;
  }

  for (const key of Object.keys(value)) {
    validateRefObjects(value[key], currentStepNumber, `${location}.${key}`, errors);
  }
}

export function validateAssistantPlan(raw: unknown): ValidateAssistantPlanResult {
  const errors: string[] = [];

  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['输出必须是一个 JSON 对象'] };
  }
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须是 "${SCHEMA_VERSION}"`);
  }
  const intent = raw.intent;
  if (typeof intent !== 'string' || !(INTENTS as readonly string[]).includes(intent)) {
    errors.push('intent 只能是 "multi-step"、"single" 或 "clarify"');
  }

  if (!Array.isArray(raw.steps)) {
    errors.push('steps 必须是数组');
  }
  const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
  if (rawSteps.length > MAX_PLAN_STEPS) {
    errors.push(`步骤最多 ${MAX_PLAN_STEPS} 步`);
  }

  const steps: AssistantPlanStep[] = [];
  const seenIds: string[] = [];

  rawSteps.forEach((rawStep, index) => {
    const stepNumber = index + 1;
    const expectedId = `s${stepNumber}`;
    const where = `第 ${stepNumber} 步`;
    if (!isPlainObject(rawStep)) {
      errors.push(`${where}必须是一个对象`);
      return;
    }

    if (rawStep.id !== expectedId) {
      errors.push(`${where}的 id 必须是 "${expectedId}"（按顺序依次为 s1、s2、s3、s4）`);
    }
    if (seenIds.includes(expectedId)) {
      errors.push(`${where}的 id 重复了`);
    }

    const tool = rawStep.tool;
    if (typeof tool !== 'string' || !(ASSISTANT_TOOL_NAMES as string[]).includes(tool)) {
      errors.push(`${where}的 tool 不在可用工具里`);
    }

    const argsValid = isPlainObject(rawStep.args);
    if (!argsValid) {
      errors.push(`${where}的 args 必须是对象`);
    } else {
      if (jsonDepth(rawStep.args) > 4) {
        errors.push(`${where}的 args 层级太深了（最多 4 层）`);
      }
      validateRefObjects(rawStep.args, stepNumber, `${where}的 args`, errors);
    }

    let dependsOn: string[] = [];
    if (!Array.isArray(rawStep.dependsOn)) {
      errors.push(`${where}的 dependsOn 必须是数组`);
    } else {
      const bad = rawStep.dependsOn.filter((dep) => typeof dep !== 'string');
      if (bad.length > 0) {
        errors.push(`${where}的 dependsOn 只能写步骤编号`);
      } else {
        dependsOn = rawStep.dependsOn as string[];
        for (const dep of dependsOn) {
          if (!seenIds.includes(dep)) {
            errors.push(`${where}的 dependsOn 只能引用排在它前面的步骤，不能写 "${dep}"`);
          }
        }
      }
    }

    if (typeof rawStep.critical !== 'boolean') {
      errors.push(`${where}的 critical 必须是 true 或 false`);
    }

    const reason = typeof rawStep.reason === 'string' ? rawStep.reason.trim() : '';
    if (!reason) {
      errors.push(`${where}必须有一句给老师看的 reason`);
    } else if (reason.length > 60) {
      errors.push(`${where}的 reason 太长了（最多 60 字）`);
    }

    seenIds.push(expectedId);
    if (argsValid && typeof tool === 'string' && (ASSISTANT_TOOL_NAMES as string[]).includes(tool)) {
      steps.push({
        id: expectedId,
        tool: tool as AssistantToolName,
        args: rawStep.args as Record<string, unknown>,
        dependsOn,
        critical: rawStep.critical === true,
        reason
      });
    }
  });

  // 显式检查循环依赖（只允许引用前面的步骤后本不会成环，这里再做一次兜底）。
  if (steps.length > 0) {
    const depMap = new Map<string, string[]>();
    steps.forEach((s) => depMap.set(s.id, s.dependsOn));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (id: string): boolean => {
      if (visiting.has(id)) return true;
      if (visited.has(id)) return false;
      visiting.add(id);
      for (const dep of depMap.get(id) ?? []) {
        if (depMap.has(dep) && hasCycle(dep)) return true;
      }
      visiting.delete(id);
      visited.add(id);
      return false;
    };
    if (steps.some((s) => hasCycle(s.id))) {
      errors.push('步骤之间不能互相循环依赖');
    }
  }

  const missing: AssistantMissingField[] = [];
  if (raw.missing !== undefined) {
    if (!Array.isArray(raw.missing)) {
      errors.push('missing 必须是数组');
    } else {
      raw.missing.forEach((item, index) => {
        const where = `第 ${index + 1} 条 missing`;
        if (!isPlainObject(item)) {
          errors.push(`${where}必须是一个对象`);
          return;
        }
        const field = typeof item.field === 'string' ? item.field.trim() : '';
        const question = typeof item.question === 'string' ? item.question.trim() : '';
        if (!field) errors.push(`${where}缺少 field`);
        if (!question) errors.push(`${where}缺少一句要问老师的话 question`);
        if (item.requiredForStepId !== undefined && typeof item.requiredForStepId !== 'string') {
          errors.push(`${where}的 requiredForStepId 必须是步骤编号字符串`);
        }
        if (field && question) {
          missing.push({
            field,
            question,
            ...(typeof item.requiredForStepId === 'string' && item.requiredForStepId
              ? { requiredForStepId: item.requiredForStepId }
              : {})
          });
        }
      });
    }
  }

  const reply = raw.reply === undefined ? '' : raw.reply;
  if (typeof reply !== 'string') {
    errors.push('reply 必须是字符串');
  }

  // intent / steps / missing 的组合约束
  if (missing.length > 0) {
    if (intent !== 'clarify') {
      errors.push('missing 不为空时 intent 必须是 "clarify"');
    }
    if (rawSteps.length > 0) {
      errors.push('missing 不为空时 steps 必须是空数组');
    }
  }
  if (intent === 'clarify') {
    if (missing.length < 1) errors.push('intent 为 "clarify" 时 missing 至少要有一条要问老师的话');
    if (rawSteps.length > 0) errors.push('intent 为 "clarify" 时 steps 必须是空数组');
  }
  if (intent === 'single' && rawSteps.length > 0) {
    errors.push('intent 为 "single" 时 steps 必须是空数组');
  }
  if (intent === 'multi-step' && (rawSteps.length < 1 || rawSteps.length > MAX_PLAN_STEPS)) {
    errors.push(`intent 为 "multi-step" 时 steps 要有 1 到 ${MAX_PLAN_STEPS} 步`);
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    plan: {
      schemaVersion: SCHEMA_VERSION,
      intent: intent as AssistantPlan['intent'],
      steps,
      missing,
      reply: typeof reply === 'string' ? reply : ''
    }
  };
}