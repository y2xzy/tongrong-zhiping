import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import mammoth from 'mammoth';
import type { KnowledgeCategory, KnowledgeChunk } from '../../shared/types';
import { getDataDir } from '../auth/paths';
import { writeFileAtomicSync } from '../fs/atomicWrite';
import { KB_APPROVED_FILE, KB_CUSTOM_FILE, KB_DATA_FILE, loadBuiltinCorpus, loadCustomCorpus, loadLexicons } from './loader';
import { getKbService } from './search';

/**
 * 开发者后台「知识库管理」+ 教师个人库 的服务端存储与处理流程：
 *   上传 → 解析（txt/md/docx/pdf）→ 脱敏检查 → 分类建议 → 摘要建议 → 重复检测 / 敏感标记
 *   → 待处理区（pending.json）→ 开发者人工确认 → 写入共享库（approved.json）并重建检索索引
 * 数据文件（均在 getDataDir()/kb 下）：
 *   admin/pending.json    待处理 / 已处理条目
 *   admin/approved.json   开发者确认入库的共享条目（KnowledgeChunk[]）
 *   admin/audit.json      管理操作审计
 *   personal/<userId>.json 教师个人库（按账号隔离）
 */

// ---------------------------------------------------------------------------
// 分类
// ---------------------------------------------------------------------------

export type ManagementCategory = 'policy' | 'guide' | 'observation' | 'curriculum' | 'family' | 'school' | 'personal';

export interface ManagementCategoryMeta {
  key: ManagementCategory;
  label: string;
  /** 入库后在检索库里的 category；'personal' 不入共享库（null） */
  kbCategory: KnowledgeCategory | null;
}

export const MANAGEMENT_CATEGORIES: ManagementCategoryMeta[] = [
  { key: 'policy', label: '政策法规', kbCategory: 'policy' },
  { key: 'guide', label: '发展指南', kbCategory: 'policy' },
  { key: 'observation', label: '评估观察', kbCategory: 'observation' },
  { key: 'curriculum', label: '课程与活动', kbCategory: 'curriculum' },
  { key: 'family', label: '家园沟通', kbCategory: 'case' },
  { key: 'school', label: '园本经验', kbCategory: 'custom' },
  { key: 'personal', label: '教师个人库', kbCategory: null }
];

export const CATEGORY_LABEL_BY_KB: Record<KnowledgeCategory, string> = {
  policy: '政策法规 / 发展指南',
  observation: '评估观察',
  curriculum: '课程与活动',
  theory: '理论',
  case: '案例 / 家园沟通',
  custom: '园本经验 / 补充'
};

export function isManagementCategory(v: unknown): v is ManagementCategory {
  return typeof v === 'string' && MANAGEMENT_CATEGORIES.some((c) => c.key === v);
}

const CATEGORY_KEYWORDS: Record<Exclude<ManagementCategory, 'personal'>, string[]> = {
  policy: ['条例', '办法', '通知', '规定', '国务院', '教育部', '政府', '意见', '规划', '纲要', '法规', '法', '文件', '号'],
  guide: ['指南', '发展指南', '学习与发展', '核心经验', '3-6岁', '3—6岁', '发展目标', '年龄特点', '里程碑'],
  observation: ['观察', '评估', '记录', '轶事', '取样', '量表', '指标', '发展水平', '分析', '解读'],
  curriculum: ['活动', '教案', '课程', '游戏', '区域', '集体教学', '主题', '目标', '准备', '过程', '环节'],
  family: ['家长', '家园', '沟通', '祖辈', '爷爷奶奶', '家庭', '入户', '反馈话术', '微信'],
  school: ['园本', '本园', '我园', '案例', '经验', '总结', '教研', '反思', '实录']
};

const COPYRIGHT_PATTERN = /(版权所有|未经授权|未经许可|禁止转载|不得转载|内部资料|仅供内部|翻印必究|付费下载|付费文档)/;

// ---------------------------------------------------------------------------
// 路径
// ---------------------------------------------------------------------------

export function getKbRootDir(): string {
  return path.join(getDataDir(), 'kb');
}
export function getKbAdminDir(): string {
  return path.join(getKbRootDir(), 'admin');
}
export function getPendingFilePath(): string {
  return path.join(getKbAdminDir(), 'pending.json');
}
export function getApprovedFilePath(): string {
  return path.join(getKbAdminDir(), KB_APPROVED_FILE);
}
export function getKbAdminAuditPath(): string {
  return path.join(getKbAdminDir(), 'audit.json');
}
export function getPersonalDir(): string {
  return path.join(getKbRootDir(), 'personal');
}
export function getPersonalFilePath(userId: string): string {
  if (!/^[A-Za-z0-9_-]{2,80}$/.test(userId)) throw new KbAdminError('BAD_USER', '账号标识不合法。');
  return path.join(getPersonalDir(), `${userId}.json`);
}

export type KbAdminErrorCode =
  | 'UNSUPPORTED_FILE'
  | 'FILE_TOO_LARGE'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'ALREADY_REVIEWED'
  | 'UNPARSABLE'
  | 'NEEDS_ACK'
  | 'BAD_CATEGORY'
  | 'BAD_USER'
  | 'TOO_MANY_ITEMS';

export class KbAdminError extends Error {
  code: KbAdminErrorCode;
  constructor(code: KbAdminErrorCode, message: string) {
    super(message);
    this.name = 'KbAdminError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// 通用读写
// ---------------------------------------------------------------------------

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // 统一走原子写入助手（Windows EPERM/EACCES/EBUSY 有限重试 + 新临时文件名），不直接覆盖目标文件
  writeFileAtomicSync(filePath, JSON.stringify(data, null, 1), { encoding: 'utf8' });
}

export interface KbActor {
  id: string;
  username: string;
  displayName: string;
}

export interface KbAuditEntry {
  id: string;
  at: string;
  byUserId: string;
  byUsername: string;
  action: 'upload' | 'confirm' | 'reject' | 'delete' | 'personal_add' | 'personal_delete' | 'view';
  targetId: string;
  detail?: string;
}

export function appendKbAudit(entry: Omit<KbAuditEntry, 'id' | 'at'>): void {
  try {
    const file = getKbAdminAuditPath();
    const list = readJson<KbAuditEntry[]>(file, []);
    list.push({ ...entry, id: `kba_${randomBytes(5).toString('hex')}`, at: new Date().toISOString() });
    writeJsonAtomic(file, list.slice(-500));
  } catch {
    // 审计写入失败不阻断主流程
  }
}

export function getKbAudit(limit = 50): KbAuditEntry[] {
  const list = readJson<KbAuditEntry[]>(getKbAdminAuditPath(), []);
  return list.slice(-limit).reverse();
}

// ---------------------------------------------------------------------------
// 脱敏 / 敏感词 / 重复检测
// ---------------------------------------------------------------------------

export interface PersonalInfoHit {
  rule: 'phone' | 'id_card' | 'email' | 'landline' | 'bank_card';
  label: string;
  count: number;
  /** 脱敏后的样例（绝不保存原文） */
  sample: string;
}

function maskSample(raw: string): string {
  if (raw.length <= 4) return '****';
  return `${raw.slice(0, 3)}****${raw.slice(-2)}`;
}

/** 脱敏：把手机号 / 身份证号 / 邮箱 / 座机 / 银行卡号替换为占位符，并返回命中规则。 */
export function sanitizePersonalInfo(text: string): { text: string; hits: PersonalInfoHit[] } {
  let out = text;
  const hits: PersonalInfoHit[] = [];
  const rules: Array<{ rule: PersonalInfoHit['rule']; label: string; pattern: RegExp; replace: string }> = [
    { rule: 'id_card', label: '身份证号', pattern: /(?<!\d)\d{17}[\dXx](?!\d)/g, replace: '[已脱敏：身份证号]' },
    { rule: 'bank_card', label: '银行卡号', pattern: /(?<!\d)\d{16,19}(?!\d)/g, replace: '[已脱敏：卡号]' },
    { rule: 'phone', label: '手机号', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g, replace: '[已脱敏：手机号]' },
    { rule: 'landline', label: '座机号', pattern: /(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)/g, replace: '[已脱敏：座机号]' },
    { rule: 'email', label: '邮箱', pattern: /[\w.+-]+@[\w-]+(\.[\w-]+)+/g, replace: '[已脱敏：邮箱]' }
  ];
  for (const r of rules) {
    let count = 0;
    let sample = '';
    out = out.replace(r.pattern, (m) => {
      count += 1;
      if (!sample) sample = maskSample(m);
      return r.replace;
    });
    if (count > 0) hits.push({ rule: r.rule, label: r.label, count, sample });
  }
  return { text: out, hits };
}

let cachedSensitiveTerms: { dir: string; terms: string[] } | null = null;

function getSensitiveTerms(): string[] {
  const dir = getDataDir();
  if (cachedSensitiveTerms && cachedSensitiveTerms.dir === dir) return cachedSensitiveTerms.terms;
  try {
    const lex = loadLexicons();
    cachedSensitiveTerms = { dir, terms: lex.sensitiveTerms };
    return lex.sensitiveTerms;
  } catch {
    cachedSensitiveTerms = { dir, terms: [] };
    return [];
  }
}

export function findSensitiveTerms(text: string): string[] {
  const terms = getSensitiveTerms();
  const found: string[] = [];
  for (const term of terms) {
    if (term.length >= 2 && text.includes(term)) found.push(term);
    if (found.length >= 20) break;
  }
  return Array.from(new Set(found));
}

/** 归一化指纹：去掉空白与标点后取 sha1 前 16 位。 */
function contentFingerprint(text: string): string {
  const normalized = text.replace(/[\s\u3000]+/g, '').replace(/[，。、；：！？,.;:!?“”"'‘’（）()《》【】\[\]—-]/g, '');
  return createHash('sha1').update(normalized).digest('hex').slice(0, 16);
}

interface DuplicateIndex {
  key: string;
  map: Map<string, { id: string; title: string }>;
}

let builtinDupCache: DuplicateIndex | null = null;

function getBuiltinDupIndex(): Map<string, { id: string; title: string }> {
  const root = getKbRootDir();
  const file = path.join(root, KB_DATA_FILE);
  const key = `${file}:${fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0}`;
  if (builtinDupCache && builtinDupCache.key === key) return builtinDupCache.map;
  const map = new Map<string, { id: string; title: string }>();
  try {
    if (fs.existsSync(file)) {
      const entries = loadBuiltinCorpus(root).entries;
      for (const e of entries) {
        const fp = contentFingerprint(e.content);
        if (!map.has(fp)) map.set(fp, { id: e.id, title: e.docTitle || e.title });
      }
    }
  } catch {
    // 内置库不可用时跳过重复比对
  }
  builtinDupCache = { key, map };
  return map;
}

// ---------------------------------------------------------------------------
// 文件解析
// ---------------------------------------------------------------------------

export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
export const MAX_STORED_TEXT_CHARS = 60000;
export const MAX_PDF_STREAM_INFLATED_BYTES = 16 * 1024 * 1024;
export const MAX_PDF_TOTAL_INFLATED_BYTES = 32 * 1024 * 1024;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_DOCX_ENTRIES = 2000;

function isZlibOutputLimitError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger|larger than/i.test(err.message);
}

function validateDocxZipArchive(buffer: Buffer): void {
  // 读取 ZIP 中央目录：在真正交给 mammoth 解压前，先按条目数、未压缩总量和 ZIP64 限制校验
  const minEocdSize = 22;
  const maxComment = 0xffff;
  const searchStart = Math.max(0, buffer.length - minEocdSize - maxComment);
  let eocdOffset = -1;
  for (let i = buffer.length - minEocdSize; i >= searchStart; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new KbAdminError('UNPARSABLE', 'Word 文档结构不完整或已损坏。');
  }
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const directorySize = buffer.readUInt32LE(eocdOffset + 12);
  const directoryOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new KbAdminError('FILE_TOO_LARGE', 'Word 文档结构过大，已拒绝解析。');
  }
  if (totalEntries > MAX_DOCX_ENTRIES) {
    throw new KbAdminError('FILE_TOO_LARGE', `Word 文档压缩包条目过多（共 ${totalEntries} 个，上限 ${MAX_DOCX_ENTRIES} 个），已拒绝解析。`);
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new KbAdminError('UNPARSABLE', 'Word 文档压缩目录损坏，无法校验。');
  }
  let pos = directoryOffset;
  let totalUncompressed = 0;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new KbAdminError('UNPARSABLE', 'Word 文档压缩目录损坏，无法校验。');
    }
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new KbAdminError('FILE_TOO_LARGE', 'Word 文档使用了过大的 ZIP64 结构，已拒绝解析。');
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw new KbAdminError('FILE_TOO_LARGE', 'Word 文档解压后内容过大，已拒绝解析。');
    }
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    pos += 46 + nameLen + extraLen + commentLen;
  }
}

function cleanExtractedText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodePdfLiteral(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    if (next === 'n') { out += '\n'; i += 1; }
    else if (next === 'r') { out += '\r'; i += 1; }
    else if (next === 't') { out += '\t'; i += 1; }
    else if (next === 'b' || next === 'f') { i += 1; }
    else if (next === '(' || next === ')' || next === '\\') { out += next; i += 1; }
    else if (/[0-7]/.test(next)) {
      let oct = next;
      let j = i + 2;
      while (j < raw.length && oct.length < 3 && /[0-7]/.test(raw[j])) {
        oct += raw[j];
        j += 1;
      }
      out += String.fromCharCode(parseInt(oct, 8));
      i = j - 1;
    } else {
      i += 1;
    }
  }
  return out;
}

/** 从单个 PDF 内容流的文本操作符里提取文字（Tj / TJ / ' / "）。 */
function extractTextFromContentStream(content: string): string {
  const parts: string[] = [];
  const btBlocks = content.split(/\bBT\b/).slice(1);
  for (const block of btBlocks) {
    const segment = block.split(/\bET\b/)[0] ?? '';
    let i = 0;
    while (i < segment.length) {
      const ch = segment[i];
      if (ch === '(') {
        // 读取一个字面字符串（处理嵌套括号与转义）
        let depth = 1;
        let raw = '';
        i += 1;
        while (i < segment.length && depth > 0) {
          const c = segment[i];
          if (c === '\\') {
            raw += c + (segment[i + 1] ?? '');
            i += 2;
            continue;
          }
          if (c === '(') depth += 1;
          if (c === ')') {
            depth -= 1;
            if (depth === 0) { i += 1; break; }
          }
          raw += c;
          i += 1;
        }
        parts.push(decodePdfLiteral(raw));
        continue;
      }
      if (ch === '<' && segment[i + 1] !== '<') {
        const end = segment.indexOf('>', i + 1);
        if (end > i) {
          const hex = segment.slice(i + 1, end).replace(/\s+/g, '');
          let text = '';
          if (/^[0-9A-Fa-f]+$/.test(hex) && hex.length >= 2) {
            const bytes: number[] = [];
            for (let k = 0; k + 1 < hex.length; k += 2) bytes.push(parseInt(hex.slice(k, k + 2), 16));
            // 纯 ASCII 可见字符才解（CID 十六进制无 ToUnicode 时无法可靠解码）
            if (bytes.every((b) => b === 0 || (b >= 32 && b < 127))) {
              text = bytes.filter((b) => b !== 0).map((b) => String.fromCharCode(b)).join('');
            }
          }
          if (text) parts.push(text);
          i = end + 1;
          continue;
        }
      }
      if (ch === '\n' || ch === 'T' && /^T[*dD]/.test(segment.slice(i))) {
        parts.push('\n');
      }
      i += 1;
    }
    parts.push('\n');
  }
  return parts.join('');
}

/** 轻量 PDF 文本提取：拆 stream → zlib 解压 → 提取文本操作符；扫描件/加密/复杂中文 PDF 提取不到文字时返回 null。 */
export function extractPdfText(buffer: Buffer): string | null {
  try {
    const raw = buffer.toString('latin1');
    const chunks: string[] = [];
    const streamRe = /stream\r?\n/g;
    let match: RegExpExecArray | null;
    let totalInflatedBytes = 0;
    while ((match = streamRe.exec(raw)) !== null) {
      const start = match.index + match[0].length;
      const end = raw.indexOf('endstream', start);
      if (end < 0) break;
      const streamText = raw.slice(start, end).replace(/\r?\n$/, '');
      const streamBuf = Buffer.from(streamText, 'latin1');
      if (streamBuf.length === 0 || streamBuf.length > 4 * 1024 * 1024) continue;
      let decodedBuf: Buffer | null = null;
      try {
        decodedBuf = zlib.inflateSync(streamBuf, { maxOutputLength: MAX_PDF_STREAM_INFLATED_BYTES });
      } catch (err) {
        if (isZlibOutputLimitError(err)) {
          throw new KbAdminError('FILE_TOO_LARGE', 'PDF 内容流解压后过大，已拒绝解析。');
        }
        try {
          decodedBuf = zlib.inflateRawSync(streamBuf, { maxOutputLength: MAX_PDF_STREAM_INFLATED_BYTES });
        } catch (err2) {
          if (isZlibOutputLimitError(err2)) {
            throw new KbAdminError('FILE_TOO_LARGE', 'PDF 内容流解压后过大，已拒绝解析。');
          }
          decodedBuf = null;
        }
      }
      if (decodedBuf) {
        totalInflatedBytes += decodedBuf.length;
        if (totalInflatedBytes > MAX_PDF_TOTAL_INFLATED_BYTES) {
          throw new KbAdminError('FILE_TOO_LARGE', 'PDF 解压后的累计内容过大，已拒绝解析。');
        }
      }
      let decoded: string | null = decodedBuf ? decodedBuf.toString('latin1') : null;
      if (!decoded && /\bBT\b/.test(streamText)) decoded = streamText;
      if (!decoded || !/\bBT\b/.test(decoded)) continue;
      const text = extractTextFromContentStream(decoded);
      if (text.trim()) chunks.push(text);
      streamRe.lastIndex = end;
    }
    const merged = cleanExtractedText(chunks.join('\n'));
    const meaningful = merged.replace(/[\s\u0000-\u001f]/g, '');
    if (meaningful.length < 10) return null;
    return merged;
  } catch (err) {
    if (err instanceof KbAdminError) throw err;
    return null;
  }
}

export function fileExtension(fileName: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  return m ? m[1].toLowerCase() : '';
}

/** 解析上传文件为纯文本；解析失败返回 null（进待处理区标记“无法解析”）。 */
export async function parseUploadedBuffer(
  fileName: string,
  buffer: Buffer
): Promise<{ text: string | null; fileType: string; error?: string }> {
  const ext = fileExtension(fileName);
  const fileType = ext ? ext.toUpperCase() : 'TXT';
  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || ext === '') {
    return { text: buffer.toString('utf8').trim() ? cleanExtractedText(buffer.toString('utf8')) : null, fileType };
  }
  if (ext === 'docx') {
    // 文件头魔数校验：.docx 必须是 ZIP（PK\x03\x04），不能只信后缀
    if (
      buffer.length < 4 ||
      buffer[0] !== 0x50 ||
      buffer[1] !== 0x4b ||
      (buffer[2] !== 0x03 || buffer[3] !== 0x04)
    ) {
      throw new KbAdminError('UNSUPPORTED_FILE', '文件内容与 .docx 扩展名不匹配，请确认文件没有损坏或被改后缀。');
    }
    // 解析前先读取压缩目录，拒绝条目过多或解压膨胀超限的文档
    validateDocxZipArchive(buffer);
    try {
      const result = await mammoth.extractRawText({ buffer });
      const text = cleanExtractedText(result.value || '');
      return text ? { text, fileType } : { text: null, fileType, error: '文档里没有可用文字' };
    } catch (err) {
      if (err instanceof KbAdminError) throw err;
      return { text: null, fileType, error: 'Word 文档解析失败' };
    }
  }
  if (ext === 'doc') {
    return { text: null, fileType, error: '暂不支持旧版 .doc，请另存为 .docx 或 .pdf 后再上传' };
  }
  if (ext === 'pdf') {
    if (buffer.length < 5 || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new KbAdminError('UNSUPPORTED_FILE', '文件内容与 .pdf 扩展名不匹配，请确认文件没有损坏或被改后缀。');
    }
    const text = extractPdfText(buffer);
    return text ? { text, fileType } : { text: null, fileType, error: '未能从 PDF 中提取到文字（可能是扫描件或加密文件）' };
  }
  throw new KbAdminError('UNSUPPORTED_FILE', '只支持 txt / md / pdf / docx 四种文件。');
}

// ---------------------------------------------------------------------------
// 分类建议 / 摘要 / 分块
// ---------------------------------------------------------------------------

export function suggestCategory(text: string): { category: ManagementCategory | null; confidence: number; reasons: string[] } {
  const scores: Array<{ key: ManagementCategory; score: number; matched: string[] }> = [];
  for (const [key, words] of Object.entries(CATEGORY_KEYWORDS) as Array<[ManagementCategory, string[]]>) {
    const matched = words.filter((w) => text.includes(w));
    if (matched.length > 0) scores.push({ key, score: matched.length, matched });
  }
  if (scores.length === 0) return { category: null, confidence: 0, reasons: [] };
  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  const total = scores.reduce((sum, s) => sum + s.score, 0);
  const confidence = Math.round((top.score / total) * 100) / 100;
  return {
    category: top.key,
    confidence,
    reasons: top.matched.slice(0, 4).map((w) => `命中“${w}”`)
  };
}

export function makeSummary(text: string, maxLen = 100): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

/** 按段落把文本切成 ≤maxChars 的块（最多 maxChunks 块；不足一块也返回一块）。 */
export function chunkText(text: string, maxChars = 480, maxChunks = 6): string[] {
  const paragraphs = text
    .split(/\n+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const para of paragraphs) {
    if (current && current.length + para.length + 1 > maxChars) {
      chunks.push(current);
      current = para;
      if (chunks.length >= maxChunks) break;
    } else {
      current = current ? `${current}\n${para}` : para;
    }
  }
  if (current && chunks.length < maxChunks) chunks.push(current);
  // 单段特别长时硬切
  if (chunks.length === 0 && text.trim()) {
    const clean = text.replace(/\s+/g, ' ').trim();
    for (let i = 0; i < clean.length && chunks.length < maxChunks; i += maxChars) {
      chunks.push(clean.slice(i, i + maxChars));
    }
  }
  return chunks.map((c) => (c.length > maxChars * 2 ? `${c.slice(0, maxChars * 2)}…` : c));
}

// ---------------------------------------------------------------------------
// pending 待处理区
// ---------------------------------------------------------------------------

export type PendingStatus = 'pending_review' | 'needs_attention' | 'approved' | 'rejected';

export interface KbPendingItem {
  id: string;
  createdAt: string;
  createdBy: KbActor;
  fileName: string;
  fileType: string;
  title: string;
  status: PendingStatus;
  categorySuggestion: ManagementCategory | null;
  categoryConfidence: number;
  categoryReasons: string[];
  categoryFinal?: ManagementCategory | null;
  summary: string;
  previewText: string;
  /** 脱敏后的完整文本（≤60000 字）；列表接口不返回 */
  fullText?: string;
  charCount: number;
  flags: {
    personalInfo: PersonalInfoHit[];
    sensitiveTerms: string[];
    duplicateOf: { scope: 'shared' | 'pending'; id: string; title: string } | null;
    copyrightNotice: string | null;
  };
  needsAttentionReason?: string | null;
  reviewedBy?: KbActor | null;
  reviewedAt?: string | null;
  rejectReason?: string | null;
  approvedDocId?: string | null;
  approvedChunkIds?: string[];
}

interface PendingFile {
  items: KbPendingItem[];
}

function loadPendingFile(): PendingFile {
  const parsed = readJson<PendingFile>(getPendingFilePath(), { items: [] });
  return { items: Array.isArray(parsed.items) ? parsed.items : [] };
}

function savePendingFile(file: PendingFile): void {
  writeJsonAtomic(getPendingFilePath(), file);
}

export interface KbPendingPublic extends Omit<KbPendingItem, 'fullText'> {
  hasFullText: boolean;
}

function toPendingPublic(item: KbPendingItem): KbPendingPublic {
  const { fullText, ...rest } = item;
  return { ...rest, hasFullText: Boolean(fullText) };
}

export function listPending(status: PendingStatus | 'all' = 'pending_review'): KbPendingPublic[] {
  const file = loadPendingFile();
  const filtered = status === 'all' ? file.items : file.items.filter((i) => i.status === status);
  return filtered
    .slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map(toPendingPublic);
}

export function getPendingDetail(id: string): KbPendingItem | null {
  const file = loadPendingFile();
  return file.items.find((i) => i.id === id) ?? null;
}

/** 重复检测：对比已确认共享条目（内置库 + approved + custom）与待处理区里的其他条目。 */
function findDuplicate(sanitizedText: string, selfId: string): KbPendingItem['flags']['duplicateOf'] {
  const fp = contentFingerprint(sanitizedText);
  const builtin = getBuiltinDupIndex().get(fp);
  if (builtin) return { scope: 'shared', id: builtin.id, title: builtin.title };
  for (const entry of loadApprovedEntries()) {
    if (entry.contentHash === fp || contentFingerprint(entry.content) === fp) {
      return { scope: 'shared', id: entry.docId || entry.id, title: entry.docTitle || entry.title };
    }
  }
  try {
    for (const entry of loadCustomCorpus(getKbRootDir())) {
      if (contentFingerprint(entry.content) === fp) return { scope: 'shared', id: entry.docId || entry.id, title: entry.docTitle || entry.title };
    }
  } catch {
    // ignore
  }
  const pending = loadPendingFile().items;
  for (const other of pending) {
    if (other.id === selfId) continue;
    if (other.status !== 'pending_review' && other.status !== 'needs_attention') continue;
    if (other.fullText && contentFingerprint(other.fullText) === fp) {
      return { scope: 'pending', id: other.id, title: other.title };
    }
  }
  return null;
}

export interface UploadKnowledgeInput {
  fileName: string;
  /** 文件的 base64（不含 data: 前缀），或 data URL */
  contentBase64?: string;
  /** 纯文本直传（与 contentBase64 二选一） */
  text?: string;
}

/** 上传 → 解析 → 脱敏检查 → 分类建议 → 摘要 → 重复/敏感标记 → 待处理区。 */
export async function uploadKnowledge(input: UploadKnowledgeInput, actor: KbActor): Promise<KbPendingPublic> {
  const rawName = typeof input.fileName === 'string' ? input.fileName.trim() : '';
  if (!rawName || rawName.length > 200) throw new KbAdminError('INVALID_INPUT', '请选择要上传的文件。');
  const fileName = path.basename(rawName).slice(0, 120);

  let buffer: Buffer;
  if (typeof input.text === 'string' && input.text.trim()) {
    buffer = Buffer.from(input.text, 'utf8');
  } else if (typeof input.contentBase64 === 'string' && input.contentBase64.trim()) {
    const b64 = input.contentBase64.replace(/^data:[^;]+;base64,/, '');
    buffer = Buffer.from(b64, 'base64');
  } else {
    throw new KbAdminError('INVALID_INPUT', '文件内容为空。');
  }
  if (buffer.length === 0) throw new KbAdminError('INVALID_INPUT', '文件内容为空。');
  if (buffer.length > MAX_UPLOAD_BYTES) throw new KbAdminError('FILE_TOO_LARGE', '文件太大了（上限 3MB），请拆分后再上传。');

  const ext = fileExtension(fileName);
  if (!['txt', 'md', 'markdown', 'pdf', 'docx', 'doc', ''].includes(ext)) {
    throw new KbAdminError('UNSUPPORTED_FILE', '只支持 txt / md / pdf / docx 四种文件。');
  }
  // 纯文本文件直接 utf8 解码；二进制走解析器
  const parsed =
    input.text !== undefined && !input.contentBase64
      ? { text: cleanExtractedText(input.text), fileType: ext ? ext.toUpperCase() : 'TXT' }
      : await parseUploadedBuffer(fileName, buffer);

  const id = `imp_${randomBytes(6).toString('hex')}`;
  const title = fileName.replace(/\.[^.]+$/, '').slice(0, 80) || fileName;

  if (!parsed.text || parsed.text.trim().length < 10) {
    const item: KbPendingItem = {
      id,
      createdAt: new Date().toISOString(),
      createdBy: actor,
      fileName,
      fileType: parsed.fileType,
      title,
      status: 'needs_attention',
      categorySuggestion: null,
      categoryConfidence: 0,
      categoryReasons: [],
      summary: '',
      previewText: '',
      charCount: 0,
      flags: { personalInfo: [], sensitiveTerms: [], duplicateOf: null, copyrightNotice: null },
      needsAttentionReason: parsed.error || '无法解析：未提取到可用文字（可能是扫描件）'
    };
    const file = loadPendingFile();
    file.items.push(item);
    savePendingFile({ items: file.items.slice(-200) });
    appendKbAudit({ byUserId: actor.id, byUsername: actor.username, action: 'upload', targetId: id, detail: `无法解析：${fileName}` });
    return toPendingPublic(item);
  }

  const sanitized = sanitizePersonalInfo(parsed.text);
  const safeText = sanitized.text.slice(0, MAX_STORED_TEXT_CHARS);
  const sensitiveTerms = findSensitiveTerms(safeText);
  const suggested = suggestCategory(safeText);
  const copyrightMatch = COPYRIGHT_PATTERN.exec(safeText);
  const duplicateOf = findDuplicate(safeText, id);

  const item: KbPendingItem = {
    id,
    createdAt: new Date().toISOString(),
    createdBy: actor,
    fileName,
    fileType: parsed.fileType,
    title,
    status: 'pending_review',
    categorySuggestion: suggested.category,
    categoryConfidence: suggested.confidence,
    categoryReasons: suggested.reasons,
    summary: makeSummary(safeText, 100),
    previewText: safeText.slice(0, 1500),
    fullText: safeText,
    charCount: safeText.length,
    flags: {
      personalInfo: sanitized.hits,
      sensitiveTerms,
      duplicateOf,
      copyrightNotice: copyrightMatch ? `文中出现“${copyrightMatch[1]}”等字样，请确认已获授权` : null
    },
    needsAttentionReason: null
  };
  const file = loadPendingFile();
  file.items.push(item);
  savePendingFile({ items: file.items.slice(-200) });
  appendKbAudit({ byUserId: actor.id, byUsername: actor.username, action: 'upload', targetId: id, detail: fileName });
  return toPendingPublic(item);
}

// ---------------------------------------------------------------------------
// approved 已确认共享条目
// ---------------------------------------------------------------------------

interface ApprovedFile {
  entries: KnowledgeChunk[];
}

export function loadApprovedEntries(): KnowledgeChunk[] {
  const parsed = readJson<ApprovedFile>(getApprovedFilePath(), { entries: [] });
  return Array.isArray(parsed.entries) ? parsed.entries : [];
}

function saveApprovedEntries(entries: KnowledgeChunk[]): void {
  writeJsonAtomic(getApprovedFilePath(), { entries });
  // 同步刷新进程内检索索引（若服务已加载）
  try {
    const svc = getKbService();
    if (svc) svc.setApprovedEntries(entries);
  } catch {
    // 检索服务未就绪时忽略：重启后会自动加载 approved.json
  }
}

function rebuildApprovedChunks(item: KbPendingItem, category: ManagementCategory, title: string, text: string): KnowledgeChunk[] {
  const meta = MANAGEMENT_CATEGORIES.find((c) => c.key === category);
  if (!meta || !meta.kbCategory) throw new KbAdminError('BAD_CATEGORY', '共享库不能选择“教师个人库”分类。');
  const docHash = createHash('sha1').update(`${item.id}:${item.fileName}`).digest('hex').slice(0, 8);
  const docId = `IMPORT-${docHash}`;
  const pieces = chunkText(text, 480, 6);
  return pieces.map((content, idx) => ({
    id: `${docId}-${String(idx + 1).padStart(2, '0')}`,
    source: `开发者后台入库：${item.fileName}`,
    category: meta.kbCategory as KnowledgeCategory,
    title: pieces.length > 1 ? `${title}（${idx + 1}/${pieces.length}）` : title,
    ageGroups: [],
    domains: [],
    keywords: [],
    content,
    docId,
    docTitle: title,
    docType: item.fileType,
    sensitive: item.flags.sensitiveTerms.length > 0,
    year: null,
    docNumber: null,
    privacyChecked: true,
    contentHash: createHash('sha1').update(content).digest('hex')
  }));
}

export interface ConfirmPendingInput {
  category?: unknown;
  title?: unknown;
  acknowledgeFlags?: unknown;
}

/** 人工确认入库：校验分类、敏感/隐私/重复标记是否已确认，通过后写入共享库并重建索引。 */
export function confirmPending(
  id: string,
  input: ConfirmPendingInput,
  actor: KbActor
): { item: KbPendingPublic; docId: string; chunks: number } {
  const file = loadPendingFile();
  const item = file.items.find((i) => i.id === id);
  if (!item) throw new KbAdminError('NOT_FOUND', '找不到这条待处理内容。');
  if (item.status === 'approved' || item.status === 'rejected') {
    throw new KbAdminError('ALREADY_REVIEWED', '这条内容已经处理过了。');
  }
  if (item.status === 'needs_attention' || !item.fullText) {
    throw new KbAdminError('UNPARSABLE', '这条内容无法解析，不能直接入库；请转换为可复制文字的文件后重新上传。');
  }
  const category = input.category ?? item.categorySuggestion;
  if (!isManagementCategory(category)) throw new KbAdminError('BAD_CATEGORY', '请选择入库分类。');
  if (category === 'personal') throw new KbAdminError('BAD_CATEGORY', '共享库不能选择“教师个人库”分类。');
  const finalCategory = category as ManagementCategory;

  const flags = item.flags;
  const needsAck =
    flags.personalInfo.length > 0 || flags.sensitiveTerms.length > 0 || flags.duplicateOf !== null || Boolean(flags.copyrightNotice);
  if (needsAck && input.acknowledgeFlags !== true) {
    throw new KbAdminError('NEEDS_ACK', '这条内容带有隐私、敏感、重复或版权提示，请先确认“已核查并确认入库”。');
  }

  const rawTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 80) : item.title;
  const chunks = rebuildApprovedChunks(item, finalCategory, rawTitle, item.fullText);
  if (chunks.length === 0) throw new KbAdminError('UNPARSABLE', '内容为空，无法入库。');
  const docId = chunks[0].docId;

  // 同一文件重复确认：先清掉旧的同 docId 条目
  const approved = loadApprovedEntries().filter((e) => e.docId !== docId);
  approved.push(...chunks);
  saveApprovedEntries(approved);

  item.status = 'approved';
  item.categoryFinal = finalCategory;
  item.title = rawTitle;
  item.reviewedBy = actor;
  item.reviewedAt = new Date().toISOString();
  item.approvedDocId = docId;
  item.approvedChunkIds = chunks.map((c) => c.id);
  savePendingFile(file);
  appendKbAudit({
    byUserId: actor.id,
    byUsername: actor.username,
    action: 'confirm',
    targetId: id,
    detail: `${rawTitle} → ${finalCategory}（${chunks.length} 条）`
  });
  return { item: toPendingPublic(item), docId, chunks: chunks.length };
}

export function rejectPending(id: string, reason: unknown, actor: KbActor): KbPendingPublic {
  const file = loadPendingFile();
  const item = file.items.find((i) => i.id === id);
  if (!item) throw new KbAdminError('NOT_FOUND', '找不到这条待处理内容。');
  if (item.status === 'approved' || item.status === 'rejected') {
    throw new KbAdminError('ALREADY_REVIEWED', '这条内容已经处理过了。');
  }
  item.status = 'rejected';
  item.reviewedBy = actor;
  item.reviewedAt = new Date().toISOString();
  item.rejectReason = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
  savePendingFile(file);
  appendKbAudit({ byUserId: actor.id, byUsername: actor.username, action: 'reject', targetId: id, detail: item.rejectReason || '' });
  return toPendingPublic(item);
}

// ---------------------------------------------------------------------------
// 共享库浏览 / 删除
// ---------------------------------------------------------------------------

export interface SharedEntryRow {
  entryId: string;
  docId: string;
  title: string;
  docTitle: string;
  category: KnowledgeCategory;
  categoryLabel: string;
  source: 'builtin' | 'custom' | 'approved';
  sourceLabel: string;
  snippet: string;
  sensitive: boolean;
  removable: boolean;
  year: number | null;
}

interface SharedCache {
  key: string;
  rows: SharedEntryRow[];
}

let sharedRowsCache: SharedCache | null = null;

function getSharedRows(): SharedEntryRow[] {
  const root = getKbRootDir();
  const dataFile = path.join(root, KB_DATA_FILE);
  const customFile = path.join(root, KB_CUSTOM_FILE);
  const approvedFile = getApprovedFilePath();
  const stat = (f: string) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
  const key = `${root}:${stat(dataFile)}:${stat(customFile)}:${stat(approvedFile)}:${fs.existsSync(getPendingFilePath()) ? stat(getPendingFilePath()) : 0}`;
  if (sharedRowsCache && sharedRowsCache.key === key) return sharedRowsCache.rows;

  const rows: SharedEntryRow[] = [];
  try {
    if (fs.existsSync(dataFile)) {
      const builtin = loadBuiltinCorpus(root);
      for (const e of builtin.entries) {
        rows.push({
          entryId: e.id,
          docId: e.docId,
          title: e.title || e.docTitle,
          docTitle: e.docTitle || e.title,
          category: e.category,
          categoryLabel: CATEGORY_LABEL_BY_KB[e.category],
          source: 'builtin',
          sourceLabel: '内置库',
          snippet: e.content.replace(/\s+/g, ' ').slice(0, 90),
          sensitive: e.sensitive === true,
          removable: false,
          year: typeof e.year === 'number' ? e.year : null
        });
      }
    }
  } catch {
    // ignore
  }
  try {
    if (fs.existsSync(customFile)) {
      for (const e of loadCustomCorpus(root)) {
        rows.push({
          entryId: e.id,
          docId: e.docId,
          title: e.title || e.docTitle,
          docTitle: e.docTitle || e.title,
          category: e.category,
          categoryLabel: CATEGORY_LABEL_BY_KB[e.category],
          source: 'custom',
          sourceLabel: '园本补充库',
          snippet: e.content.replace(/\s+/g, ' ').slice(0, 90),
          sensitive: e.sensitive === true,
          removable: true,
          year: typeof e.year === 'number' ? e.year : null
        });
      }
    }
  } catch {
    // ignore
  }
  for (const e of loadApprovedEntries()) {
    rows.push({
      entryId: e.id,
      docId: e.docId,
      title: e.title || e.docTitle,
      docTitle: e.docTitle || e.title,
      category: e.category,
      categoryLabel: CATEGORY_LABEL_BY_KB[e.category],
      source: 'approved',
      sourceLabel: '后台确认入库',
      snippet: e.content.replace(/\s+/g, ' ').slice(0, 90),
      sensitive: e.sensitive === true,
      removable: true,
      year: typeof e.year === 'number' ? e.year : null
    });
  }
  sharedRowsCache = { key, rows };
  return rows;
}

export interface SharedListQuery {
  category?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export function listSharedEntries(query: SharedListQuery): {
  items: SharedEntryRow[];
  total: number;
  page: number;
  pageSize: number;
  categoryCounts: Record<string, number>;
} {
  const rows = getSharedRows();
  const categoryCounts: Record<string, number> = {};
  for (const r of rows) categoryCounts[r.category] = (categoryCounts[r.category] ?? 0) + 1;
  let filtered = rows;
  if (query.category && query.category !== 'all') {
    const meta = MANAGEMENT_CATEGORIES.find((c) => c.key === query.category);
    if (meta && meta.kbCategory) filtered = filtered.filter((r) => r.category === meta.kbCategory);
    else if (query.category in CATEGORY_LABEL_BY_KB) filtered = filtered.filter((r) => r.category === query.category);
    else filtered = [];
  }
  const q = (query.q ?? '').trim().toLowerCase();
  if (q) filtered = filtered.filter((r) => r.title.toLowerCase().includes(q) || r.docTitle.toLowerCase().includes(q) || r.snippet.toLowerCase().includes(q));
  const pageSize = Math.min(Math.max(Math.round(query.pageSize || 10), 1), 50);
  const total = filtered.length;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(Math.round(query.page || 1), 1), maxPage);
  const start = (page - 1) * pageSize;
  return { items: filtered.slice(start, start + pageSize), total, page, pageSize, categoryCounts };
}

/** 删除共享条目：后台确认入库的按 docId 整篇删除；园本补充库走 KbService.deleteCustom。内置库只读不可删。 */
export function deleteSharedEntry(entryId: string, actor: KbActor): { removed: number } {
  const id = entryId.trim();
  if (!id) throw new KbAdminError('INVALID_INPUT', '缺少条目编号。');
  if (id.startsWith('IMPORT-')) {
    const approved = loadApprovedEntries();
    const next = approved.filter((e) => e.docId !== id && e.id !== id);
    const removed = approved.length - next.length;
    if (removed === 0) throw new KbAdminError('NOT_FOUND', '找不到这条已入库内容。');
    saveApprovedEntries(next);
    // 同步 pending 里的状态说明
    const file = loadPendingFile();
    let changed = false;
    for (const item of file.items) {
      if (item.approvedDocId === id) {
        item.rejectReason = '已从共享库删除';
        changed = true;
      }
    }
    if (changed) savePendingFile(file);
    appendKbAudit({ byUserId: actor.id, byUsername: actor.username, action: 'delete', targetId: id, detail: `删除后台入库条目 ${removed} 条` });
    return { removed };
  }
  if (id.startsWith('CUSTOM-')) {
    const svc = getKbService();
    if (!svc) throw new KbAdminError('NOT_FOUND', '知识库服务暂时不可用。');
    try {
      svc.deleteCustom(id);
    } catch (err) {
      if (err instanceof Error && err.name === 'KbValidationError') {
        throw new KbAdminError('NOT_FOUND', '找不到这条园本补充库内容。');
      }
      throw err;
    }
    appendKbAudit({ byUserId: actor.id, byUsername: actor.username, action: 'delete', targetId: id, detail: '删除园本补充库条目' });
    return { removed: 1 };
  }
  throw new KbAdminError('BAD_CATEGORY', '内置知识库条目为只读，不能删除。');
}

// ---------------------------------------------------------------------------
// 教师个人库（按账号隔离）
// ---------------------------------------------------------------------------

interface PersonalFile {
  ownerUserId: string;
  updatedAt: string;
  entries: KnowledgeChunk[];
}

function loadPersonalFile(userId: string): PersonalFile {
  const file = getPersonalFilePath(userId);
  const parsed = readJson<PersonalFile>(file, { ownerUserId: userId, updatedAt: '', entries: [] });
  if (parsed.ownerUserId && parsed.ownerUserId !== userId) {
    return { ownerUserId: userId, updatedAt: '', entries: [] };
  }
  return { ownerUserId: userId, updatedAt: parsed.updatedAt || '', entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
}

export interface PersonalEntryRow {
  entryId: string;
  docId: string;
  title: string;
  snippet: string;
  charCount: number;
  createdAt: string;
  sensitive: boolean;
}

/** 检索时调用：只加载当前登录账号自己的个人库条目。 */
export function loadPersonalEntries(userId: string): KnowledgeChunk[] {
  try {
    return loadPersonalFile(userId).entries;
  } catch {
    return [];
  }
}

export function listPersonalEntries(userId: string): PersonalEntryRow[] {
  const entries = loadPersonalFile(userId).entries;
  const docs = new Map<string, PersonalEntryRow>();
  for (const e of entries) {
    if (docs.has(e.docId)) continue;
    docs.set(e.docId, {
      entryId: e.docId,
      docId: e.docId,
      title: e.docTitle || e.title,
      snippet: e.content.replace(/\s+/g, ' ').slice(0, 80),
      charCount: entries.filter((x) => x.docId === e.docId).reduce((sum, x) => sum + x.content.length, 0),
      createdAt: e.createdAt || '',
      sensitive: e.sensitive === true
    });
  }
  return Array.from(docs.values());
}

export function addPersonalEntry(userId: string, input: { title?: unknown; content?: unknown }): { docId: string; chunks: number } {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const contentRaw = typeof input.content === 'string' ? input.content.trim() : '';
  if (title.length < 1 || title.length > 60) throw new KbAdminError('INVALID_INPUT', '标题请填写 1–60 个字。');
  if (contentRaw.length < 10 || contentRaw.length > 5000) throw new KbAdminError('INVALID_INPUT', '正文请填写 10–5000 个字。');
  const sanitized = sanitizePersonalInfo(contentRaw);
  const sensitiveTerms = findSensitiveTerms(sanitized.text);
  const file = loadPersonalFile(userId);
  if (file.entries.length >= 300) throw new KbAdminError('TOO_MANY_ITEMS', '个人库条目已达上限，请先删除不用的内容。');
  const docHash = createHash('sha1').update(`${userId}:${title}:${Date.now()}:${randomBytes(4).toString('hex')}`).digest('hex').slice(0, 8);
  const docId = `PERSONAL-${docHash}`;
  if (file.entries.some((e) => e.docId === docId)) throw new KbAdminError('INVALID_INPUT', '请稍后重试。');
  const pieces = chunkText(sanitized.text, 400, 3);
  const now = new Date().toISOString();
  const chunks: KnowledgeChunk[] = pieces.map((content, idx) => ({
    id: `${docId}-${String(idx + 1).padStart(2, '0')}`,
    source: '教师个人库',
    category: 'custom',
    title: pieces.length > 1 ? `${title}（${idx + 1}/${pieces.length}）` : title,
    ageGroups: [],
    domains: [],
    keywords: [],
    content,
    docId,
    docTitle: title,
    docType: 'TXT',
    sensitive: sensitiveTerms.length > 0,
    year: null,
    docNumber: null,
    privacyChecked: true,
    contentHash: createHash('sha1').update(content).digest('hex'),
    createdAt: now
  }));
  file.entries.push(...chunks);
  file.updatedAt = now;
  writeJsonAtomic(getPersonalFilePath(userId), file);
  appendKbAudit({ byUserId: userId, byUsername: userId, action: 'personal_add', targetId: docId, detail: title });
  return { docId, chunks: chunks.length };
}

export function deletePersonalEntry(userId: string, entryId: string): { removed: number } {
  const id = entryId.trim();
  const file = loadPersonalFile(userId);
  const next = file.entries.filter((e) => e.docId !== id && e.id !== id);
  const removed = file.entries.length - next.length;
  if (removed === 0) throw new KbAdminError('NOT_FOUND', '找不到这条个人库内容。');
  file.entries = next;
  file.updatedAt = new Date().toISOString();
  writeJsonAtomic(getPersonalFilePath(userId), file);
  appendKbAudit({ byUserId: userId, byUsername: userId, action: 'personal_delete', targetId: id, detail: '' });
  return { removed };
}

/** P0-3 删除保护：按关键字/自定义条件清理当前账号个人库条目（用于删除孩子、班级、会话相关索引）。 */
export function removePersonalEntriesMatching(
  userId: string,
  matcher: (entry: KnowledgeChunk) => boolean
): { removedDocs: number; removedEntries: number; docIds: string[] } {
  const file = loadPersonalFile(userId);
  const removedEntriesList = file.entries.filter((entry) => matcher(entry));
  if (removedEntriesList.length === 0) return { removedDocs: 0, removedEntries: 0, docIds: [] };
  const docIds = Array.from(new Set(removedEntriesList.map((entry) => entry.docId)));
  const next = file.entries.filter((entry) => !matcher(entry));
  file.entries = next;
  file.updatedAt = new Date().toISOString();
  writeJsonAtomic(getPersonalFilePath(userId), file);
  appendKbAudit({ byUserId: userId, byUsername: userId, action: 'personal_delete', targetId: docIds.join(','), detail: '' });
  return { removedDocs: docIds.length, removedEntries: removedEntriesList.length, docIds };
}

/** 测试用：清空模块内跨数据目录的缓存 */
export function resetKbAdminCachesForTests(): void {
  builtinDupCache = null;
  sharedRowsCache = null;
  cachedSensitiveTerms = null;
}