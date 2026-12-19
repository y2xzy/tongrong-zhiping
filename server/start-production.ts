// 生产启动入口：跨平台（Windows / Linux）设置 NODE_ENV=production 后再加载服务入口，
// 使 npm start 始终以生产模式运行并由服务端托管 dist 静态资源。
process.env.NODE_ENV = 'production';
await import('./index');

export {};