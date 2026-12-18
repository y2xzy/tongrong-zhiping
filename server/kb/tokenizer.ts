/**
 * 知识库分词器：不依赖任何第三方分词库。
 *
 * 规格（实施提示词 01 §五 / 离线评测 eval_kb_v2.py 同款）：
 *  - 归一化：全角转半角、去 HTML 标签、去「〔图〕」占位、连续空白压成一个空格、小写；
 *  - 中文连续段切成相邻二字组合（bigram），单字段落保留单字；
 *  - 英文/数字按整词保留并小写；
 *  - 停用字组成的 bigram（两个字符都是停用字）不进索引也不进查询：
 *      的 了 是 在 和 与 也 就 都 很 我 你 他 她 它 + 离线评测里同批加入的虚字
 *      （着 过 把 被 给 对 从 向 为 以 于 这 那 个 们 吗 呢 吧 啊 呀）。
 */

const STOP_CHARS = new Set<string>(
  Array.from('的了是在和与也就都很我你他她它着过把被给对从向为以于这那个们吗呢吧啊呀')
);

const CJK_SEGMENT = /[\u4e00-\u9fff]+/g;
const ALNUM_WORD = /[a-zA-Z0-9]+/g;
const HTML_TAG = /<\/?[a-zA-Z][^>]{0,200}>/g;

/** 全角 ASCII（U+FF01–U+FF5E）转半角；全角空格转普通空格。 */
function toHalfWidth(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x3000) {
      out += ' ';
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else {
      out += text[i];
    }
  }
  return out;
}

/** 归一化（只用于分词 / 比较，不改写入库的原文）。 */
export function normalizeForIndex(text: string): string {
  if (!text) return '';
  let t = text.replace(/\r\n?/g, '\n');
  t = toHalfWidth(t);
  t = t.replace(HTML_TAG, ' ');
  t = t.replace(/〔图〕/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t.toLowerCase();
}

/** 中文 bigram + 英文/数字整词。 */
export function tokenize(text: string): string[] {
  if (!text) return [];
  const norm = normalizeForIndex(text);
  const out: string[] = [];

  for (const m of norm.matchAll(CJK_SEGMENT)) {
    const seg = m[0];
    if (seg.length === 1) {
      out.push(seg);
      continue;
    }
    for (let i = 0; i < seg.length - 1; i++) {
      const a = seg[i];
      const b = seg[i + 1];
      if (STOP_CHARS.has(a) && STOP_CHARS.has(b)) continue;
      out.push(a + b);
    }
  }
  for (const m of norm.matchAll(ALNUM_WORD)) {
    out.push(m[0]);
  }
  return out;
}

/**
 * 抽取 query 中 4–6 字的连续中文短语（用于短语加成 +6）。
 * 返回去重后的短语列表（小写）。
 */
export function extractPhrases(query: string): string[] {
  if (!query) return [];
  const norm = normalizeForIndex(query);
  const phrases = new Set<string>();
  for (const m of norm.matchAll(CJK_SEGMENT)) {
    const seg = m[0];
    for (const len of [6, 5, 4]) {
      if (seg.length < len) continue;
      for (let i = 0; i + len <= seg.length; i++) {
        phrases.add(seg.slice(i, i + len));
      }
    }
  }
  return Array.from(phrases);
}