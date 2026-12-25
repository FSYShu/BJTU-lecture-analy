import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import Toast from './components/Toast';
import { initTheme } from './hooks/useTheme';
import { applyPerfClass } from './utils/performance';
import './styles/index.css';

initTheme();
applyPerfClass();

// 注册 Service Worker：服务器不可达时从缓存返回维护页
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
      <Toast />
    </BrowserRouter>
  </React.StrictMode>,
);
