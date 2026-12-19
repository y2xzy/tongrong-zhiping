import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  addMemory,
  buildMemoryContext,
  captureMemoryFromMessage,
  classifyMemorySensitivity,
  clearMemories,
  clearMemoriesByChild,
  clearMemoriesByClass,
  confirmMemory,
  deleteMemory,
  listMemories,
  listPendingConflicts,
  rememberSessionContext,
  resolveMemoryConflict,
  saysDoNotRemember,
  updateMemory,
  type MemoryRecord
} from '../server/memory/store';
import { upsertRecord } from '../server/workspace/store';
import type { ClassContext } from '../shared/classContext';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

function classCtx(classType: 'small' | 'middle' | 'large'): ClassContext {
  return {
    classType,
    className: null,
    classCount: null,
    source: 'teacher',
    confidence: 1,
    status: 'confirmed',
    evidence: null,
    waitingSince: null
  };
}

const ALLOWED_STATUSES = ['active', 'pending_confirmation', 'disputed', 'superseded', 'rejected'];
const SCOPES = ['teacher', 'class', 'child', 'session'];

describe('P1-4 分层记忆纯逻辑（归属隔离、来源时间、敏感等级、冲突确认、删除保护、长会话上限）', () => {
  let savedDir: string | undefined;
  let tempDir = '';

  beforeAll(() => {
    savedDir = process.env.TRZP_DATA_DIR;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-p14-pure-'));
    process.env.TRZP_DATA_DIR = tempDir;
  });

  afterAll(() => {
    if (savedDir === undefined) delete process.env.TRZP_DATA_DIR;
    else process.env.TRZP_DATA_DIR = savedDir;
    removeDirSafely(tempDir);
  });

  it('每条记忆都保存完整字段：memoryId/accountId/classId/childAlias/sourceMessageId/sourceSessionId/createdAt/confidence/status/sensitivity', () => {
    const u = 'u-p14-fields';
    const classRec = captureMemoryFromMessage(u, '记住：我们班午睡后先做安静游戏', {
      sessionId: 's-p14-fields-1',
      classContext: classCtx('middle')
    });
    expect(classRec).not.toBeNull();
    for (const key of [
      'memoryId',
      'accountId',
      'classId',
      'childAlias',
      'sourceMessageId',
      'sourceSessionId',
      'createdAt',
      'confidence',
      'status',
      'sensitivity'
    ]) {
      expect(Object.prototype.hasOwnProperty.call(classRec, key)).toBe(true);
    }
    expect(classRec!.memoryId).toBe(classRec!.id);
    expect(classRec!.accountId).toBe(u);
    expect(classRec!.scope).toBe('class');
    expect(classRec!.classId).toBe('middle');
    expect(classRec!.classType).toBe('middle');
    expect(classRec!.childAlias).toBeNull();
    expect(classRec!.sourceSessionId).toBe('s-p14-fields-1');
    expect(classRec!.sourceMessageId).toMatch(/^msg_[0-9a-f]{12}$/);
    expect(classRec!.createdAt).toBeTruthy();
    expect(classRec!.updatedAt).toBe(classRec!.createdAt);
    expect(classRec!.confidence).toBe(0.85);
    expect(classRec!.status).toBe('active');
    expect(classRec!.sensitivity).toBe('sensitive');
    expect(ALLOWED_STATUSES).toContain(classRec!.status);
    expect(SCOPES).toContain(classRec!.scope);
    expect(classRec!.timeRange?.from).toBe(classRec!.createdAt);
    expect(classRec!.timeRange?.to).toBe(classRec!.createdAt);

    const childRec = captureMemoryFromMessage(u, '记住：林林对搭建很感兴趣', {
      sessionId: 's-p14-fields-1',
      classContext: classCtx('middle'),
      childAlias: '林林'
    });
    expect(childRec).not.toBeNull();
    expect(childRec!.scope).toBe('child');
    expect(childRec!.classId).toBe('middle');
    expect(childRec!.childAlias).toBe('林林');
    expect(childRec!.sensitivity).toBe('sensitive');

    const manual = addMemory(u, { scope: 'teacher', content: '回答时先说结论，再给两步做法' });
    expect(manual.accountId).toBe(u);
    expect(manual.confidence).toBe(1);
    expect(manual.sourceType).toBe('manual');
    expect(manual.sensitivity).toBe('normal');
    expect(manual.classId).toBeNull();
    expect(manual.childAlias).toBeNull();
    expect(manual.sourceSessionId).toBeNull();
    expect(manual.sourceMessageId).toBeNull();
    expect(manual.memoryId).toBe(manual.id);
  });

  it('旧格式记忆（没有新字段）读取时自动补齐字段，且不改变原文件内容', () => {
    const u = 'u-p14-legacy';
    const now = '2026-10-01T02:00:00.000Z';
    upsertRecord(
      u,
      'memories',
      {
        id: 'mem_legacy_1',
        scope: 'class',
        content: '中班午睡后先做安静游戏',
        classType: 'middle',
        classLabel: '中班',
        createdAt: now,
        updatedAt: now
      } as unknown as { id: string },
      { bumpVersion: false }
    );
    const list = listMemories(u);
    expect(list).toHaveLength(1);
    const rec = list[0];
    expect(rec.memoryId).toBe('mem_legacy_1');
    expect(rec.accountId).toBe(u);
    expect(rec.classId).toBe('middle');
    expect(rec.status).toBe('active');
    expect(rec.confidence).toBeGreaterThan(0);
    expect(rec.sensitivity).toBe('sensitive');
    expect(rec.timeRange?.from).toBe(now);
    expect(buildMemoryContext(u, { classContext: classCtx('middle') })).toContain('中班午睡后先做安静游戏');
  });

  it('跨账号不召回：A 的教师/班级/孩子/会话记忆都不会出现在 B 的列表和注入里；磁盘里标注了别的 accountId 的记录也会被丢弃', () => {
    const a = 'u-p14-acct-a';
    const b = 'u-p14-acct-b';
    addMemory(a, { scope: 'teacher', content: '请用更短的白话句子回答' });
    captureMemoryFromMessage(a, '记住：我们班午睡后先做安静游戏', {
      sessionId: 's-acct',
      classContext: classCtx('middle')
    });
    captureMemoryFromMessage(a, '记住：林林对搭建很感兴趣', {
      sessionId: 's-acct',
      classContext: classCtx('middle'),
      childAlias: '林林'
    });
    rememberSessionContext(a, { sessionId: 's-acct', history: [], message: '帮我看看林林今天的活动' });

    expect(listMemories(a).length).toBeGreaterThanOrEqual(3);
    expect(listMemories(b)).toHaveLength(0);
    const opts = { sessionId: 's-acct', classContext: classCtx('middle'), childAlias: '林林' };
    expect(buildMemoryContext(b, opts)).toBe('');
    const ctxA = buildMemoryContext(a, opts);
    expect(ctxA).toContain('请用更短的白话句子回答');
    expect(ctxA).toContain('午睡后先做安静游戏');
    expect(ctxA).toContain('林林对搭建很感兴趣');

    // 防御：即使 A 的工作区文件里混入了一条 accountId 指向 B 的记录，B 也读不到、A 也不召回
    upsertRecord(
      a,
      'memories',
      {
        id: 'mem_forged_owner',
        scope: 'teacher',
        content: '伪造的跨账号记忆',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        accountId: b
      } as unknown as { id: string },
      { bumpVersion: false }
    );
    expect(listMemories(b).some((m) => m.id === 'mem_forged_owner')).toBe(false);
    expect(listMemories(a).some((m) => m.id === 'mem_forged_owner')).toBe(false);
    expect(buildMemoryContext(b, {})).not.toContain('伪造的跨账号记忆');
    expect(buildMemoryContext(a, {})).not.toContain('伪造的跨账号记忆');
  });

  it('跨班级不召回：中班/小班班级记忆互不注入；同化名孩子在不同班级也互不串；班级不明时不召回绑定班级的孩子记忆', () => {
    const u = 'u-p14-class';
    addMemory(u, { scope: 'class', content: '中班午睡后先做安静游戏', classType: 'middle' });
    addMemory(u, { scope: 'class', content: '小班入园先认杯子', classType: 'small' });
    const midChild = captureMemoryFromMessage(u, '记住：林林对搭建很感兴趣', {
      sessionId: 's-class-1',
      classContext: classCtx('middle'),
      childAlias: '林林'
    });
    const smallChild = captureMemoryFromMessage(u, '记住：林林入园时容易哭', {
      sessionId: 's-class-2',
      classContext: classCtx('small'),
      childAlias: '林林'
    });
    expect(midChild?.classId).toBe('middle');
    expect(smallChild?.classId).toBe('small');
    expect(midChild?.status).toBe('active');
    expect(smallChild?.status).toBe('active');

    const mid = buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' });
    expect(mid).toContain('中班午睡后先做安静游戏');
    expect(mid).not.toContain('小班入园先认杯子');
    expect(mid).toContain('林林对搭建很感兴趣');
    expect(mid).not.toContain('林林入园时容易哭');

    const small = buildMemoryContext(u, { classContext: classCtx('small'), childAlias: '林林' });
    expect(small).toContain('小班入园先认杯子');
    expect(small).not.toContain('中班午睡后先做安静游戏');
    expect(small).toContain('林林入园时容易哭');
    expect(small).not.toContain('林林对搭建很感兴趣');

    // 当前班级未知/未确认：不召回任何班级记忆，也不召回绑定了班级的孩子记忆（防止同化名串班）
    const unknown = buildMemoryContext(u, { childAlias: '林林' });
    expect(unknown).not.toContain('中班午睡后先做安静游戏');
    expect(unknown).not.toContain('小班入园先认杯子');
    expect(unknown).not.toContain('林林对搭建很感兴趣');
    expect(unknown).not.toContain('林林入园时容易哭');
    const pendingCtx = buildMemoryContext(u, {
      classContext: { ...classCtx('middle'), status: 'suggested' },
      childAlias: '林林'
    });
    expect(pendingCtx).not.toContain('午睡后先做安静游戏');
    expect(pendingCtx).not.toContain('林林对搭建很感兴趣');
  });

  it('跨孩子不召回：同班不同孩子的同学记忆互不注入，化名前后的空白不影响归属', () => {
    const u = 'u-p14-child';
    addMemory(u, { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林', classType: 'middle' });
    addMemory(u, { scope: 'child', content: '乐乐吃饭比较慢', childAlias: '乐乐', classType: 'middle' });

    const lin = buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' });
    expect(lin).toContain('林林对搭建很感兴趣');
    expect(lin).not.toContain('乐乐吃饭比较慢');

    const le = buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '  乐乐 ' });
    expect(le).toContain('乐乐吃饭比较慢');
    expect(le).not.toContain('林林对搭建很感兴趣');

    const noChild = buildMemoryContext(u, { classContext: classCtx('middle') });
    expect(noChild).not.toContain('林林');
    expect(noChild).not.toContain('乐乐');
  });

  it('删除后不召回：单条删除、会话摘要删除后不复活、孩子清空、班级清空全部阻断后续召回与旧缓存写回', () => {
    const u = 'u-p14-del';
    const m1 = addMemory(u, { scope: 'class', content: '中班午睡后先做安静游戏', classType: 'middle' });
    const m2 = addMemory(u, { scope: 'class', content: '中班点心后先洗手', classType: 'middle' });
    const c1 = addMemory(u, { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林', classType: 'middle' });
    const c2 = addMemory(u, { scope: 'child', content: '乐乐吃饭比较慢', childAlias: '乐乐', classType: 'middle' });
    const sessionRec = rememberSessionContext(u, { sessionId: 'conv-del-1', history: [], message: '帮我看看林林今天的活动' });
    expect(sessionRec).not.toBeNull();

    let ctx = buildMemoryContext(u, { sessionId: 'conv-del-1', classContext: classCtx('middle'), childAlias: '林林' });
    expect(ctx).toContain('中班午睡后先做安静游戏');
    expect(ctx).toContain('林林对搭建很感兴趣');
    expect(ctx).toContain('帮我看看林林今天的活动');

    // 单条删除
    expect(deleteMemory(u, m1.id)).toBe(true);
    expect(deleteMemory(u, m1.id)).toBe(false);
    ctx = buildMemoryContext(u, { sessionId: 'conv-del-1', classContext: classCtx('middle'), childAlias: '林林' });
    expect(ctx).not.toContain('中班午睡后先做安静游戏');
    expect(ctx).toContain('中班点心后先洗手');
    expect(listMemories(u).some((m) => m.id === m1.id)).toBe(false);

    // 旧缓存/旧导入想写回已删除的同一条记录：被墓碑拦截
    expect(() =>
      upsertRecord(
        u,
        'memories',
        {
          id: m1.id,
          scope: 'class',
          content: '中班午睡后先做安静游戏',
          classType: 'middle',
          createdAt: m1.createdAt,
          updatedAt: m1.updatedAt
        } as unknown as { id: string },
        { bumpVersion: false }
      )
    ).toThrow(/RECORD_TOMBSTONED/);

    // 会话记忆删除后，同一会话再规划也不会重新生成摘要
    expect(deleteMemory(u, sessionRec!.id)).toBe(true);
    expect(rememberSessionContext(u, { sessionId: 'conv-del-1', history: [], message: '帮我看看林林今天的活动' })).toBeNull();
    ctx = buildMemoryContext(u, { sessionId: 'conv-del-1', classContext: classCtx('middle'), childAlias: '林林' });
    expect(ctx).not.toContain('帮我看看林林今天的活动');

    // 孩子清空：只清林林的记忆
    expect(clearMemoriesByChild(u, '林林')).toBe(1);
    ctx = buildMemoryContext(u, { sessionId: 'conv-del-1', classContext: classCtx('middle'), childAlias: '林林' });
    expect(ctx).not.toContain('林林对搭建很感兴趣');
    expect(ctx).toContain('中班点心后先洗手');
    expect(listMemories(u).some((m) => m.id === c1.id)).toBe(false);
    expect(listMemories(u).some((m) => m.id === c2.id)).toBe(true);

    // 班级清空：清掉该班班级记忆和绑定该班的孩子记忆
    expect(clearMemoriesByClass(u, 'middle')).toBe(2);
    ctx = buildMemoryContext(u, { sessionId: 'conv-del-1', classContext: classCtx('middle'), childAlias: '乐乐' });
    expect(ctx).not.toContain('中班点心后先洗手');
    expect(ctx).not.toContain('乐乐吃饭比较慢');
    expect(listMemories(u)).toHaveLength(0);
    expect(clearMemories(u)).toBe(0);
  });

  it('修改后使用新事实：旧内容不再召回，同一条记录被更新而不是新增', () => {
    const u = 'u-p14-edit';
    const rec = addMemory(u, { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林', classType: 'middle' });
    expect(buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' })).toContain(
      '林林对搭建很感兴趣'
    );
    const updated = updateMemory(u, rec.id, { content: '林林最近喜欢画画' });
    expect(updated.id).toBe(rec.id);
    expect(updated.memoryId).toBe(rec.id);
    expect(updated.content).toBe('林林最近喜欢画画');
    expect(updated.editedByTeacher).toBe(true);
    expect(updated.confidence).toBe(1);
    expect(updated.status).toBe('active');
    expect(updated.createdAt).toBe(rec.createdAt);
    expect(updated.timeRange?.from).toBe(rec.timeRange?.from);
    expect(listMemories(u)).toHaveLength(1);
    const ctx = buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' });
    expect(ctx).toContain('林林最近喜欢画画');
    expect(ctx).not.toContain('林林对搭建很感兴趣');
  });

  it('冲突事实需要确认：不静默覆盖；确认前新旧都不召回；用新的 / 保留旧的 / 两条都留分别生效', () => {
    const u = 'u-p14-conflict';
    const oldRec = addMemory(u, { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林', classType: 'middle' });
    expect(oldRec.status).toBe('active');
    const newRec = addMemory(u, { scope: 'child', content: '林林现在对搭建不感兴趣了', childAlias: '林林', classType: 'middle' });
    expect(newRec.id).not.toBe(oldRec.id);
    expect(newRec.status).toBe('pending_confirmation');
    expect(newRec.conflict?.status).toBe('pending');
    expect(['negation_flip', 'similar_content']).toContain(newRec.conflict?.reason);

    const list = listMemories(u);
    expect(list.find((m) => m.id === oldRec.id)?.status).toBe('disputed');
    expect(list.find((m) => m.id === newRec.id)?.status).toBe('pending_confirmation');
    // 不静默覆盖：两条内容都保留
    expect(list.find((m) => m.id === oldRec.id)?.content).toBe('林林对搭建很感兴趣');
    expect(list.find((m) => m.id === newRec.id)?.content).toBe('林林现在对搭建不感兴趣了');
    const conflicts = listPendingConflicts(u);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].oldMemory?.id).toBe(oldRec.id);
    expect(conflicts[0].newMemories.map((m) => m.id)).toContain(newRec.id);

    // 确认前：两条都不注入，避免未核实信息影响规划
    let ctx = buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' });
    expect(ctx).not.toContain('林林对搭建很感兴趣');
    expect(ctx).not.toContain('林林现在对搭建不感兴趣了');
    // 冲突中的记录不能绕过确认直接改
    expect(() => updateMemory(u, oldRec.id, { content: '绕过确认' })).toThrow(/等待冲突确认/);
    expect(() => confirmMemory(u, newRec.id)).toThrow(/等待冲突确认/);

    // 教师选择“用新的”
    resolveMemoryConflict(u, conflicts[0].conflictId, 'adopt_new');
    ctx = buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' });
    expect(ctx).toContain('林林现在对搭建不感兴趣了');
    expect(ctx).not.toContain('林林对搭建很感兴趣');
    expect(listPendingConflicts(u)).toHaveLength(0);
    expect(listMemories(u).some((m) => m.id === oldRec.id)).toBe(false);
    const all = listMemories(u, { includeInactive: true });
    expect(all.find((m) => m.id === oldRec.id)?.status).toBe('superseded');
    expect(all.find((m) => m.id === oldRec.id)?.supersededBy).toBe(newRec.id);

    // “保留旧的”
    const uKeepOld = 'u-p14-conflict-old';
    const a = addMemory(uKeepOld, { scope: 'teacher', content: '回答时要简短一些', factKey: '回答长度' });
    const b = addMemory(uKeepOld, { scope: 'teacher', content: '回答时要详细一些', factKey: '回答长度' });
    expect(a.status).toBe('active');
    expect(b.status).toBe('pending_confirmation');
    expect(b.conflict?.reason).toBe('same_fact_key');
    resolveMemoryConflict(uKeepOld, b.conflict!.id, 'keep_old');
    expect(buildMemoryContext(uKeepOld, {})).toContain('回答时要简短一些');
    expect(buildMemoryContext(uKeepOld, {})).not.toContain('回答时要详细一些');
    expect(listMemories(uKeepOld, { includeInactive: true }).find((m) => m.id === b.id)?.status).toBe('rejected');

    // “两条都留着”
    const uBoth = 'u-p14-conflict-both';
    const x = addMemory(uBoth, { scope: 'teacher', content: '回答先给结论', factKey: '回答结构' });
    const y = addMemory(uBoth, { scope: 'teacher', content: '回答先给例子', factKey: '回答结构' });
    expect(y.status).toBe('pending_confirmation');
    resolveMemoryConflict(uBoth, y.conflict!.id, 'keep_both');
    const ctxBoth = buildMemoryContext(uBoth, {});
    expect(ctxBoth).toContain('回答先给结论');
    expect(ctxBoth).toContain('回答先给例子');
    expect(x.status).toBe('active');
    expect(listPendingConflicts(uBoth)).toHaveLength(0);

    // 同一句事实重复“记住”只去重，不当成冲突
    const uDup = 'u-p14-dup';
    const d1 = addMemory(uDup, { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林', classType: 'middle' });
    const d2 = addMemory(uDup, { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林', classType: 'middle' });
    expect(d2.id).toBe(d1.id);
    expect(listMemories(uDup)).toHaveLength(1);
    expect(listPendingConflicts(uDup)).toHaveLength(0);
  });

  it('“不要记住”不写入：不产生长期记忆、不进入当前会话摘要，历史里说过的也不进摘要', () => {
    const u = 'u-p14-dnr';
    for (const phrase of [
      '不要记住：林林对花生过敏',
      '别记下来：林林今天推了人',
      '不用记：乐乐吃饭慢',
      '忘掉这件事：小班孩子爱哭'
    ]) {
      expect(saysDoNotRemember(phrase)).toBe(true);
      expect(
        captureMemoryFromMessage(u, phrase, {
          sessionId: 'conv-dnr',
          classContext: classCtx('middle'),
          childAlias: '林林'
        })
      ).toBeNull();
    }
    // 不是否定表达的“记住”不受影响
    expect(saysDoNotRemember('记住：乐乐吃饭比较慢')).toBe(false);
    expect(saysDoNotRemember('特别记住要提前十分钟准备')).toBe(false);

    expect(
      rememberSessionContext(u, { sessionId: 'conv-dnr', history: [], message: '不要记住：林林对花生过敏' })
    ).toBeNull();
    expect(listMemories(u)).toHaveLength(0);

    // 历史轮次里说过的“不要记住”也不进入摘要（连同紧随其后的助手回复一起跳过）
    const rec = rememberSessionContext(u, {
      sessionId: 'conv-dnr-2',
      history: [
        { role: 'user', content: '不要记住：林林对花生过敏' },
        { role: 'assistant', content: '好的，我不会记住林林对花生过敏' },
        { role: 'user', content: '我们班今天做了什么活动' }
      ],
      message: '帮我看看午睡安排'
    });
    expect(rec).not.toBeNull();
    const saved = listMemories(u);
    expect(saved).toHaveLength(1);
    expect(saved[0].scope).toBe('session');
    expect(saved[0].content).not.toContain('花生');
    expect(saved[0].content).not.toContain('过敏');
    expect(saved[0].content).toContain('午睡安排');
  });

  it('长会话摘要不无限增长：单会话只保留一条，长度≤400，时间范围保留起点，注入总长≤600', () => {
    const u = 'u-p14-long';
    const started = Date.parse('2026-11-01T08:00:00.000Z');
    let last: MemoryRecord | null = null;
    for (const n of [10, 13, 40, 120, 400]) {
      const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      for (let i = 0; i < n; i += 1) {
        history.push({
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `第 ${i + 1} 轮：讨论${'很长的活动安排'.repeat(12)}`
        });
      }
      last = rememberSessionContext(u, {
        sessionId: 'conv-long',
        sessionTitle: '长会话',
        sessionUpdatedAt: started,
        history
      });
      expect(last).not.toBeNull();
      expect(last!.content.length).toBeLessThanOrEqual(400);
      expect(last!.sourceSessionId).toBe('conv-long');
      expect(last!.sourceMessageId).toMatch(/^msg_[0-9a-f]{12}$/);
      expect(last!.timeRange?.from).toBe(new Date(started).toISOString());
      expect(last!.confidence).toBe(0.6);
      expect(last!.status).toBe('active');
      expect(last!.sensitivity).toBe('sensitive');
      const sessions = listMemories(u).filter((m) => m.scope === 'session');
      expect(sessions).toHaveLength(1);
      expect(sessions[0].id).toBe(last!.id);
    }
    expect(last!.content).toContain('历史会话摘要（共 400 条');
    expect(last!.content).toContain('2026-11-01 至');
    expect(last!.content).toContain('开头');
    const ctx = buildMemoryContext(u, { sessionId: 'conv-long' });
    expect(ctx.length).toBeLessThanOrEqual(600);
    expect(ctx).toContain('历史会话摘要（共 400 条');
  });

  it('敏感等级：儿童健康/家庭/高风险行为为高敏感，自动提取需教师确认后才召回；一般孩子信息为敏感；教师偏好为普通', () => {
    const u = 'u-p14-sens';
    expect(classifyMemorySensitivity('child', '林林对花生过敏')).toBe('highly_sensitive');
    expect(classifyMemorySensitivity('child', '林林爸妈离婚了，现在是单亲家庭')).toBe('highly_sensitive');
    expect(classifyMemorySensitivity('child', '林林今天推了小朋友')).toBe('highly_sensitive');
    expect(classifyMemorySensitivity('child', '林林对搭建很感兴趣')).toBe('sensitive');
    expect(classifyMemorySensitivity('teacher', '回答时先说结论再给步骤')).toBe('normal');

    // “我们班林林对花生过敏”：虽然带班级词，但指向具体孩子 → 归入同学记忆并绑定班级
    const health = captureMemoryFromMessage(u, '记住：我们班林林对花生过敏', {
      sessionId: 's-sens',
      classContext: classCtx('middle'),
      childAlias: '林林'
    });
    expect(health).not.toBeNull();
    expect(health!.scope).toBe('child');
    expect(health!.classId).toBe('middle');
    expect(health!.sensitivity).toBe('highly_sensitive');
    expect(health!.status).toBe('pending_confirmation');
    expect(buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' })).not.toContain('花生过敏');

    const confirmed = confirmMemory(u, health!.id);
    expect(confirmed.status).toBe('active');
    expect(buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' })).toContain('花生过敏');
    // 其他孩子不会召回
    expect(buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '乐乐' })).not.toContain('花生过敏');
    // 其他班级也不会召回
    expect(buildMemoryContext(u, { classContext: classCtx('small'), childAlias: '林林' })).not.toContain('花生过敏');

    // 教师手动添加并明确确认的高敏感记忆直接生效
    const manual = addMemory(u, {
      scope: 'child',
      content: '乐乐对牛奶过敏',
      childAlias: '乐乐',
      classType: 'middle',
      confirm: true
    });
    expect(manual.status).toBe('active');
    expect(manual.sensitivity).toBe('highly_sensitive');
    // 客户端不能把高敏感内容降级
    const downgraded = addMemory(u, {
      scope: 'child',
      content: '乐乐有哮喘',
      childAlias: '乐乐',
      classType: 'middle',
      sensitivity: 'normal',
      confirm: true
    });
    expect(downgraded.sensitivity).toBe('highly_sensitive');
  });
});

describe('P1-4 记忆接口（/api/memory 冲突确认、高敏感确认、班级/孩子清空、归属与审计脱敏）', () => {
  let server: Server;
  let baseUrl = '';
  let dataDir = '';
  let adminCookie = '';
  let teacherA: { id: string; cookie: string; username: string };
  let teacherB: { id: string; cookie: string; username: string };

  interface ApiResult {
    status: number;
    json: any;
    text: string;
    cookie: string;
  }

  async function api(route: string, opts: { method?: string; body?: unknown; cookie?: string } = {}): Promise<ApiResult> {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    const res = await realFetch(`${baseUrl}${route}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // 非 JSON
    }
    const setCookies = res.headers.getSetCookie();
    return { status: res.status, json, text, cookie: (setCookies[0] ?? '').split(';')[0] };
  }

  async function createTeacher(
    username: string,
    displayName: string
  ): Promise<{ id: string; cookie: string; username: string }> {
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username, displayName, role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const logged = await api('/api/auth/login', { method: 'POST', body: { username, password: '123456' } });
    expect(logged.status).toBe(200);
    return { id: created.json.user.id, cookie: logged.cookie, username };
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-p14-http-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'p'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'env-p14-key-0001';
    process.env.LLM_BASE_URL = 'https://p14.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;

    vi.resetModules();
    const { createApp } = await import('../server/app');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const admin = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123456' } });
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;
    teacherA = await createTeacher('p14-teacher-a', '记忆老师A');
    teacherB = await createTeacher('p14-teacher-b', '记忆老师B');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('冲突需教师确认：新事实挂起、旧事实不覆盖、确认前不生效；其他账号不能确认', async () => {
    const oldAdd = await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林', classType: 'middle' }
    });
    expect(oldAdd.status).toBe(200);
    expect(oldAdd.json.memory.memoryId).toBe(oldAdd.json.memory.id);
    expect(oldAdd.json.memory.accountId).toBe(teacherA.id);
    expect(oldAdd.json.memory.classId).toBe('middle');
    expect(oldAdd.json.memory.status).toBe('active');
    expect(oldAdd.json.conflicts).toEqual([]);

    const newAdd = await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'child', content: '林林现在对搭建不感兴趣了', childAlias: '林林', classType: 'middle' }
    });
    expect(newAdd.status).toBe(200);
    expect(newAdd.json.memory.status).toBe('pending_confirmation');
    expect(newAdd.json.conflicts).toHaveLength(1);
    expect(newAdd.json.conflicts[0].oldMemory.content).toBe('林林对搭建很感兴趣');
    const conflictId = newAdd.json.conflicts[0].conflictId as string;

    const resolveB = await api(`/api/memory/conflicts/${conflictId}/resolve`, {
      method: 'POST',
      cookie: teacherB.cookie,
      body: { resolution: 'adopt_new' }
    });
    expect(resolveB.status).toBe(404);

    const resolved = await api(`/api/memory/conflicts/${conflictId}/resolve`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { resolution: 'adopt_new' }
    });
    expect(resolved.status).toBe(200);
    expect(resolved.json.conflicts).toHaveLength(0);
    const active = resolved.json.memories.filter((m: any) => m.status === 'active');
    expect(active.some((m: any) => m.content === '林林现在对搭建不感兴趣了')).toBe(true);
    expect(active.some((m: any) => m.content === '林林对搭建很感兴趣')).toBe(false);
  });

  it('高敏感需确认；班级清空、孩子清空只清对应范围；越权账号声索 403；审计不写儿童原文和化名', async () => {
    const health = await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'child', content: '林林对花生过敏', childAlias: '林林', classType: 'middle' }
    });
    expect(health.status).toBe(200);
    expect(health.json.memory.sensitivity).toBe('highly_sensitive');
    expect(health.json.memory.status).toBe('pending_confirmation');
    const healthId = health.json.memory.id as string;

    const confirmB = await api(`/api/memory/${healthId}/confirm`, { method: 'POST', cookie: teacherB.cookie });
    expect(confirmB.status).toBe(404);
    const confirmed = await api(`/api/memory/${healthId}/confirm`, { method: 'POST', cookie: teacherA.cookie });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.memory.status).toBe('active');

    await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'class', content: '中班午睡后先做安静游戏', classType: 'middle' }
    });
    await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'class', content: '小班入园先认杯子', classType: 'small' }
    });

    // B 清不动 A 的班级记忆
    const clearClassB = await api('/api/memory/class/middle', { method: 'DELETE', cookie: teacherB.cookie });
    expect(clearClassB.status).toBe(200);
    expect(clearClassB.json.removed).toBe(0);

    // A 清空中班：中班班级记忆 + 绑定中班的同学记忆（含已确认的花生过敏、冲突解决后的林林记忆）
    const clearClass = await api('/api/memory/class/middle', { method: 'DELETE', cookie: teacherA.cookie });
    expect(clearClass.status).toBe(200);
    expect(clearClass.json.removed).toBeGreaterThanOrEqual(3);
    expect(clearClass.json.memories.some((m: any) => m.scope === 'class' && m.classId === 'middle')).toBe(false);
    expect(clearClass.json.memories.some((m: any) => String(m.content).includes('午睡后先做安静游戏'))).toBe(false);
    expect(clearClass.json.memories.some((m: any) => String(m.content).includes('小班入园先认杯子'))).toBe(true);
    expect(clearClass.json.memories.some((m: any) => m.childAlias === '林林')).toBe(false);

    // 孩子清空：只清乐乐
    await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'child', content: '乐乐吃饭比较慢', childAlias: '乐乐', classType: 'small' }
    });
    const clearChild = await api(`/api/memory/child/${encodeURIComponent('乐乐')}`, {
      method: 'DELETE',
      cookie: teacherA.cookie
    });
    expect(clearChild.status).toBe(200);
    expect(clearChild.json.removed).toBe(1);
    expect(clearChild.json.memories.some((m: any) => m.childAlias === '乐乐')).toBe(false);

    // 客户端夹带别人的 accountId → 403
    const forged = await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'teacher', content: '冒充别人账号的记忆', accountId: teacherB.id }
    });
    expect(forged.status).toBe(403);

    // 审计日志：有删除/清空记录，但不含儿童原文和化名
    const auditPath = path.join(dataDir, 'audit', 'privacy-audit.jsonl');
    expect(fs.existsSync(auditPath)).toBe(true);
    const auditText = fs.readFileSync(auditPath, 'utf8');
    expect(auditText).toContain('clear_memories');
    expect(auditText).not.toContain('花生');
    expect(auditText).not.toContain('过敏');
    expect(auditText).not.toContain('林林');
    expect(auditText).not.toContain('乐乐');
  });
});