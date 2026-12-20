import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installBrowserFallbacks } from './lib/browserFallbacks';
import './index.css';

// 必须先于渲染执行：以 http 裸 IP 访问时浏览器不提供 crypto.randomUUID 和 navigator.clipboard
installBrowserFallbacks();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
