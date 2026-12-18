#!/usr/bin/env node
/**
 * 知识库数据审计脚本（只读）。
 *
 * 用法：node scripts/kb/audit.mjs [knowledge-base 目录]
 * 默认输入：<仓库上级>/knowledge-base/{knowledge_base.cleaned.json, kb_manifest.json}
 * 默认输出：<knowledge-base>/audit-report.json
 *
 * 检查项对应《01-知识库体检报告》7.2 节。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_VERSION = '1.0.0';

const kbDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '../../../knowledge-base');

const cleanedPath = path.join(kbDir, 'knowledge_base.cleaned.json');
const manifestPath = path.join(kbDir, 'kb_manifest.json');
const outPath = path.join(kbDir, 'audit-report.json');

function fail(msg) {
  console.error(`[audit] ${msg}`);
  process.exit(1);
}

if (!fs.existsSync(cleanedPath)) fail(`找不到 ${cleanedPath}`);
const cleanedRaw = fs.readFileSync(cleanedPath, 'utf8');
const cleaned = JSON.parse(cleanedRaw);
const entries = Array.isArray(cleaned.entries) ? cleaned.entries : fail('knowledge_base.cleaned.json 缺少 entries 数组');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : [];
if (!Array.isArray(manifest)) fail('kb_manifest.json 顶层应为数组');

const zhCount = (t) => {
  let n = 0;
  for (const ch of t) if (ch >= '\u4e00' && ch <= '\u9fff') n++;
  return n;
};
const enRatio = (t) => {
  if (!t) return 0;
  let n = 0;
  for (const ch of t) if (/[A-Za-z]/.test(ch)) n++;
  return n / t.length;
};

// ---------------------------------------------------------------- 基础统计
const total = entries.length;
const chars = entries.reduce((s, e) => s + String(e.content ?? '').length, 0);
const bytes = Buffer.byteLength(cleanedRaw, 'utf8');
const docIds = new Set(entries.map((e) => e.docId));
const sources = new Set(entries.map((e) => e.source));

const idCount = new Map();
const categoryDistribution = {};
let emptyFieldCount = 0;
const emptyFieldDetail = { id: 0, source: 0, title: 0, content: 0, docId: 0, docTitle: 0, category: 0, keywords: 0 };

for (const e of entries) {
  idCount.set(e.id, (idCount.get(e.id) ?? 0) + 1);
  categoryDistribution[e.category] = (categoryDistribution[e.category] ?? 0) + 1;

  let empty = false;
  for (const field of ['id', 'source', 'title', 'content', 'docId', 'docTitle', 'category']) {
    if (typeof e[field] !== 'string' || e[field].trim() === '') {
      emptyFieldDetail[field] += 1;
      empty = true;
    }
  }
  if (!Array.isArray(e.keywords) || e.keywords.length === 0) {
    emptyFieldDetail.keywords += 1;
    empty = true;
  }
  if (empty) emptyFieldCount += 1;
}

const idDuplicates = [...idCount.values()].filter((c) => c > 1).length;

// ---------------------------------------------------------------- 隐私扫描（清洗后应为 0）
const PRIVACY_PATTERNS = {
  phone: /(?<!\d)1[3-9]\d{9}(?!\d)/,
  phoneSep: /(?<!\d)1[3-9]\d[ \-]\d{4}[ \-]\d{4}(?!\d)/,
  wechat: /(?:微信|wechat|wx|vx|v信)\s*[:：]?\s*[A-Za-z][A-Za-z0-9_-]{4,}/i,
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  idCard: /\d{17}[\dXx]/,
  qq: /(?:QQ|扣扣)\s*[:：]?\s*\d{5,11}/,
  mobileContact: /(?:电话|手机|传真|座机|详询|咨询|联系(?:电话|方式)?)\s*[:：]?\s*[\d\-—－\s（）()]{7,}/,
  childName: /(?:儿童姓名|幼儿姓名|小朋友姓名|孩子姓名|姓名|观察对象|记录对象|被观察者)\s*[:：]\s*[\u4e00-\u9fa5]{1,4}(?=[\s，,、|（(]|$)/m,
  address: /(?:家庭住址|家庭地址|住址|现住址)\s*[:：]\s*[\u4e00-\u9fa5A-Za-z0-9#\-]{2,}/
};

const privacyHits = { phone: 0, wechat: 0, email: 0, idCard: 0, qq: 0, childName: 0, address: 0, contact: 0 };
const privacyHitSamples = [];
for (const e of entries) {
  const text = `${e.title ?? ''}\n${e.content ?? ''}`;
  if (PRIVACY_PATTERNS.phone.test(text) || PRIVACY_PATTERNS.phoneSep.test(text)) privacyHits.phone += 1;
  if (PRIVACY_PATTERNS.wechat.test(text)) privacyHits.wechat += 1;
  if (PRIVACY_PATTERNS.email.test(text)) privacyHits.email += 1;
  if (PRIVACY_PATTERNS.idCard.test(text)) privacyHits.idCard += 1;
  if (PRIVACY_PATTERNS.qq.test(text)) privacyHits.qq += 1;
  if (PRIVACY_PATTERNS.mobileContact.test(text)) privacyHits.contact += 1;
  if (PRIVACY_PATTERNS.childName.test(text)) privacyHits.childName += 1;
  if (PRIVACY_PATTERNS.address.test(text)) privacyHits.address += 1;

  if (privacyHitSamples.length < 30) {
    for (const [key, pat] of [
      ['phone', PRIVACY_PATTERNS.phone],
      ['phoneSep', PRIVACY_PATTERNS.phoneSep],
      ['wechat', PRIVACY_PATTERNS.wechat],
      ['email', PRIVACY_PATTERNS.email],
      ['idCard', PRIVACY_PATTERNS.idCard],
      ['qq', PRIVACY_PATTERNS.qq],
      ['contact', PRIVACY_PATTERNS.mobileContact],
      ['childName', PRIVACY_PATTERNS.childName],
      ['address', PRIVACY_PATTERNS.address]
    ]) {
      const m = pat.exec(text);
      if (m) privacyHitSamples.push({ id: e.id, type: key, excerpt: m[0].slice(0, 40) });
    }
  }
}

// 生产索引里的文档是否都已 privacyChecked（以 manifest 为唯一事实源）
const manifestById = new Map(manifest.map((m) => [m.docId, m]));
const uncheckedDocIdsInIndex = [...docIds].filter((docId) => manifestById.get(docId)?.privacyChecked !== true);
const manifestUncheckedDocs = manifest.filter((m) => m.privacyChecked !== true).map((m) => m.docId);

// ---------------------------------------------------------------- 重复
const norm = (t) => t.replace(/\s+/g, '');
const contentGroups = new Map();
for (const e of entries) {
  const key = norm(e.content ?? '');
  let g = contentGroups.get(key);
  if (!g) {
    g = [];
    contentGroups.set(key, g);
  }
  g.push(e);
}
const dupGroups = [...contentGroups.values()].filter((g) => g.length > 1);
const crossSource = dupGroups.filter((g) => new Set(g.map((e) => e.source)).size > 1);

const titleCount = new Map();
for (const e of entries) titleCount.set(e.title, (titleCount.get(e.title) ?? 0) + 1);
const duplicateTitleGroups = [...titleCount.values()].filter((c) => c > 1).length;

// ---------------------------------------------------------------- 元数据重建质量
let ageAllThree = 0;
let domainsAllFive = 0;
let domEmpty = 0;
let ageEmpty = 0;
const keywordSet = new Set();
let keywordNotInContent = 0;
let sensitiveCount = 0;
let policyTotal = 0;
let policyWithYear = 0;
let policyWithDocNumber = 0;
let noiseCount = 0;

const noiseSamples = [];
for (const e of entries) {
  const text = e.content ?? '';
  if (Array.isArray(e.ageGroups)) {
    if (e.ageGroups.length === 3) ageAllThree += 1;
    if (e.ageGroups.length === 0) ageEmpty += 1;
  }
  if (Array.isArray(e.domains)) {
    if (e.domains.length === 5) domainsAllFive += 1;
    if (e.domains.length === 0) domEmpty += 1;
  }
  const kws = Array.isArray(e.keywords) ? e.keywords : [];
  for (const k of kws) {
    keywordSet.add(k);
    if (!text.includes(k)) keywordNotInContent += 1;
  }
  if (e.sensitive === true) sensitiveCount += 1;

  if (e.category === 'policy') {
    policyTotal += 1;
    if (typeof e.year === 'number' && e.year > 0) policyWithYear += 1;
    if (typeof e.docNumber === 'string' && e.docNumber.trim()) policyWithDocNumber += 1;
  }

  const isPolicyMeta =
    e.category === 'policy' && (text.includes('公布日期') || text.includes('施行日期') || text.includes('法律法规分类'));
  const head = text.slice(0, 80);
  let noise = false;
  if (text.length < 120 && !isPolicyMeta) noise = true;
  else if (enRatio(text) > 0.4 && zhCount(text) < 50 && !isPolicyMeta) noise = true;
  else if (/\.(pdf|docx?|pptx?|txt)\b/i.test(head)) noise = true;
  else if (zhCount(text) < 40 && !isPolicyMeta) noise = true;
  if (noise) {
    noiseCount += 1;
    if (noiseSamples.length < 10) noiseSamples.push({ id: e.id, reason: 'noise-rule' });
  }
}

const ratio = (a, b) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : 0);
const result = {
  generatedAt: new Date().toISOString(),
  scriptVersion: SCRIPT_VERSION,
  inputFile: cleanedPath,
  bytes,
  bytesMB: Math.round((bytes / 1048576) * 100) / 100,
  chars,
  docsInIndex: docIds.size,
  sourceCount: sources.size,
  entriesCount: total,
  manifestCount: manifest.length,
  idDuplicates,
  emptyFieldCount,
  emptyFieldDetail,
  privacyHits,
  privacyHitSamples,
  privacyUncheckedDocs: uncheckedDocIdsInIndex.length,
  privacyUncheckedDocIds: uncheckedDocIdsInIndex.slice(0, 20),
  manifestUncheckedDocs: manifestUncheckedDocs.length,
  manifestUncheckedDocIds: manifestUncheckedDocs,
  duplicateContentGroups: dupGroups.length,
  crossSourceDuplicateGroups: crossSource.length,
  duplicateTitleGroups,
  ageGroupsAllThreeRatio: ratio(ageAllThree, total),
  ageGroupsEmptyRatio: ratio(ageEmpty, total),
  domainsAllFiveRatio: ratio(domainsAllFive, total),
  domainsEmptyRatio: ratio(domEmpty, total),
  keywordUniqueCount: keywordSet.size,
  keywordNotInContentCount: keywordNotInContent,
  keywordNotInContentRatio: ratio(keywordNotInContent, total),
  noiseCount,
  noiseSamples,
  sensitiveCount,
  sensitiveRatio: ratio(sensitiveCount, total),
  policyEntries: policyTotal,
  policyYearCoverage: ratio(policyWithYear, policyTotal),
  policyDocNumberCoverage: ratio(policyWithDocNumber, policyTotal),
  categoryDistribution
};

const checks = {
  entriesMatchesCleaned: result.entriesCount === entries.length,
  noIdDuplicates: result.idDuplicates === 0,
  privacyUncheckedDocsIsZero: result.privacyUncheckedDocs === 0,
  privacyHitsAllZero: Object.values(result.privacyHits).every((n) => n === 0),
  duplicateContentGroupsIsZero: result.duplicateContentGroups === 0,
  ageGroupsAllThreeRatioLe20: result.ageGroupsAllThreeRatio <= 0.2,
  domainsAllFiveRatioLe5: result.domainsAllFiveRatio <= 0.05,
  keywordUniqueAtLeast300: result.keywordUniqueCount >= 300,
  keywordNotInContentRatioZero: result.keywordNotInContentRatio === 0,
  sensitiveCountPositive: result.sensitiveCount > 0,
  policyYearCoverageAtLeast80: result.policyYearCoverage >= 0.8,
  noiseCountZero: result.noiseCount === 0
};
result.checks = checks;
result.allPassed = Object.values(checks).every(Boolean);

fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');

console.log(`[audit] 输入: ${cleanedPath}`);
console.log(
  `[audit] entries=${total} docs=${result.docsInIndex} manifest=${manifest.length} chars=${chars} bytes=${result.bytesMB}MB`
);
console.log(`[audit] idDuplicates=${result.idDuplicates} emptyFieldCount=${emptyFieldCount}`);
console.log(`[audit] privacyHits=${JSON.stringify(privacyHits)}`);
console.log(
  `[audit] privacyUncheckedDocs(inIndex)=${result.privacyUncheckedDocs} manifestUncheckedDocs=${manifestUncheckedDocs.length} [${manifestUncheckedDocs.join(',')}]`
);
console.log(
  `[audit] duplicateContentGroups=${result.duplicateContentGroups} crossSource=${crossSource.length} duplicateTitleGroups=${duplicateTitleGroups}`
);
console.log(
  `[audit] ageAllThree=${result.ageGroupsAllThreeRatio} domainsAllFive=${result.domainsAllFiveRatio} keywordUnique=${result.keywordUniqueCount} keywordNotInContentRatio=${result.keywordNotInContentRatio}`
);
console.log(
  `[audit] noiseCount=${noiseCount} sensitiveCount=${sensitiveCount} policyYearCoverage=${result.policyYearCoverage} policyDocNumberCoverage=${result.policyDocNumberCoverage}`
);
console.log(`[audit] checks: ${JSON.stringify(checks)}`);
console.log(`[audit] allPassed=${result.allPassed} → ${outPath}`);
if (Object.values(checks).some((v) => !v)) process.exitCode = 2;