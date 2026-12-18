/**
 * 多动作触发判断：前后端共用同一函数。
 * 只有“看起来像多个动作”的一句话才进入智能助手规划器；其余一律走原来的单步 /api/chat。
 */
const CONJUNCTION_RE = /(然后|接着|顺便|并且|同时|一起|依次|再帮|再改|再出|再生成|先.{0,16}再)/;

const ACTION_PATTERNS: RegExp[] = [
  /观察|分析|评估.*孩子|孩子的表现|区角表现/,
  /教案|备课|活动设计|教学方案|改课/,
  /教具|3[dD]|模型|图纸|打印件/,
  /成长档案|存档|记到档案/,
  /收藏|方案夹/,
  /导出|下载.*(Word|STL|图纸)/i,
  /指南|依据|知识库|查一下|为什么|怎么办/
];

export function shouldConsiderAssistant(message: string): boolean {
  const text = typeof message === 'string' ? message.trim() : '';
  if (text.length < 4) return false;
  if (CONJUNCTION_RE.test(text)) return true;
  let matchedGroups = 0;
  for (const pattern of ACTION_PATTERNS) {
    if (pattern.test(text)) matchedGroups += 1;
  }
  return matchedGroups >= 2;
}