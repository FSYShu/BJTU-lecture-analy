// Service Worker: 服务器不可达时返回缓存的维护页
// maintenance.html 内联在 SW 中，install 不依赖网络，确保清缓存后仍能降级
const MAINTENANCE_URL = '/maintenance.html';
const CACHE_NAME = 'maintenance-v1.2';

const MAINTENANCE_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>服务暂时不可用 - 交大课录智析</title>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html { color-scheme: light; background: #faf8f5; }
      html.dark { color-scheme: dark; background: #1c1a18; }
      body {
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        background: #faf8f5;
        color: #1c1a18;
        font-family: system-ui, -apple-system, sans-serif;
      }
      html.dark body { background: #1c1a18; color: #ede9e1; }
      .icon { color: #a39e98; margin-bottom: 1.5rem; }
      html.dark .icon { color: #807a74; }
      h1 { font-size: 1.5rem; font-weight: 700; margin-bottom: 0.5rem; }
      .subtitle { font-size: 0.875rem; color: #807a74; margin-bottom: 1.5rem; line-height: 1.5; }
      html.dark .subtitle { color: #a39e98; }
      .countdown { font-size: 0.875rem; color: #a39e98; }
      html.dark .countdown { color: #807a74; }
    </style>
    <script>
      (function() {
        var saved = localStorage.getItem('theme');
        var dark = saved === 'dark' ||
          (!saved || saved === 'system') && window.matchMedia('(prefers-color-scheme: dark)').matches;
        if (dark) document.documentElement.classList.add('dark');
      })();
    </script>
  </head>
  <body>
    <div style="max-width: 28rem; width: 100%; padding: 0 1rem; text-align: center;">
      <svg class="icon" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
      </svg>
      <h1>服务暂时不可用</h1>
      <p class="subtitle">服务器可能正在维护或偶发连接失败。</p>
      <div class="countdown" id="status">正在检查连接...</div>
    </div>
    <script>
      var RETRY_INTERVAL = 5;
      var countdown = 0;
      var checking = false;

      function checkHealth() {
        checking = true;
        document.getElementById('status').textContent = '正在检查连接...';
        fetch('/api/v1/health', { signal: AbortSignal.timeout(5000) })
          .then(function(res) {
            if (res.ok) {
              window.location.href = '/';
            } else {
              checking = false;
              countdown = RETRY_INTERVAL;
            }
          })
          .catch(function() {
            checking = false;
            countdown = RETRY_INTERVAL;
          });
      }

      function tick() {
        if (checking) return;
        if (countdown <= 0) {
          checkHealth();
          return;
        }
        document.getElementById('status').textContent = countdown + 's 后自动重试连接';
        countdown--;
      }

      checkHealth();
      setInterval(tick, 1000);
    </script>
  </body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.put(
        MAINTENANCE_URL,
        new Response(MAINTENANCE_HTML, {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // 仅拦截导航请求（页面跳转/刷新）
  if (event.request.mode !== 'navigate') return;

  event.respondWith(
    fetch(event.request).catch(() =>
      caches.open(CACHE_NAME).then((cache) => cache.match(MAINTENANCE_URL))
    )
  );
});