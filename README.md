# 童融智评 — 乡村普惠幼儿园融合教育 AI 智能体与 3D 玩教具赋能平台

> 琼台师范学院学生全员 AI 应用场景创新大赛（`琼台学工部〔2026〕11号`）· 赛道一：AI+师范生教学技能创新

## 一、快速启动（1 分钟运行）

```bash
# 1. 安装依赖（首次运行）
npm install

# 2. （可选）复制 .env.example 为 .env 并填入 DEEPSEEK_API_KEY
# 不填也可直接零配置使用“同构离线高仿真引擎”体验全流程

# 3. 一键启动前端 (5173) + 后端 (3001)
npm run dev
```

浏览器访问：`http://localhost:5173`

## 二、常用命令

- `npm run test`：运行 RAG 检索、10 例医学诊断伦理拦截、5 套参数化 3D 模型安全校验及四阶段编排单测
- `npm run typecheck`：TypeScript 全仓类型检查
- `npm run build`：打包生产静态包至 `dist/`（可直接部署至 Cloudflare Pages / Vercel / EdgeOne 生成二维码）
- `npm run start`：单端口启动生产服务

## 三、学前教育队友 10 分钟资料热替换区

无需修改任何核心程序，只需替换 `shared/data/` 下对应 JSON 文件（或直接在网页「提示词与知识库工坊」上传 `.json`/`.txt`/`.md`）：

- `shared/data/assessment_framework.json`：《3-6 岁儿童学习与发展指南》条款、UDL 策略、帕滕阶段、RTI 分级、医学诊断禁用词表
- `shared/data/toys_3d.json`：5 套幼教参数化 3D 玩教具默认尺寸、玩法与乡村适配贴士
- `shared/data/demo_cases.json`：模块一/二/三内置预设案例、小宇成长对比档案与通用 AI 短板对比样本
