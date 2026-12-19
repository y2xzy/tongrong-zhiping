import type { PlayZone } from './types';

export const SCENE_NAMES: PlayZone[] = [
  '入园问好',
  '进餐',
  '午睡',
  '盥洗如厕',
  '游戏活动',
  '同伴交往',
  '集体活动',
  '生活过渡环节',
  '建构区',
  '角色区',
  '美工区',
  '户外感统',
  '绘本阅读'
];

const SCENE_ALIAS_RE = new RegExp(
  `^(?:${SCENE_NAMES.join('|')})\\s*[：:]\\s*([^\\s，。、；；（）()]{1,5})$`
);

/**
 * D5：识别“入园问好：陈晨”“建构区：糖糖”这类“场景：幼儿化名”的句式。
 * 返回幼儿化名；不是该句式或化名不合法时返回空字符串。
 */
export function extractSceneChildAlias(text: string): string {
  const line = text.trim().split(/\r?\n/)[0]?.trim() ?? '';
  const match = SCENE_ALIAS_RE.exec(line);
  const name = match?.[1]?.trim() ?? '';
  if (!name || name.length > 5) return '';
  if (/^(老师|教师|家长|孩子|幼儿|宝宝|小朋友|同学|大家|我们|他|她|它)$/.test(name)) return '';
  if (/^[0-9]+$/.test(name)) return '';
  return name;
}