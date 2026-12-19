import 'dotenv/config';
import { createApp } from './app';
import { installProcessGuardHandlers, startServer } from './startup';
import { acquireSingleInstance, SingleInstanceError } from './singleInstance';

const secret = process.env.SESSION_SECRET?.trim() || '';
if (secret.length < 32) {
  console.error(
    '[启动失败] 缺少 SESSION_SECRET（至少 32 个字符）。请在 .env 中配置，例如运行：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
  );
  process.exit(1);
}

const PORT = Number(process.env.PORT || 3001);

// 方案 B（P0-2）：当前 JSON 文件存储只支持单实例。
// 先检测多实例配置并获取数据目录独占锁，再 createApp/监听，避免第二个实例触碰数据或重复执行任务。
let instance;
try {
  instance = acquireSingleInstance();
} catch (error) {
  const code = error instanceof SingleInstanceError ? error.code : 'INSTANCE_LOCK_FAILED';
  console.error(
    code === 'MULTI_INSTANCE_NOT_SUPPORTED'
      ? '[启动失败] 当前版本仅支持单实例部署，检测到多实例配置，已拒绝启动（错误码：MULTI_INSTANCE_NOT_SUPPORTED）。'
      : code === 'SINGLE_INSTANCE_ALREADY_RUNNING'
        ? '[启动失败] 检测到另一个童融智评实例正在运行；当前版本仅支持单实例部署，已拒绝启动（错误码：SINGLE_INSTANCE_ALREADY_RUNNING）。'
        : '[启动失败] 单实例锁获取失败，服务未启动（错误码：INSTANCE_LOCK_FAILED）。'
  );
  process.exit(1);
}

// 进程兜底：未处理 Promise 拒绝 / 未捕获异常记录脱敏日志、释放 instance.lock 后退出。
installProcessGuardHandlers({ instance });

const app = createApp();

// 启动顺序由 startServer 统一控制：先进入 starting 再监听；恢复完成才置 ready，失败保持 recovery_failed。
// 恢复日志只记录数量或稳定错误码，不输出任务正文、儿童信息或 API Key。
startServer(app, { port: PORT, instance, handleSignals: true });