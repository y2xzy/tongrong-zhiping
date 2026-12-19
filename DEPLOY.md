# 童融智评部署说明（单实例生产部署）

> 当前版本使用 JSON 文件存储，**只支持单进程单实例**：`server/index.ts` 启动时会检查多实例配置并创建 `instance.lock`。请勿使用 PM2 cluster 模式、多容器或负载均衡多副本。

## 1. 环境要求

- Node.js >= 22（见 `package.json` 的 `engines`）
- npm（`tsx` 已放入 `dependencies`，生产环境可用 `npm ci --omit=dev` 安装）
- 本机 3001 端口只监听内网/回环，由 Nginx 或 Caddy 对外提供 HTTPS

## 2. 构建与启动

```bash
npm ci
npm run build          # 生成 dist/ 静态资源
cp .env.example .env   # 按实际环境填写，绝不提交 .env
```

`npm start` 会运行 `server/start-production.ts`，自动以 `NODE_ENV=production` 启动并托管 `dist/`，Windows / Linux 行为一致。

开发调试仍用 `npm run dev`（Vite 5173 + 服务端 3001）。

### PM2（fork 单实例）

```bash
npm install -g pm2
pm2 start deploy/ecosystem.config.cjs
pm2 save
pm2 status
```

`deploy/ecosystem.config.cjs` 固定 `exec_mode: 'fork'`、`instances: 1`，不要改成 cluster 或多实例；PM2 写入的 `NODE_APP_INSTANCE>0` 会被服务启动守卫拒绝。

若使用 systemd 等其他进程守护，同样只启动一个 `npm start` 进程，并确保 `SIGTERM` 能触发优雅关闭。

## 3. 环境变量

以 `.env.example` 为准。生产至少确认：

- `SESSION_SECRET`：至少 32 字符，用于 Cookie 签名与模型配置 API Key 加密（HKDF-SHA256 派生独立密钥）；丢失或变更会导致已保存的 API Key 无法解密。
- `ADMIN_INIT_PASSWORD`：仅首次初始化账号时生效，建议设置后妥善保管。
- `COOKIE_SECURE`：`auto`（HTTPS 自动加 Secure）或 `https`；纯 HTTPS 生产建议 `https`。
- `TRUST_PROXY=1`：放在 Nginx / Caddy 后必须设置，用于正确识别客户端 IP、协议和 `X-Forwarded-Host`（CSRF 同源校验也会使用）。
- `TRZP_DATA_DIR`：可选，数据目录默认 `server/data`。
- `CSP_ENABLED`：默认关闭；待浏览器逐项验证前端资源后再设 `1` 开启内容安全策略。
- `BACKUP_ROOT`：可选，供 `deploy/backup-daily.ts` 使用，默认项目上一级 `backups/tongrong-zhiping`。

禁止把 `.env`、`server/data`、`*.pem`、`*.key`、`knowledge_base*.json` 提交到 Git。

## 4. Nginx 反向代理

示例见 `deploy/nginx.conf.example`，关键点：

- `proxy_buffering off`、`proxy_read_timeout 180s`：`/api/chat`、`/api/run-module` 与助手事件流都是 SSE，服务端已返回 `X-Accel-Buffering: no` 并每 15 秒发送心跳，代理层仍需关闭缓冲；
- 传递 `Host`、`X-Real-IP`、`X-Forwarded-For`、`X-Forwarded-Proto`、`X-Forwarded-Host`，并设置 `TRUST_PROXY=1`；
- 开启 gzip（如已编译 `ngx_brotli` 可额外开 brotli；应用层已用 `compression` 中间件，SSE 路由已排除）；
- `client_max_body_size 8m`，与 `express.json({ limit: '6mb' })` 的 base64 上传留出余量。

## 5. Caddy 反向代理

示例见 `deploy/Caddyfile.example`。Caddy 自动申请/续期 HTTPS 证书，`flush_interval -1` 保证 SSE 立即刷新，`encode zstd gzip` 开启压缩；设置 `TRUST_PROXY=1`。

## 6. HTTPS 说明

- 推荐由 Caddy 自动 HTTPS，或用 Nginx + Certbot / 云厂商证书；Node 服务本身只监听 `127.0.0.1:3001`，不要直接暴露公网明文端口。
- 开启 HTTPS 后设置 `COOKIE_SECURE=https`（或保留 `auto` 让 HTTPS 请求自动加 Secure），并设置 `TRUST_PROXY=1` 使应用识别真实协议与客户端地址。
- 证书私钥（`*.key`、`*.pem`）不得放入项目目录或提交到 Git；建议使用系统证书路径并限制权限（如 `600`）。
- 首次切换 HTTPS 后，检查登录 Cookie 的 `Secure`、`SameSite=Lax`、`HttpOnly` 属性与 CSRF 校验是否正常。

## 7. 每日备份

`deploy/backup-daily.ts` 调用 `server/storage/backup.ts` 的 `createDataBackup`，在数据目录外创建带时间戳的完整备份，并在最后写入 `backup-manifest.json`。

建议停机窗口执行（跨文件一致性最稳妥）：

```bash
pm2 stop tongrong-zhiping
npx tsx deploy/backup-daily.ts
pm2 start tongrong-zhiping
```

crontab 示例（每天 03:00 低峰执行，按实际路径和进程守护方式调整）：

```cron
0 3 * * * cd /opt/tongrong-zhiping && pm2 stop tongrong-zhiping && npx tsx deploy/backup-daily.ts && pm2 start tongrong-zhiping >> /var/log/tongrong-backup.log 2>&1
```

备份目录默认位于项目上一级 `backups/tongrong-zhiping/<时间戳>/`，可通过 `BACKUP_ROOT` 指向独立磁盘；请另行把备份复制到异地/离线存储，并定期清理过期备份（脚本本身不删除任何旧备份或用户数据）。

## 8. 恢复步骤

1. 停止服务：`pm2 stop tongrong-zhiping`。
2. 确认备份目录包含有效的 `backup-manifest.json`，记录 `fileCount`。
3. 把现有数据目录改名保留为回滚副本（例如 `server/data` → `server/data.rollback-<时间>`），**不要直接删除**。
4. 将备份恢复到一个**空目录或尚不存在的目录**（`restoreDataBackup` 拒绝覆盖非空目录，且不会复制 `instance.lock`）。可在服务器上临时执行：

```bash
npx tsx -e "import { restoreDataBackup } from './server/storage/backup.ts'; const m = restoreDataBackup({ backupDir: '<备份目录>', targetDataDir: 'server/data' }); console.log('恢复完成，文件数', m.fileCount);"
```

5. 核对恢复后的数据目录文件数与 `backup-manifest.json` 一致，再启动服务并检查 `/api/health`、`/api/ready` 与账号登录。
6. 确认无误后再按数据安全说明销毁旧的回滚副本；若恢复失败，把回滚副本改回原名后重启。

注意：恢复旧备份会带回备份之后已删除的数据，已执行删除/清空操作的场景请按 `docs/P0-3-数据安全导出与删除说明.md` 处理旧备份。