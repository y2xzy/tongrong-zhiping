import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  acquireSingleInstance,
  detectMultiInstanceConfig,
  getInstanceLockPath,
  INSTANCE_LOCK_FILE,
  SingleInstanceError,
  type SingleInstanceHandle
} from '../server/singleInstance';
import { BACKUP_MANIFEST_FILE, createDataBackup, DataBackupError, restoreDataBackup } from '../server/storage/backup';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const envSnapshot = snapshotEnv();
const extraEnvKeys = ['TRZP_MULTI_INSTANCE', 'TRZP_INSTANCE_COUNT', 'WEB_CONCURRENCY', 'PM2_INSTANCES', 'NODE_APP_INSTANCE'] as const;
const extraEnvSnapshot: Record<string, string | undefined> = {};
for (const key of extraEnvKeys) extraEnvSnapshot[key] = process.env[key];

let tempRoots: string[] = [];
let handles: SingleInstanceHandle[] = [];
let server: Server | undefined;

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function expectSingleInstanceError(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error('预期抛出 SingleInstanceError，但实际成功');
  } catch (error) {
    expect((error as Error).name).toBe('SingleInstanceError');
    expect((error as SingleInstanceError).code).toBe(code);
  }
}

describe('P0-2 方案 B：单实例启动守卫、锁回收与备份恢复', () => {
  beforeEach(() => {
    for (const key of extraEnvKeys) delete process.env[key];
    vi.resetModules();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      await closeServerSafely(server);
      server = undefined;
    }
    for (const handle of handles) {
      try {
        handle.release();
      } catch {
        // ignore
      }
    }
    handles = [];
    for (const dir of tempRoots) removeDirSafely(dir);
    tempRoots = [];
    restoreEnv({ ...envSnapshot, ...extraEnvSnapshot });
    for (const key of extraEnvKeys) {
      if (extraEnvSnapshot[key] === undefined) delete process.env[key];
      else process.env[key] = extraEnvSnapshot[key];
    }
  });

  it('多实例配置检测与拒绝：命中 WEB_CONCURRENCY/PM2/cluster 等时返回 MULTI_INSTANCE_NOT_SUPPORTED，且不创建锁', () => {
    expect(detectMultiInstanceConfig({}, false)).toBeNull();
    expect(detectMultiInstanceConfig({ TRZP_INSTANCE_COUNT: '1', WEB_CONCURRENCY: '1', NODE_APP_INSTANCE: '0' }, false)).toBeNull();
    expect(detectMultiInstanceConfig({ WEB_CONCURRENCY: '2' }, false)).toBe('WEB_CONCURRENCY');
    expect(detectMultiInstanceConfig({ PM2_INSTANCES: '4' }, false)).toBe('PM2_INSTANCES');
    expect(detectMultiInstanceConfig({ NODE_APP_INSTANCE: '1' }, false)).toBe('NODE_APP_INSTANCE');
    expect(detectMultiInstanceConfig({ TRZP_MULTI_INSTANCE: 'true' }, false)).toBe('TRZP_MULTI_INSTANCE');
    expect(detectMultiInstanceConfig({}, true)).toBe('cluster.isWorker');

    process.env.WEB_CONCURRENCY = '2';
    process.env.TRZP_MULTI_INSTANCE = '1';
    const dataDir = makeTempDir('trzp-p02-multi-');
    expectSingleInstanceError(() => acquireSingleInstance({ dataDir }), 'MULTI_INSTANCE_NOT_SUPPORTED');
    expect(fs.existsSync(path.join(dataDir, INSTANCE_LOCK_FILE))).toBe(false);
  });

  it('同一数据目录第二次启动被拒绝：不监听、不执行恢复，第一实例仍健康且返回 mode=single_instance，关闭后释放锁', async () => {
    const dataDir = makeTempDir('trzp-p02-single-');
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 's'.repeat(32);
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';

    const { createApp } = await import('../server/app');
    const { startServer } = await import('../server/startup');
    const logs: string[] = [];
    const started = startServer(createApp(), {
      port: 0,
      recover: async () => ({ recovered: [], paused: [], skipped: [] }),
      log: (m) => logs.push(m),
      logError: () => undefined
    });
    handles.push(started.instance);
    server = started.server;
    await started.ready;
    await new Promise<void>((resolve) => {
      if (server!.listening) resolve();
      else server!.once('listening', () => resolve());
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health).toEqual({
      ok: true,
      service: 'tongrong-zhiping',
      mode: 'single_instance',
      status: 'ready',
      ready: true
    });
    expect(logs.join('\n')).toContain('single_instance');

    const lockPath = getInstanceLockPath(dataDir);
    const lockRecord = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as Record<string, unknown>;
    expect(lockRecord).toMatchObject({ schemaVersion: 1, mode: 'single_instance', pid: process.pid });

    const secondRecover = vi.fn(async () => ({ recovered: [], paused: [], skipped: [] }));
    expectSingleInstanceError(
      () =>
        startServer(createApp(), {
          port: 0,
          recover: secondRecover,
          log: () => undefined,
          logError: () => undefined
        }),
      'SINGLE_INSTANCE_ALREADY_RUNNING'
    );
    expect(secondRecover).not.toHaveBeenCalled();

    // 第一实例不受影响
    const stillHealthy = await fetch(`${baseUrl}/api/ready`);
    expect(stillHealthy.status).toBe(200);
    expect(((await stillHealthy.json()) as Record<string, unknown>).mode).toBe('single_instance');

    await closeServerSafely(server);
    server = undefined;
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'instance.lock'))).toBe(false);

    // 关闭后可重新获取锁
    const reacquired = acquireSingleInstance({ dataDir });
    handles.push(reacquired);
    expect(fs.existsSync(lockPath)).toBe(true);
  }, 20_000);

  it('过期实例锁回收：死 PID 与超宽限损坏锁可回收；存活 PID 锁与宽限内损坏锁保守拒绝', () => {
    const dataDir = makeTempDir('trzp-p02-lock-');
    const lockPath = getInstanceLockPath(dataDir);

    // 死 PID 锁（异常退出残留）→ 回收
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        schemaVersion: 1,
        mode: 'single_instance',
        instanceId: 'inst_dead',
        pid: 2_147_483_647,
        startedAt: '2026-01-01T00:00:00.000Z'
      })
    );
    const reclaimed = acquireSingleInstance({ dataDir });
    handles.push(reclaimed);
    expect(reclaimed.pid).toBe(process.pid);
    expect(reclaimed.instanceId).not.toBe('inst_dead');
    const record = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as Record<string, unknown>;
    expect(record.pid).toBe(process.pid);
    reclaimed.release();
    expect(fs.existsSync(lockPath)).toBe(false);

    // 生存 PID 锁 → 拒绝
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        schemaVersion: 1,
        mode: 'single_instance',
        instanceId: 'inst_alive',
        pid: process.pid,
        startedAt: new Date().toISOString()
      })
    );
    expectSingleInstanceError(() => acquireSingleInstance({ dataDir }), 'SINGLE_INSTANCE_ALREADY_RUNNING');
    fs.unlinkSync(lockPath);

    // 损坏锁：宽限期内拒绝，超过 30 秒宽限可清理接管
    fs.writeFileSync(lockPath, '{broken');
    expectSingleInstanceError(() => acquireSingleInstance({ dataDir }), 'INSTANCE_LOCK_UNREADABLE');
    const stale = acquireSingleInstance({ dataDir, nowMs: Date.now() + 60_000 });
    handles.push(stale);
    expect(fs.existsSync(lockPath)).toBe(true);
    stale.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('备份与恢复：排除 instance.lock 与 *.tmp；恢复后任务/事件/确认状态一致；非空目标拒绝覆盖且不修改现有数据', () => {
    const dataDir = makeTempDir('trzp-p02-backup-src-');
    const backupDir = path.join(makeTempDir('trzp-p02-backup-root-'), 'backup-1');
    const restoredDir = path.join(makeTempDir('trzp-p02-restore-root-'), 'data');
    const runDir = path.join(dataDir, 'runs', 'user_fixture_1');
    fs.mkdirSync(runDir, { recursive: true });
    const runJson = {
      runId: 'run_fixture_0001',
      userId: 'user_fixture_1',
      status: 'completed',
      planVersion: 2,
      eventSeq: 2,
      events: [
        { seq: 1, event: 'plan', data: { note: 'fixture-event-1' } },
        { seq: 2, event: 'summary', data: { status: 'completed' } }
      ],
      steps: [
        {
          stepId: 's1',
          status: 'completed',
          idempotencyKey: 'step:run_fixture_0001:s1',
          confirmed: true,
          confirmedAt: '2026-12-19T00:00:00.000Z'
        }
      ]
    };
    fs.writeFileSync(path.join(runDir, 'run_fixture_0001.json'), JSON.stringify(runJson, null, 2));
    fs.writeFileSync(path.join(dataDir, INSTANCE_LOCK_FILE), JSON.stringify({ pid: process.pid }));
    fs.writeFileSync(path.join(dataDir, 'leftover.tmp'), 'temp-should-not-be-backed-up');

    const manifest = createDataBackup({ dataDir, backupDir });
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.mode).toBe('single_instance');
    expect(manifest.fileCount).toBe(1);
    expect(fs.existsSync(path.join(backupDir, BACKUP_MANIFEST_FILE))).toBe(true);
    expect(fs.existsSync(path.join(backupDir, INSTANCE_LOCK_FILE))).toBe(false);
    expect(fs.existsSync(path.join(backupDir, 'leftover.tmp'))).toBe(false);

    // 源数据在备份后发生变化（例如新事件），恢复到独立目录应得到备份时的一致快照
    fs.writeFileSync(
      path.join(runDir, 'run_fixture_0001.json'),
      JSON.stringify({ ...runJson, eventSeq: 3, events: [...runJson.events, { seq: 3, event: 'step', data: {} }] })
    );

    const restoredManifest = restoreDataBackup({ backupDir, targetDataDir: restoredDir });
    expect(restoredManifest.fileCount).toBe(1);
    expect(fs.existsSync(path.join(restoredDir, INSTANCE_LOCK_FILE))).toBe(false);
    const restoredRun = JSON.parse(fs.readFileSync(path.join(restoredDir, 'runs', 'user_fixture_1', 'run_fixture_0001.json'), 'utf-8'));
    expect(restoredRun).toEqual(runJson);
    expect(restoredRun.eventSeq).toBe(2);
    expect(restoredRun.events.map((e: { seq: number }) => e.seq)).toEqual([1, 2]);
    expect(restoredRun.steps[0].confirmed).toBe(true);

    // 恢复后的目录没有实例锁，可被单实例启动接管
    const restoredHandle = acquireSingleInstance({ dataDir: restoredDir });
    handles.push(restoredHandle);
    expect(fs.existsSync(path.join(restoredDir, INSTANCE_LOCK_FILE))).toBe(true);
    restoredHandle.release();

    // 非空目标目录拒绝恢复，且不删除/覆盖现有文件
    const keepFile = path.join(restoredDir, 'keep-user-data.txt');
    fs.writeFileSync(keepFile, 'existing-user-data');
    expect(() => restoreDataBackup({ backupDir, targetDataDir: restoredDir })).toThrowError(DataBackupError);
    try {
      restoreDataBackup({ backupDir, targetDataDir: restoredDir });
    } catch (error) {
      expect((error as DataBackupError).code).toBe('RESTORE_TARGET_NOT_EMPTY');
    }
    expect(fs.readFileSync(keepFile, 'utf-8')).toBe('existing-user-data');

    // 备份目标已存在时拒绝覆盖旧备份
    try {
      createDataBackup({ dataDir, backupDir });
      throw new Error('预期备份被拒绝');
    } catch (error) {
      expect((error as DataBackupError).code).toBe('BACKUP_TARGET_EXISTS');
    }
  });
});