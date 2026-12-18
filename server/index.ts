import 'dotenv/config';
import { createApp } from './app';

const secret = process.env.SESSION_SECRET?.trim() || '';
if (secret.length < 32) {
  console.error(
    '[启动失败] 缺少 SESSION_SECRET（至少 32 个字符）。请在 .env 中配置，例如运行：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
  );
  process.exit(1);
}

const PORT = Number(process.env.PORT || 3001);
const app = createApp();

app.listen(PORT, () => {
  console.log(`[童融智评] 服务已启动: http://localhost:${PORT}`);
});