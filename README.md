# 童融智评（TongRong Zhiping）

> 面向乡村普惠性幼儿园一线教师的 **学前融合教育 AI 智能体与 3D 玩教具开源工作台**
>
> 琼台师范学院学生全员 AI 应用场景创新大赛（赛道一：AI+师范生教学技能创新）

## 核心亮点

- **通用智能体对话 + 右侧可交互成果画布（Chat + Canvas）**：采用一线教师熟悉的极简对话入口，说一句话、拍手写教案照片或上传 Word，即可在右侧实时展开并编辑专业成果画布，手机端自动全屏适配。
- **三大核心融合保教能力**：
  1. **融合教案评估与优化**：先保留原教案教学亮点，再排查容易让特殊需要幼儿掉队的环节与材料隐患，嵌入低成本农村替代材料与安抚支架，支持对照修改并一键导出可打印 Word（`.doc`）。
  2. **游戏观察记录分析与因材施教**：支持语音/拍照/文字录入幼儿区角游戏表现（严格使用化名保护隐私），评估当前发展水平与社会性游戏阶段，生成一日五场景进班策略、温和家长微信话术及长期成长对比曲线；内置非临床医学诊断伦理红线拦截。
  3. **参数化 3D 玩教具与图纸生成**：支持固定模具和根据教案或观察结果生成定制方案，内置 **GB 6675.2** 防吞咽安全检验（独立可抓取件 ≥ 35mm、壁厚 ≥ 2.5mm），支持 3D 立体预览、2D 工程尺寸图、`.STL` / `.SCAD` 与《3D 打印委托及课堂玩法单（`.doc`）》导出供线下打印提效。
- **账号隔离与融合教研助手**：支持教师/开发者角色、服务端工作区、班型确认、最多 4 步计划、知识库依据来源、确认闸门、教师反馈和分层记忆。每个账号的会话、档案、方案、反馈和记忆相互隔离。
- **拍照识字与语音快记**：支持浏览器端中英文拍照 OCR 识字（`tesseract.js`）与可选云端视觉识图接口，并支持中文语音转文字输入。
- **纯云端在线推理**：接入任意 OpenAI 兼容大模型接口（如 DeepSeek），所有教案优化、观察分析与玩教具文案均由在线模型生成，不内置离线引擎兜底；未配置密钥、网络异常或模型返回不可用时，界面给出明确失败提示与重试入口，绝不假装成功。开发者可在后台网页录入 API Key，只提交给开发者接口并由服务端用 AES-256-GCM 加密保存；页面不回显密钥，日志、审计、反馈、浏览器 localStorage 和 Git 中都不出现明文。密钥来源优先级：**后台加密密钥 > 服务端环境变量 > 未配置**；若 `SESSION_SECRET` 丢失或变更，已保存的 API Key 将无法解密，需要重新填写。教师端不显示也不能修改模型配置。

---

## 快速启动

```bash
# 1. 安装依赖
npm install

# 2. 配置在线大模型（必填）
# 复制 .env.example 为 .env，在服务端配置 SESSION_SECRET / DEEPSEEK_API_KEY / LLM_BASE_URL / LLM_MODEL（当前默认示例为智谱 GLM-5.3-Flash）
# 也可登录开发者后台在「模型配置」填写 API Key（只提交给开发者接口，服务端 AES-256-GCM 加密保存，页面不回显）
# 密钥来源优先级：后台加密密钥 > 服务端环境变量 > 未配置；SESSION_SECRET 丢失或变更会导致已保存密钥无法解密

# 3. 启动前端 (http://localhost:5173) + 后端 (http://localhost:3001)
npm run dev
```

---

## 常用命令

- `npm run test`：运行 RAG 检索、医学诊断伦理拦截、参数化 3D 安全校验、四阶段编排与多轮对话路由单测（Vitest）
- `npm run typecheck`：TypeScript 全仓类型检查
- `npm run build`：构建生产静态包至 `dist/`
- `npm run start`：单端口启动生产服务

---

## 目录结构

```text
├── server/                 # Express 5 服务（认证、助手、知识库、工作区、反馈、记忆、模型配置）
│   ├── auth/               # 登录、角色权限、Cookie 会话与配额
│   ├── assistant/          # 计划规划、执行器、确认闸门与助手工具
│   ├── kb/                 # BM25 检索、敏感过滤、开发者管理与个人库
│   ├── workspace/          # 按账号隔离的服务端工作区
│   ├── feedback/           # 教师反馈与开发者处理接口
│   ├── memory/             # 会话、班级和同学记忆
│   └── modelConfig/        # 开发者模型配置（API Key 支持后台录入并 AES-256-GCM 加密保存；优先级：后台加密密钥 > 环境变量 > 未配置）
├── shared/                 # 前后端同构核心（RAG 检索、伦理护栏、参数化 3D CAD、多轮对话与在线编排）
├── knowledge-base/         # 知识库抽查清单与项目方确认模板
│   └── （知识库原始数据由服务端部署目录加载，不打包进前端）
├── web/                    # React 19 + Tailwind CSS v4 + Three.js + Recharts 前端工作台
│   └── src/components/     # Chat 对话区、Canvas 成果画布、成长档案、开发者后台
└── tests/                  # Vitest 单元测试
```

---

## 开源协议

本项目采用 [MIT License](./LICENSE) 开源。


## 模型密钥与系统提示词边界

- **API Key 录入**：开发者可在后台「模型配置」网页录入，只提交给开发者接口（`/api/admin/model-config`、`/api/admin/model-config/probe`，均要求开发者身份）。
- **服务端存储**：使用 `SESSION_SECRET` 派生密钥做 AES-256-GCM 加密，配置文件只保存密文；`SESSION_SECRET` 丢失或变更会导致已保存密钥无法解密。
- **脱敏边界**：页面不回显密钥；响应只返回脱敏状态；日志、审计、反馈、浏览器 localStorage 和 Git 中不得出现明文。
- **来源优先级**：后台加密密钥 > 服务端环境变量 `DEEPSEEK_API_KEY` > 未配置；未保存后台密钥时才使用环境变量。
- **系统提示词**：由服务端统一维护，开发者可在后台编辑；`/api/chat`、`/api/run-module` 一律读取服务端生效版本。

## P0-1 长任务持久化与单实例边界

- **当前已支持（仅单实例）**：助手多步任务状态与 SSE 事件日志持久化在本地 JSON 文件（`server/data/runs/<userId>/<runId>.json`）；客户端刷新/SSE 断线不会取消服务端任务，可通过事件 seq 游标续传；服务启动时扫描并恢复未完成/被中断的任务；`needs_input` 等待超过 10 分钟转 `paused` 并支持 `resume` 续跑；已完成步骤及写入/导出副作用不重复执行。
- **启动状态**：服务启动时先进入 `starting`，启动恢复完成后才置为 `ready`；`GET /api/ready` 在未就绪时返回 503（`SERVICE_STARTING` / `STARTUP_RECOVERY_FAILED`），`GET /api/health` 始终保留用于存活检查。恢复未完成前助手接口返回 503，不会把未知状态误判为“任务不存在”。
- **仅支持单实例**：当前 JSON 文件存储、进程内 `locks Map` 与 `lease` 字段**不是完整的多实例锁**，只能保证单个 Node 进程内的任务串行与启动恢复安全跳过仍存活实例的未过期租约。多实例共享锁、数据库事务、跨进程限流仍属于 **P0-2**，尚未实现。
- **未完成事项**：敏感数据备份/恢复演练、多实例强互斥、Agent 局部重规划、真实模型与 OCR 实测、实体 3D 打印仍待后续阶段。

## P0-2 单实例强制与数据库迁移边界（当前方案 B）

- **当前版本只能以单实例运行**：禁止同时启动多个 Node.js 进程、多个容器或多个负载均衡副本指向同一份 `server/data`。当前 JSON 文件存储、进程内 `locks Map` 与 `lease` 字段**不是跨实例锁**，不能保证多实例同时读写的一致性。
- **启动守卫**：服务启动前检测多实例配置（`TRZP_MULTI_INSTANCE`、`TRZP_INSTANCE_COUNT>1`、`WEB_CONCURRENCY>1`、`PM2_INSTANCES>1`、`NODE_APP_INSTANCE>0`、`cluster.isWorker`）并在数据目录独占创建 `instance.lock`；检测到另一个存活实例时直接拒绝启动（`SINGLE_INSTANCE_ALREADY_RUNNING`），不监听端口、不执行恢复、不修改数据。
- **健康与日志**：`/api/health`、`/api/ready` 与启动日志明确返回/输出 `mode: single_instance`；进程异常退出留下的过期实例锁会在下次启动时按 PID 存活检测安全回收。
- **不支持的跨实例能力**：跨实例 SSE 实时订阅、共享限流、数据库事务与多实例共享锁**未实现**，保留为后续 P0-2 数据库迁移任务（详见 `docs/P0-2-存储方案与单实例边界.md`）；不要用内存 Map 或 `lease` 字段冒充跨实例锁。
- **备份与回滚**：单实例停机后备份整个数据目录（排除 `instance.lock` 与 `*.tmp`），恢复时目标目录必须为空并保留旧目录为回滚副本；`server/storage/backup.ts` 提供 `createDataBackup` / `restoreDataBackup` 与清单校验。

## P0-3 儿童敏感数据、导出与删除保护

- **敏感等级与保留期**：会话/班级名/孩子化名/观察记录/成长档案/长期记忆/反馈/图片/语音/导出文件均在 `shared/privacy/dataPolicy.ts` 分级（敏感、高度敏感），可通过 `GET /api/privacy/policy` 查询。导出文件服务端保留 **7 天**并自动清理（服务启动与下载前清理）；图片随会话保存；服务端当前不保存语音；其余类型保留期为建议值，由教师/管理员主动删除。
- **归属过滤与越权审计**：所有读取按当前登录账号过滤，不信任客户端传入的 `userId/accountId/ownerUserId/ownerId`；工作区/记忆/反馈请求夹带他人归属字段返回 `403 FORBIDDEN_OWNER` 并写 `authz_denied` 审计（只记字段名/路径，不记正文）。
- **删除接口**：`DELETE /api/workspace/sessions/:id`、`DELETE /api/workspace/children/:alias`、`DELETE /api/workspace/classes/:classKey`、`DELETE /api/memory/:id`、`DELETE /api/memory`、`DELETE /api/account`（需显式确认），以及开发者硬删除教师账号；删除后写入墓碑，旧缓存 PUT/导入、记忆召回、搜索与导出下载均不会复活已删数据。
- **导出确认与审计**：助手导出确认卡展示内容范围、敏感字段、保存位置、保存期限与确认结果；确认后才生成；生成/确认/下载写 `audit/privacy-audit.jsonl`（不含正文/密钥），他人下载只返回 404 并记 `authz_denied`。
- **日志与反馈脱敏**：反馈只保存脱敏后的短摘要/评论，教师显示名脱敏，Cookie/API Key/手机号等不落盘、不回传；初始管理员未配置 `ADMIN_INIT_PASSWORD` 时不再打印明文密码。
- **备份恢复与删除说明**：详见 `docs/P0-3-数据安全导出与删除说明.md`；备份必须停机并在数据目录外创建，恢复目标目录必须为空；删除前的旧备份恢复会带回已删数据，需按说明销毁旧备份。生产数据删除仍需项目方在真实数据目录执行，不将测试删除视为生产删除已完成。
- **边界**：当前 JSON 存储仅支持单实例，进程内锁/`lease` 不是多实例锁；本地浏览器导出（非助手 exportDoc）尚未接入统一确认与审计；未改 Agent 规划逻辑。

## 上线安全包（访问控制、稳定性与工程基线）

- **工作区写接口收口**：客户端可写集合仅限 `sessions`、`archives`、`savedPlans`、`interactionLogs`；`memories` 与 `feedbacks` 属于服务端数据，只能走 `/api/memory`、`/api/feedback`，对这两类集合调用 `PUT /api/workspace/:collection` 或 `POST /api/workspace/import` 返回 `403 CLIENT_WRITE_FORBIDDEN`。导入接口对 camelCase 字段同样做大小校验。
- **CSRF 来源校验**：对 `POST/PUT/PATCH/DELETE` 校验 `Sec-Fetch-Site: cross-site` 与 `Origin`/`Host` 一致性，不一致返回 `403`；两者都不存在（命令行/测试）时放行。反代部署需设置 `TRUST_PROXY=1` 并传递 `Host`、`X-Forwarded-Host`、`X-Forwarded-Proto`。
- **会话吊销与单设备策略**：每个账号持久化 `sessionVersion` 写入 Cookie 签名载荷与用户文件。**同一账号再次登录会让此前所有设备下线**；退出登录、修改密码也会让旧 Cookie 立即失效（`401`）；管理员重置密码、调整角色或禁用账号同样下线其旧会话。修改密码接口增加失败限流（账号 5 次/10 分钟返回 `423 ACCOUNT_LOCKED`，同一 IP 20 次/10 分钟返回 `429 TOO_MANY_ATTEMPTS`）。旧版 `users.json` 读取时会自动把缺失的 `pwdVersion`/`sessionVersion` 归一化为 `1`，无需手工迁移。
- **模型配置安全**：`baseUrl` 在保存与连通性探查时都禁止回环、内网、链路本地与云元数据地址（`127/8`、`10/8`、`172.16/12`、`192.168/16`、`169.254/16`、`::1`、`fc00::/7`、`fe80::/10`、IPv4-mapped IPv6 与 `localhost`）。API Key 加密改为用 HKDF-SHA256 从 `SESSION_SECRET` 派生独立密钥，AES-256-GCM 固定 `authTagLength=16`；旧版 SHA-256 直接派生密文在加载时可一次性解密并自动用新密钥重新加密保存（写 `migrate` 审计，不落明文、不回显密钥）。`SESSION_SECRET` 变更后旧密文仍无法解密，需要重新在后台填写。
- **上传解析防护**：上传 `.pdf` / `.docx` 先校验文件头魔数（`%PDF-`、ZIP `PK\x03\x04`），不只看后缀；PDF 内容流 `inflateSync`/`inflateRawSync` 单流上限 16MB、单文件累计 32MB；`.docx` 在交给 mammoth 前读取 ZIP 中央目录，条目数超过 2000 或未压缩总量超过 64MB（含 ZIP64 标记）直接拒绝并返回 413/400。
- **稳定性**：墓碑集合按数据目录首次读取后常驻内存，写入单次落盘，`clearMemories` 等批量删除只写一次；助手租约续约纳入 run 锁，取消/计划事件使用不含事件列表的快照避免自引用膨胀，启动恢复最多 3 次（超过标记 `RECOVERY_LIMIT_EXCEEDED` 失败），同一账号并发 `/api/assistant/run` 只允许一个成功；`/api/chat` 与 `/api/run-module` 的 SSE 增加 `X-Accel-Buffering: no` 与 15 秒心跳；进程注册 `unhandledRejection`/`uncaughtException` 兜底（脱敏日志、释放 `instance.lock` 后退出）；所有请求返回 `X-Request-Id`。
- **工程与部署基线**：`engines` 要求 Node >=22，`tsx` 移入 `dependencies`，`npm start` 在 Windows/Linux 都以生产模式启动并托管 `dist/`；启用 helmet 的 nosniff、frameguard、referrer-policy（CSP 默认关闭，可设 `CSP_ENABLED=1` 开启）与 compression（SSE 排除）；新增 GitHub Actions CI、`deploy/`（PM2 fork 单实例、Nginx/Caddy 示例、每日备份脚本）与 `DEPLOY.md`；`.env.example` 补齐全部实际读取变量，`.gitignore` 忽略 `*.pem`、`*.key`、`knowledge_base*.json`。

## 当前验收边界

- `npm run typecheck`、`npm test`（连续 3 次通过）和 `npm run build` 已通过当前阶段验收（当前 48 个测试文件、457 个用例全部通过；包含 P0/P1 专项测试、D1–D5、D7 修复测试、第 19 批观察评估与模型超时整改、思考强度映射、部署前截断补刀/伦理护栏补洞及上线安全包测试；真实浏览器复验记录见 `验收记录\18-真实浏览器D1-D5复验\验收报告.md`）。
- 上线安全包（2026-12-19）：自动化测试覆盖工作区旁路 403、CSRF 来源校验、登出/再登录/改密限流、内网 baseUrl 拒绝、旧密文自动迁移、PDF/docx 解压膨胀与魔数拒绝、1000 条墓碑缓存读盘计数、连续取消 20 次稳定、同账号并发 `/run` 互斥、恢复次数上限、子进程未捕获异常脱敏日志与锁释放、SSE 响应头与 `X-Request-Id`。Nginx/Caddy 实机反代、HTTPS 证书与 PM2 生产启动、每日备份脚本的真实定时执行尚未在真实服务器上验证。
- GLM-5.3-Flash 真实模型复验（2026-12-19）：`low` 档完整观察评估通过（43.6 秒，HTTP 200，`completion_tokens=2204`，`reasoning_tokens=16`）；临时 `maxTokens=1024` + `max` 档触发 `MODEL_OUTPUT_TRUNCATED`（HTTP 502，仅 1 条模型调用日志）；验收后已恢复 `low / 8192 / 60000`，生产 3001 已重启加载最新代码且健康状态为 `ready`。
- 50 条知识库抽查清单和项目方确认模板已经生成，但逐条项目方确认尚未填写。未确认内容不会进入生产索引。
- 真实视觉模型 OCR、390×844 / 1280×800 / 1440×900 三种视口的全流程复核，以及实体 3D 打印和切片打样仍需单独实测。
- 项目当前以本地服务为主。生产部署需要配置服务端环境变量、HTTPS 和账号数据备份策略。


