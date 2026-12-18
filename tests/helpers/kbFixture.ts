import fs from 'node:fs';
import path from 'node:path';

/**
 * 知识库单元测试用的小型语料（9 篇 / 12 条切片）。
 * 放在 <dataDir>/kb/ 下：knowledge_base.cleaned.json、kb_manifest.json、custom.json。
 * 词表（synonyms.json / domain_terms.json / sensitive_terms.json）仍用 server/kb 下的真实文件。
 */

const LONG_COMMON =
  '同伴冲突是幼儿社会性发展中的常见问题，教师可以引导幼儿学习轮流和分享，用协商的办法解决争抢玩具的冲突，' +
  '并在日常游戏中练习表达自己的想法与感受，逐步提高同伴交往能力，形成良好的班级氛围。' +
  '教师还可以通过绘本阅读和情景表演，引导幼儿理解他人的感受，学会用语言表达自己的需求与情绪，学习和平解决同伴冲突的方法。';

export const FIXTURE_ENTRIES = [
  {
    id: 'T-OBS-1-01',
    source: '测试观察库 / obs',
    category: 'observation',
    title: '轶事记录法：观察记录幼儿行为的方法',
    ageGroups: ['3-4', '4-5'],
    domains: ['language'],
    keywords: ['轶事记录', '观察', '行为描述'],
    content:
      '轶事记录法是幼儿教师最常用的观察记录方法之一。教师用轶事记录客观描述幼儿在游戏中的行为表现，再结合观察记录进行分析。写观察记录时要区分事实与推测，行为描述要具体。',
    docId: 'T-OBS-1',
    docTitle: '幼儿行为观察记录方法',
    docType: 'PDF'
  },
  {
    id: 'T-OBS-1-02',
    source: '测试观察库 / obs',
    category: 'observation',
    title: '时间取样法与事件取样法',
    ageGroups: ['3-4', '4-5'],
    domains: ['cognition'],
    keywords: ['时间取样', '事件取样', '观察'],
    content:
      '时间取样法是在固定时间间隔观察并记录幼儿行为的方法；事件取样法在特定行为发生时记录。两种方法都常用于幼儿行为观察记录，和轶事记录互相补充。',
    docId: 'T-OBS-1',
    docTitle: '幼儿行为观察记录方法',
    docType: 'PDF'
  },
  {
    id: 'T-OBS-1-03',
    source: '测试观察库 / obs',
    category: 'observation',
    title: '观察记录表的写法',
    ageGroups: ['4-5', '5-6'],
    domains: ['language'],
    keywords: ['观察', '记录表', '取样'],
    content:
      '观察记录表一般包含观察对象、观察时间、观察方法、行为描述和教师分析。轶事记录、时间取样、事件取样都可以做成记录表，方便老师现场记录孩子的行为。',
    docId: 'T-OBS-1',
    docTitle: '幼儿行为观察记录方法',
    docType: 'PDF'
  },
  {
    id: 'T-POL-1-01',
    source: '测试政策库 / policy',
    category: 'policy',
    title: '中华人民共和国学前教育法',
    ageGroups: ['3-4', '4-5', '5-6'],
    domains: [],
    keywords: ['学前教育法', '融合教育', '普惠', '法规'],
    content:
      '中华人民共和国学前教育法规定，国家保障适龄儿童接受学前教育，发展普惠性学前教育，保障残疾儿童、特殊需要儿童平等接受学前教育的权利，推进融合教育，促进学前教育公平。',
    docId: 'T-POL-1',
    docTitle: '中华人民共和国学前教育法',
    docType: 'TXT',
    year: 2024,
    docNumber: '主席令第二十二号'
  },
  {
    id: 'T-POL-1-02',
    source: '测试政策库 / policy',
    category: 'policy',
    title: '残疾人教育条例',
    ageGroups: ['3-4', '4-5', '5-6'],
    domains: [],
    keywords: ['残疾人教育条例', '融合教育', '法规'],
    content:
      '残疾人教育条例规定，残疾人教育应当根据残疾类别与程度，采取普通教育方式或者特殊教育方式，优先采取普通教育方式，积极推进融合教育，保障残疾儿童少年平等接受教育的权利。',
    docId: 'T-POL-1',
    docTitle: '中华人民共和国学前教育法',
    docType: 'TXT',
    year: 2017,
    docNumber: '国务院令第674号'
  },
  {
    id: 'T-POL-2-01',
    source: '测试政策库 / policy',
    category: 'policy',
    title: '关于推进融合教育的实施意见',
    ageGroups: ['3-4', '4-5', '5-6'],
    domains: [],
    keywords: ['融合教育', '政策'],
    content:
      '关于推进融合教育的实施意见提出，各地要完善融合教育支持保障机制，加强资源教室建设，配备特教教师，为特殊需要儿童提供适宜的支持。',
    docId: 'T-POL-2',
    docTitle: '地方融合教育实施意见',
    docType: 'TXT',
    year: null,
    docNumber: null
  },
  {
    id: 'T-SENS-1-01',
    source: '测试专业库 / theory',
    category: 'theory',
    title: '自闭症诊断量表与治疗',
    ageGroups: ['3-4', '4-5', '5-6'],
    domains: ['social'],
    keywords: ['自闭症', '量表', '治疗'],
    content:
      '自闭症儿童常用诊断量表进行筛查评估，确诊后需要到专业机构接受康复训练治疗，药物治疗需遵医嘱，家长应及时带孩子到医院门诊就诊。',
    docId: 'T-SENS-1',
    docTitle: '特殊儿童评估手册',
    docType: 'PDF',
    sensitive: true
  },
  {
    id: 'T-DUP-A-01',
    source: '测试观察库 / obs',
    category: 'curriculum',
    title: '同伴冲突的解决策略（A）',
    ageGroups: ['4-5'],
    domains: ['social'],
    keywords: ['同伴冲突', '社会', '分享', '轮流'],
    content: `${LONG_COMMON}A 结尾补充：社会领域活动可以设计角色游戏，帮助幼儿练习轮流和分享。`,
    docId: 'T-DUP-A',
    docTitle: '同伴冲突的解决策略（A）',
    docType: 'DOCX'
  },
  {
    id: 'T-DUP-B-01',
    source: '测试教研库 / case',
    category: 'case',
    title: '同伴冲突的解决策略（B）',
    ageGroups: ['4-5'],
    domains: ['social'],
    keywords: ['同伴冲突', '社会', '分享', '轮流'],
    content: `${LONG_COMMON}B 结尾补充：家园共育也很重要，可以请家长配合记录孩子在家的表现。`,
    docId: 'T-DUP-B',
    docTitle: '同伴冲突的解决策略（B）',
    docType: 'DOCX'
  },
  {
    id: 'T-DOC-3-01',
    source: '测试观察库 / obs',
    category: 'observation',
    title: '入园适应：分离焦虑的表现',
    ageGroups: ['3-4'],
    domains: ['emotion'],
    keywords: ['分离焦虑', '入园适应', '安全感'],
    content:
      '小班新生入园时常常出现分离焦虑：哭闹、拒绝入园、抱着家长不放。教师要先接纳幼儿的情绪，用拥抱和陪伴建立安全感，帮助幼儿逐步适应入园生活。',
    docId: 'T-DOC-3',
    docTitle: '小班入园适应与分离焦虑',
    docType: 'PDF'
  },
  {
    id: 'T-DOC-3-02',
    source: '测试观察库 / obs',
    category: 'observation',
    title: '分离焦虑的缓解策略',
    ageGroups: ['3-4'],
    domains: ['emotion'],
    keywords: ['分离焦虑', '入园适应', '安全感'],
    content:
      '缓解分离焦虑可以采用渐进式入园：先短时间陪伴，再逐步延长在园时间；教师用固定的告别仪式、熟悉的玩具和稳定的作息，给幼儿可预期的安全感。',
    docId: 'T-DOC-3',
    docTitle: '小班入园适应与分离焦虑',
    docType: 'PDF'
  },
  {
    id: 'T-DOC-3-03',
    source: '测试观察库 / obs',
    category: 'observation',
    title: '分离焦虑的家园沟通',
    ageGroups: ['3-4'],
    domains: ['emotion'],
    keywords: ['分离焦虑', '入园适应', '家园'],
    content:
      '面对分离焦虑，家园沟通要一致：教师向家长说明入园适应的规律，请家长坚持按时送园、不要偷偷离开，离园时多给幼儿鼓励，共同帮助孩子渡过焦虑期。',
    docId: 'T-DOC-3',
    docTitle: '小班入园适应与分离焦虑',
    docType: 'PDF'
  },
  {
    id: 'T-SEC-1-01',
    source: '测试保密库 / obs',
    category: 'observation',
    title: '保密测试词：未通过隐私检查的文档',
    ageGroups: ['3-4'],
    domains: ['emotion'],
    keywords: ['保密测试词', '观察'],
    content:
      '保密测试词：这篇文档在 manifest 里 privacyChecked=false，整篇不得进入生产索引。内容包含观察记录、幼儿行为描述和轶事记录等词。',
    docId: 'T-SEC-1',
    docTitle: '未通过隐私检查的文档',
    docType: 'PDF'
  }
];

export const FIXTURE_MANIFEST = [
  { docId: 'T-OBS-1', title: '幼儿行为观察记录方法', privacyChecked: true },
  { docId: 'T-POL-1', title: '中华人民共和国学前教育法', privacyChecked: true },
  { docId: 'T-POL-2', title: '地方融合教育实施意见', privacyChecked: true },
  { docId: 'T-SENS-1', title: '特殊儿童评估手册', privacyChecked: true },
  { docId: 'T-DUP-A', title: '同伴冲突的解决策略（A）', privacyChecked: true },
  { docId: 'T-DUP-B', title: '同伴冲突的解决策略（B）', privacyChecked: true },
  { docId: 'T-DOC-3', title: '小班入园适应与分离焦虑', privacyChecked: true },
  { docId: 'T-SEC-1', title: '未通过隐私检查的文档', privacyChecked: false }
];

/** 在 dataDir/kb 下写入测试语料，返回 kb 目录路径。 */
export function writeKbFixture(dataDir: string): string {
  const kbDir = path.join(dataDir, 'kb');
  fs.mkdirSync(kbDir, { recursive: true });
  fs.writeFileSync(
    path.join(kbDir, 'knowledge_base.cleaned.json'),
    JSON.stringify({ version: 'kb-fixture', stats: { docs: 8, entries: FIXTURE_ENTRIES.length }, entries: FIXTURE_ENTRIES }, null, 1),
    'utf8'
  );
  fs.writeFileSync(path.join(kbDir, 'kb_manifest.json'), JSON.stringify(FIXTURE_MANIFEST, null, 1), 'utf8');
  fs.writeFileSync(path.join(kbDir, 'custom.json'), JSON.stringify({ entries: [] }, null, 1), 'utf8');
  return kbDir;
}