import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyTeacherClassChoice,
  classContextToAgeGroup,
  createUnknownClassContext,
  sessionNeedsClassAsk,
  taskNeedsClassType,
  withTeacherClassConfirmed
} from '../shared/classContext';
import type { ChatMessage, ChatSession } from '../shared/types';
import { buildPlannerUserPrompt } from '../server/assistant/planner';
import { DEFAULT_SYSTEM_PROMPTS } from '../shared/agent/prompts';
import { NO_API_KEY_MESSAGE } from '../shared/agent/errors';
import { loadDefaultAgeGroup } from '../web/src/lib/storage';

const ROOT = process.cwd();
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function makeSession(id: string, patch: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: `会话 ${id}`,
    updatedAt: 1,
    messages: [],
    ...patch
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('第四批 1：API Key 与系统提示词口径统一', () => {
  it('所有面向用户的密钥缺失提示都写明优先级与 SESSION_SECRET 风险，不出现过时指引', () => {
    const priority = '后台加密密钥 > 服务端环境变量 > 未配置';
    expect(NO_API_KEY_MESSAGE).toContain(priority);
    expect(NO_API_KEY_MESSAGE).not.toContain('右上角设置');

    const promptsRouter = read('server/systemPrompts/router.ts');
    expect(promptsRouter).toContain(priority);
    expect(promptsRouter).toContain('SESSION_SECRET');
    expect(promptsRouter).toContain('开发者后台');
    expect(promptsRouter).not.toContain('去后台填写或配置环境变量');

    const panelRaw = read('web/src/components/admin/ModelConfigPanel.tsx');
    const panel = panelRaw.replace(/&gt;/g, '>');
    // 页面源代码只出现一次优先级整句（JSX 里的 > 以 &gt; 书写，上面已还原）
    expect(panel).toContain(priority);
    expect(panel).toContain('AES-256-GCM');
    expect(panel).toContain('SESSION_SECRET');
    expect(panel).toMatch(/type=["']password["']/);
    // 页面文案不再让老师/开发者误以为要“右上角设置”或“后台/环境变量二选一随便填”
    expect(panel).not.toContain('右上角设置');

    const store = read('server/modelConfig/store.ts');
    expect(store).toContain(priority);
    expect(store).toContain('SESSION_SECRET');
    expect(store).toMatch(/aes-256-gcm/i);

    const client = stripComments(read('web/src/lib/modelConfigClient.ts'));
    expect(client).toContain('/api/admin/model-config');
    // 注释里会写“不写 localStorage”，这里只检查可执行代码不触碰浏览器存储
    expect(client).not.toMatch(/localStorage|sessionStorage/);

    const envExample = read('.env.example');
    expect(envExample).toContain(priority);
    expect(envExample).toContain('SESSION_SECRET');

    const readme = read('README.md');
    expect(readme).toContain(priority);
    expect(readme).toContain('SESSION_SECRET');
    expect(readme).toContain('AES-256-GCM');
  });

  it('产品代码禁止旧“右上角设置填写 API Key”文案，教师端不要求自行填写 API Key', () => {
    const priority = '后台加密密钥 > 服务端环境变量 > 未配置';
    const forbidden = [
      /右上角[^。\n]{0,12}设置/,
      /请到「设置」/,
      /「设置」[^。\n]{0,12}API Key/,
      /右上角[^。\n]{0,12}API Key/,
      /去后台填写或配置环境变量/
    ];
    const hits: Array<{ file: string; pattern: string }> = [];
    const scanFiles = [
      ...walkFiles(path.join(ROOT, 'shared/agent'), ['.ts', '.tsx']),
      ...walkFiles(path.join(ROOT, 'web/src'), ['.ts', '.tsx']),
      ...walkFiles(path.join(ROOT, 'server'), ['.ts', '.tsx']),
      path.join(ROOT, 'README.md')
    ];
    for (const file of scanFiles) {
      const text = fs.readFileSync(file, 'utf8');
      for (const pattern of forbidden) {
        if (pattern.test(text)) hits.push({ file: path.relative(ROOT, file), pattern: String(pattern) });
      }
    }
    expect(hits, `产品代码不应出现旧密钥入口文案：${JSON.stringify(hits)}`).toEqual([]);

    const chatEngine = read('shared/agent/chatEngine.ts');
    expect(chatEngine).toContain('NO_API_KEY_MESSAGE');
    expect(chatEngine).not.toMatch(/右上角|「设置」/);

    const orchestrator = read('shared/agent/orchestrator.ts');
    expect(orchestrator).toContain('开发者后台');
    expect(orchestrator).toContain(priority);
    expect(orchestrator).not.toMatch(/请到「设置」|核对 API Key 后重试/);

    // 教师聊天界面不出现任何 API Key 填写/核对入口或文案
    const teacherWorkspace = read('web/src/components/chat/ChatWorkspace.tsx');
    expect(teacherWorkspace).not.toMatch(/API Key|apiKey|右上角/);

    // 缺失密钥时只给出管理员在开发者后台配置的口径，不包含任何密钥内容特征
    expect(NO_API_KEY_MESSAGE).toContain('管理员');
    expect(NO_API_KEY_MESSAGE).toContain('开发者后台');
    expect(NO_API_KEY_MESSAGE).toContain(priority);
    expect(NO_API_KEY_MESSAGE).not.toMatch(/sk-|Bearer|右上角|请填写/);

    const appServer = read('server/app.ts');
    expect(appServer).toContain(priority);
    expect(appServer).not.toContain('请核对密钥后重试');

    const settings = read('web/src/components/common/SettingsModal.tsx').replace(/&gt;/g, '>');
    expect(settings).toContain(priority);
  });

  it('模型配置存储仅保留密文字段，密钥来自服务端环境变量或后台加密存储', () => {
    const store = stripComments(read('server/modelConfig/store.ts'));
    expect(store).toContain('apiKeyEncrypted');
    expect(store).not.toMatch(/localStorage/);
    expect(store).not.toMatch(/console\.(log|warn|error|info|debug)\([^)]*apiKey/i);
  });
});

describe('第四批 2：消除班型双轨状态，新任务只认当前会话 classContext', () => {
  it('旧 localStorage 有 defaultAgeGroup 时，发送“111”不追问，观察任务仍按当前会话追问', async () => {
    const store = new Map<string, string>([['trzp_default_age_group_v1', '5-6']]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear()
    });

    // 旧键只读兼容（备份/展示迁移），值能读出来，但绝不参与新任务判断
    expect(loadDefaultAgeGroup()).toBe('5-6');
    expect(taskNeedsClassType({ text: '111' })).toBe(false);
    expect(taskNeedsClassType({ text: '你好' })).toBe(false);
    expect(sessionNeedsClassAsk({ classContext: undefined }, { text: '111' })).toBe(false);
    // 旧 localStorage 有 5-6，也不能让没有 classContext 的观察任务跳过追问
    expect(sessionNeedsClassAsk({ classContext: undefined }, { text: '帮我观察记录一下这个孩子今天入园的表现' })).toBe(true);
    expect(sessionNeedsClassAsk({ classContext: createUnknownClassContext() }, { text: '帮我观察记录一下这个孩子今天入园的表现' })).toBe(true);
  });

  it('当前会话没有 classContext 的观察任务会追问；已在当前会话确认后不再追问', () => {
    expect(sessionNeedsClassAsk(undefined, { text: '帮我观察记录一下这个孩子今天入园的表现' })).toBe(true);
    expect(sessionNeedsClassAsk({}, { text: '我班原教案不太好用，帮我调整活动环节' })).toBe(true);
    expect(sessionNeedsClassAsk({}, { text: '给我出一个小班防误吞 3D 玩教具图纸' })).toBe(true);
    expect(sessionNeedsClassAsk({}, { text: '帮我准备跟祖辈家长沟通的话术' })).toBe(true);

    const unknown = makeSession('a');
    const confirmed = applyTeacherClassChoice({ classType: 'middle' });
    const [nextA] = withTeacherClassConfirmed([unknown], 'a', confirmed);
    expect(sessionNeedsClassAsk(nextA, { text: '帮我观察记录一下这个孩子今天入园的表现' })).toBe(false);
    expect(sessionNeedsClassAsk(Object.assign({}, nextA, { classContext: undefined }), { text: '帮我观察记录一下这个孩子今天入园的表现' })).toBe(true);
  });

  it('教师确认后只写入当前会话，不写旧 ageGroup 字段；切换会话不继承上一会话班型', () => {
    const confirmedMiddle = applyTeacherClassChoice({ classType: 'middle' });
    const sessionA = makeSession('a', {
      ageGroup: '5-6', // 旧数据兼容字段，仅保留原值，不得作为运行时输入
      pendingAssistantTurn: { text: '帮我观察这个孩子', intent: 'observation-tracker', createdAt: 1 },
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          content: '请问您带的是哪个班？',
          createdAt: 1,
          classAsk: { askId: 'ask-1', answered: false, paused: false } as ChatMessage['classAsk']
        }
      ]
    });
    const sessionB = makeSession('b');

    const next = withTeacherClassConfirmed([sessionA, sessionB], 'a', confirmedMiddle);
    const a = next.find((s) => s.id === 'a')!;
    const b = next.find((s) => s.id === 'b')!;

    expect(a.classContext?.status).toBe('confirmed');
    expect(a.classContext?.classType).toBe('middle');
    // 不写旧 ageGroup：保留旧值原样，不会同步成 4-5
    expect(a.ageGroup).toBe('5-6');
    expect(a.pendingAssistantTurn).toBeUndefined();
    expect(a.messages[0].classAsk?.answered).toBe(true);
    expect(a.messages[0].classAsk?.answerLabel).toContain('中班');
    // 另一个会话完全不受影响，也没有继承中班
    expect(b.classContext).toBeUndefined();
    expect(b.pendingAssistantTurn).toBeUndefined();
    expect(classContextToAgeGroup(b.classContext)).toBeNull();
    // 切到会话 b 后，观察任务仍然会追问班型
    expect(sessionNeedsClassAsk(b, { text: '帮我观察记录一下这个孩子今天入园的表现' })).toBe(true);
    // 只有当前会话 a 才推导出 4-5
    expect(classContextToAgeGroup(a.classContext)).toBe('4-5');
  });

  it('前端运行时代码不再读写全局 defaultAgeGroup / 旧 session.ageGroup', () => {
    const appRaw = read('web/src/App.tsx');
    const app = stripComments(appRaw);
    expect(app).not.toContain('loadDefaultAgeGroup');
    expect(app).not.toContain('defaultAgeGroup');
    expect(app).not.toContain('workspaceAgeGroup');
    expect(app).not.toContain('FALLBACK_AGE_GROUP');
    expect(app).not.toContain('taskNeedsClassType');
    expect(app).not.toMatch(/\.ageGroup\s*=(?!=)/);
    expect(app).toContain('sessionNeedsClassAsk');
    expect(app).toContain('withTeacherClassConfirmed');
    expect(app).toContain('classContextToAgeGroup');

    const workspace = stripComments(read('web/src/components/chat/ChatWorkspace.tsx'));
    expect(workspace).not.toContain('defaultAgeGroup');
    expect(workspace).toContain('classChoice');

    const artifactCanvas = stripComments(read('web/src/components/canvas/ArtifactCanvas.tsx'));
    expect(artifactCanvas).not.toContain('defaultAgeGroup');
    expect(artifactCanvas).not.toContain('AgeGroup');

    const toyCanvas = stripComments(read('web/src/components/canvas/Toy3DCanvas.tsx'));
    expect(toyCanvas).not.toContain('defaultAgeGroup');
    expect(toyCanvas).not.toContain('AgeGroup');
    expect(toyCanvas).not.toContain("?? '4-5'");

    const wizard = stripComments(read('web/src/components/chat/AssessmentWizard.tsx'));
    expect(wizard).not.toContain("initialAgeGroup = '4-5'");
    expect(wizard).toContain('if (!ageGroup)');

    const composer = stripComments(read('web/src/components/chat/ChatComposer.tsx'));
    expect(composer).not.toContain('defaultAgeGroup');
    expect(composer).not.toContain('ageGroup');
  });

  it('服务端规划器：有当前会话 classContext 时忽略冲突的 ageGroupHint；无 classContext 时才兼容旧提示', () => {
    const withConfirmed = buildPlannerUserPrompt({
      message: '帮我观察这个孩子',
      ageGroupHint: '5-6',
      classContext: applyTeacherClassChoice({ classType: 'middle' })
    });
    expect(withConfirmed).toContain('已确认班型：中班（对应年龄段 4-5）');
    expect(withConfirmed).not.toContain('班型提示：5-6');
    expect(withConfirmed).not.toContain('年龄段 5-6');

    const legacy = buildPlannerUserPrompt({ message: '帮我观察这个孩子', ageGroupHint: '5-6' });
    expect(legacy).toContain('班型提示：5-6');
  });
});

describe('第四批 3：产品文案与知识库原始来源分离', () => {
  it('默认系统提示词不含“海南”“椰壳”地域限定', () => {
    for (const [key, text] of Object.entries(DEFAULT_SYSTEM_PROMPTS)) {
      expect(text, `系统提示词 ${key} 不应含海南`).not.toContain('海南');
      expect(text, `系统提示词 ${key} 不应含椰壳`).not.toContain('椰壳');
    }
    expect(DEFAULT_SYSTEM_PROMPTS['lesson-optimizer']).toContain('乡村普惠幼儿园');
    expect(DEFAULT_SYSTEM_PROMPTS['observation-tracker']).toContain('绝非临床医学诊断');
  });

  it('产品界面与提示词代码不含“海南”“椰壳”地域限定', () => {
    const scanRoots = ['shared/agent', 'web/src', 'server/systemPrompts'];
    const hits: Array<{ file: string; token: string }> = [];
    for (const rel of scanRoots) {
      const abs = path.join(ROOT, rel);
      for (const file of walkFiles(abs, ['.ts', '.tsx', '.js', '.jsx', '.css', '.html'])) {
        const text = fs.readFileSync(file, 'utf8');
        // 允许“校验规则”本身包含禁用词（例如拒绝保存时匹配 /海南/），只检查文案/提示词是否含地域限定
        const productText = text
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .split(/\r?\n/)
          .filter((line) => !/^\s*\/\//.test(line) && !/\.test\(trimmed\)/.test(line))
          .join('\n');
        for (const token of ['海南', '椰壳']) {
          if (productText.includes(token)) hits.push({ file: path.relative(ROOT, file), token });
        }
      }
    }
    expect(hits, `产品代码不应出现地域限定：${JSON.stringify(hits)}`).toEqual([]);

    const readme = read('README.md');
    expect(readme).not.toContain('海南');
    expect(readme).not.toContain('椰壳');
  });

  it('测试数据中的地域词仅作为显式标注的 fixture，不混入产品文案', () => {
    const batch3Source = read('tests/batch3.test.ts');
    expect(batch3Source).toContain('海南');
    expect(batch3Source).toContain('测试数据：验证含地域限定的提示词会被 400 拒绝');
    expect(batch3Source).toContain('测试数据：故意注入地域限定词，只用于验证提示词校验');
    const ragSource = read('tests/rag.test.ts');
    expect(ragSource).toContain('测试数据（fixture）');
    // 产品扫描范围不包含 tests/ 夹具目录
    expect(['shared/agent', 'web/src', 'server/systemPrompts'].includes('tests')).toBe(false);
  });

  it('知识库原始来源数据保留真实标题，未被批量改写；来源标题只展示不改写', () => {
    const framework = read('shared/data/assessment_framework.json');
    expect(framework).toContain('海南乡村普惠园一日生活');
    expect(framework).toContain('椰壳');

    const checklist = read('knowledge-base/抽查清单-50条.json');
    expect(checklist).toContain('海南');

    const planCard = read('web/src/components/chat/PlanCard.tsx');
    expect(planCard).toContain('来源标题保留知识库原始资料名称');
    expect(planCard).toContain('不代表本产品限定地域');
    expect(planCard).not.toMatch(/title\s*\.replace\([^)]*(海南|椰壳)/);

    const lessonCanvas = read('web/src/components/canvas/LessonCanvas.tsx');
    expect(lessonCanvas).toContain('来源标题保留知识库原始资料名称');
    expect(lessonCanvas).toContain('不代表本产品限定地域');
    expect(lessonCanvas).not.toMatch(/title\s*\.replace\([^)]*(海南|椰壳)/);
  });
});