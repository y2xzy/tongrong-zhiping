import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomicSync } from '../fs/atomicWrite';
import type { AgeGroup, DomainKey, KnowledgeCategory, KnowledgeChunk } from '../../shared/types';

/**
 * 知识库加载器：读取阶段 1 清洗产物、园本补充库、词表，并做字段校验。
 * 这里只做「结构校验 + privacyChecked 兜底过滤」，不重新推导 ageGroups / domains / keywords（清洗阶段已重建）。
 */

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

export const KB_DATA_FILE = 'knowledge_base.cleaned.json';
export const KB_MANIFEST_FILE = 'kb_manifest.json';
export const KB_CUSTOM_FILE = 'custom.json';
/** 开发者后台人工确认入库的共享条目（knowledge-base/admin/approved.json 的相对文件名） */
export const KB_APPROVED_FILE = 'approved.json';

const BUILTIN_CATEGORIES: ReadonlySet<string> = new Set(['policy', 'observation', 'curriculum', 'theory', 'case']);
const ALL_CATEGORIES: ReadonlySet<string> = new Set([...BUILTIN_CATEGORIES, 'custom']);
const AGE_GROUPS: readonly AgeGroup[] = ['3-4', '4-5', '5-6'];
const DOMAINS: readonly DomainKey[] = ['language', 'social', 'emotion', 'cognition', 'sensory'];

function isKnowledgeCategory(v: unknown): v is KnowledgeCategory {
  return typeof v === 'string' && ALL_CATEGORIES.has(v);
}

export interface Lexicons {
  /** 口语 → 术语映射（跳过以 _ 开头的说明键） */
  synonyms: Record<string, string[]>;
  /** 领域术语表 flat 135 词 + 所有同义词 value（小写），用于 noEvidence 门控 */
  domainTerms: string[];
  domainSet: Set<string>;
  /** 敏感词（只用于统计/排查；条目上的 sensitive 标记以清洗产物为准） */
  sensitiveTerms: string[];
}

export interface LoadedCorpus {
  entries: KnowledgeChunk[];
  skippedInvalid: number;
  skippedDuplicateIds: number;
  skippedUncheckedDocs: number;
  /** manifest / 条目上标记 withdrawn 的文档或切片：撤回后不再进入检索 */
  skippedWithdrawnDocs: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string');
}

function toAgeGroups(v: unknown): AgeGroup[] {
  if (!Array.isArray(v)) return [];
  const out: AgeGroup[] = [];
  for (const x of v) {
    if (x === '3-4' || x === '4-5' || x === '5-6') out.push(x);
  }
  return out;
}

function toDomains(v: unknown): DomainKey[] {
  if (!Array.isArray(v)) return [];
  const out: DomainKey[] = [];
  for (const x of v) {
    if (x === 'language' || x === 'social' || x === 'emotion' || x === 'cognition' || x === 'sensory') out.push(x);
  }
  return out;
}

export interface ParseChunkOptions {
  /** 是否允许 'custom' 分类（只有园本补充库允许） */
  allowCustom?: boolean;
  /** 允许的 category 白名单；不传时：内置 5 类（allowCustom 时再加 custom） */
  allowed?: ReadonlySet<string>;
}

/** 严格校验并把一条原始 JSON 转成 KnowledgeChunk；字段不合法返回 null。 */
export function parseKnowledgeChunk(raw: unknown, options: ParseChunkOptions = {}): KnowledgeChunk | null {
  if (!isRecord(raw)) return null;
  const id = raw.id;
  const content = raw.content;
  const docId = raw.docId;
  if (typeof id !== 'string' || !id.trim()) return null;
  if (typeof content !== 'string' || !content.trim()) return null;
  if (typeof docId !== 'string' || !docId.trim()) return null;

  if (!isKnowledgeCategory(raw.category)) return null;
  const category = raw.category;
  const allowed = options.allowed ?? (options.allowCustom ? null : BUILTIN_CATEGORIES);
  if (allowed) {
    if (!allowed.has(category)) return null;
  } else if (category !== 'custom') {
    return null;
  }

  const chunk: KnowledgeChunk = {
    id: id.trim(),
    source: typeof raw.source === 'string' ? raw.source : '',
    category,
    title: typeof raw.title === 'string' ? raw.title : '',
    ageGroups: toAgeGroups(raw.ageGroups),
    domains: toDomains(raw.domains),
    keywords: toStringArray(raw.keywords),
    content,
    docId: docId.trim(),
    docTitle: typeof raw.docTitle === 'string' ? raw.docTitle : ''
  };

  if (typeof raw.docType === 'string' && raw.docType) chunk.docType = raw.docType;
  if (raw.sensitive === true) chunk.sensitive = true;
  if (typeof raw.year === 'number' && Number.isFinite(raw.year)) chunk.year = raw.year;
  else if (raw.year === null) chunk.year = null;
  if (typeof raw.docNumber === 'string' && raw.docNumber.trim()) chunk.docNumber = raw.docNumber.trim();
  else if (raw.docNumber === null) chunk.docNumber = null;
  if (raw.privacyChecked === true) chunk.privacyChecked = true;
  if (typeof raw.contentHash === 'string' && raw.contentHash) chunk.contentHash = raw.contentHash;
  if (typeof raw.createdAt === 'string' && raw.createdAt) chunk.createdAt = raw.createdAt;
  const mergedFrom = toStringArray(raw.mergedFrom);
  if (mergedFrom.length > 0) chunk.mergedFrom = mergedFrom;
  if (raw.withdrawn === true) {
    chunk.withdrawn = true;
    if (typeof raw.withdrawnAt === 'string' && raw.withdrawnAt) chunk.withdrawnAt = raw.withdrawnAt;
    if (typeof raw.withdrawReason === 'string' && raw.withdrawReason) chunk.withdrawReason = raw.withdrawReason;
  }

  return chunk;
}

interface ManifestDocState {
  privacyChecked: boolean;
  withdrawn: boolean;
}

function readManifestState(dataDir: string): Map<string, ManifestDocState> | null {
  const manifestPath = path.join(dataDir, KB_MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) return null;
  const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(parsed)) return null;
  const map = new Map<string, ManifestDocState>();
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    const docId = item.docId;
    if (typeof docId !== 'string') continue;
    const withdrawn = item.withdrawn === true || item.status === 'withdrawn' || item.retracted === true;
    map.set(docId, { privacyChecked: item.privacyChecked === true, withdrawn });
  }
  return map;
}

/**
 * 读取内置知识库（knowledge_base.cleaned.json）。
 * 文件缺失或顶层结构损坏直接抛错（由调用方转成 kb_not_ready，不让服务崩溃）。
 * manifest（kb_manifest.json）若存在：privacyChecked !== true 的文档整篇不进生产索引。
 */
export function loadBuiltinCorpus(dataDir: string): LoadedCorpus {
  const filePath = path.join(dataDir, KB_DATA_FILE);
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到知识库数据文件 ${filePath}`);
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    throw new Error('知识库数据格式不对：缺少 entries 数组');
  }
  if (parsed.entries.length === 0) {
    throw new Error('知识库数据为空：entries 数组长度为 0');
  }

  const manifestState = readManifestState(dataDir);

  let skippedInvalid = 0;
  let skippedDuplicateIds = 0;
  let skippedUncheckedDocs = 0;
  let skippedWithdrawnDocs = 0;
  const seenIds = new Set<string>();
  const entries: KnowledgeChunk[] = [];

  for (const raw of parsed.entries) {
    const rawDocId = isRecord(raw) && typeof raw.docId === 'string' ? raw.docId.trim() : '';
    if (manifestState && rawDocId) {
      const docState = manifestState.get(rawDocId);
      if (!docState || docState.privacyChecked !== true) {
        skippedUncheckedDocs += 1;
        continue;
      }
      if (docState.withdrawn) {
        skippedWithdrawnDocs += 1;
        continue;
      }
    }
    const chunk = parseKnowledgeChunk(raw);
    if (!chunk) {
      skippedInvalid += 1;
      continue;
    }
    if (chunk.withdrawn === true) {
      skippedWithdrawnDocs += 1;
      continue;
    }
    if (seenIds.has(chunk.id)) {
      skippedDuplicateIds += 1;
      continue;
    }
    seenIds.add(chunk.id);
    entries.push(chunk);
  }

  return { entries, skippedInvalid, skippedDuplicateIds, skippedUncheckedDocs, skippedWithdrawnDocs };
}

/** 读取园本补充库（custom.json）；文件不存在视为空库。 */
export function loadCustomCorpus(dataDir: string): KnowledgeChunk[] {
  const filePath = path.join(dataDir, KB_CUSTOM_FILE);
  if (!fs.existsSync(filePath)) return [];
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    throw new Error('custom.json 格式不对：缺少 entries 数组');
  }
  const allowed = new Set(['custom']);
  const out: KnowledgeChunk[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.entries) {
    const chunk = parseKnowledgeChunk(raw, { allowed });
    if (!chunk || chunk.withdrawn === true || seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    out.push(chunk);
  }
  return out;
}

/** 写回园本补充库（单一共享文件；先写临时文件再改名，避免半截文件）。 */
export function saveCustomCorpus(dataDir: string, entries: KnowledgeChunk[]): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, KB_CUSTOM_FILE);
  const payload = { entries };
  // 保留“先写临时文件再 rename”的语义；Windows 下由助手做有限重试并每次换新临时文件名
  writeFileAtomicSync(filePath, JSON.stringify(payload, null, 1), { encoding: 'utf8' });
}

/**
 * 读取“开发者后台确认入库”的共享条目（approved.json）。
 * 文件不存在视为空；任何一条不合法只跳过该条，不影响内置库加载。
 */
export function loadApprovedCorpus(approvedFilePath: string): KnowledgeChunk[] {
  if (!fs.existsSync(approvedFilePath)) return [];
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(approvedFilePath, 'utf8'));
    if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return [];
    const out: KnowledgeChunk[] = [];
    const seen = new Set<string>();
    for (const raw of parsed.entries) {
      const chunk = parseKnowledgeChunk(raw, { allowed: ALL_CATEGORIES });
      if (!chunk || chunk.withdrawn === true || seen.has(chunk.id)) continue;
      seen.add(chunk.id);
      out.push(chunk);
    }
    return out;
  } catch {
    return [];
  }
}

/** 读取同义词表 / 领域术语表 / 敏感词表（默认放在 server/kb 目录）。 */
export function loadLexicons(lexiconDir: string = MODULE_DIR): Lexicons {
  const synPath = path.join(lexiconDir, 'synonyms.json');
  const domainPath = path.join(lexiconDir, 'domain_terms.json');
  const sensitivePath = path.join(lexiconDir, 'sensitive_terms.json');

  if (!fs.existsSync(synPath)) throw new Error(`找不到同义词表 ${synPath}`);
  if (!fs.existsSync(domainPath)) throw new Error(`找不到领域术语表 ${domainPath}`);

  const rawSyn: unknown = JSON.parse(fs.readFileSync(synPath, 'utf8'));
  if (!isRecord(rawSyn)) throw new Error('synonyms.json 格式不对：顶层应为对象');
  const synonyms: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(rawSyn)) {
    if (key.startsWith('_')) continue;
    const vals = toStringArray(value).map((s) => s.trim()).filter(Boolean);
    if (!key.trim() || vals.length === 0) continue;
    synonyms[key.trim()] = Array.from(new Set(vals));
  }

  const rawDomain: unknown = JSON.parse(fs.readFileSync(domainPath, 'utf8'));
  const flat = isRecord(rawDomain) ? toStringArray(rawDomain.flat) : [];
  if (flat.length === 0) throw new Error('domain_terms.json 格式不对：缺少 flat 数组');
  const domainTerms = Array.from(new Set(flat.map((s) => s.trim()).filter(Boolean)));
  const domainSet = new Set<string>();
  for (const t of domainTerms) domainSet.add(t.toLowerCase());
  for (const vals of Object.values(synonyms)) {
    for (const v of vals) domainSet.add(v.toLowerCase());
  }

  let sensitiveTerms: string[] = [];
  if (fs.existsSync(sensitivePath)) {
    const rawSens: unknown = JSON.parse(fs.readFileSync(sensitivePath, 'utf8'));
    if (isRecord(rawSens) && isRecord(rawSens.groups)) {
      const all: string[] = [];
      for (const group of Object.values(rawSens.groups)) {
        all.push(...toStringArray(group));
      }
      sensitiveTerms = Array.from(new Set(all.map((s) => s.trim()).filter(Boolean)));
    }
  }

  return { synonyms, domainTerms, domainSet, sensitiveTerms };
}