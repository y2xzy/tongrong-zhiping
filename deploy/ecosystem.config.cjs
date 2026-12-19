// PM2 单实例配置（fork 模式）：
// 当前 JSON 文件存储只支持单实例，禁止 cluster 模式或多副本。
// 用法：pm2 start deploy/ecosystem.config.cjs
// 环境变量请放在项目根目录 .env（不要提交到 git）；本配置只显式设置 NODE_ENV=production。
module.exports = {
  apps: [
    {
      name: 'tongrong-zhiping',
      cwd: `${__dirname}/..`,
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'server/start-production.ts',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      kill_timeout: 5000,
      listen_timeout: 10000,
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};