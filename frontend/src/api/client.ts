import axios from 'axios';
import { useReLoginStore } from '@/store/relogin';
import { useLoginModalStore } from '@/store/loginModal';

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export const client = axios.create({ baseURL: API_BASE_URL, timeout: 30000 });

// 网络错误时先验证后端是否真的不可达，避免偶发波动误触发维护页面
let _healthCheckInProgress = false;

async function _verifyBackendDown(): Promise<boolean> {
  if (_healthCheckInProgress) return false;
  _healthCheckInProgress = true;
  try {
    const res = await fetch('/api/v1/health', { signal: AbortSignal.timeout(5000) });
    return !res.ok;
  } catch {
    return true;
  } finally {
    _healthCheckInProgress = false;
  }
}

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

client.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (!token) {
    const url = config.url || '';
    if (url.includes('/captcha') || url.includes('/sso-login') || url.includes('/login')) {
      return config;
    }
    // token 不存在时弹出登录弹窗，避免页面静默卡加载
    useLoginModalStore.getState().show();
    return Promise.reject(new axios.Cancel('not logged in'));
  }
  config.headers.Authorization = `Bearer ${token}`;
  return config;
});

client.interceptors.response.use(
  (r) => r,
  async (err) => {
    // 网络错误或网关错误(502/503)时先验证后端是否真的不可达，避免偶发波动误触发维护页面
    const isGatewayError = err.response?.status === 502 || err.response?.status === 503;
    if (
      (err.code === 'ERR_NETWORK' || isGatewayError) &&
      !(err instanceof axios.Cancel) &&
      !window.location.pathname.startsWith('/maintenance')
    ) {
      const isDown = await _verifyBackendDown();
      if (isDown) {
        window.location.href = '/maintenance';
      }
      return Promise.reject(err);
    }

    const code = err.response?.data?.code;

    if (code === 'COOKIES_EXPIRED' && !err.config.__reloginRetried) {
      err.config.__reloginRetried = true;
      const store = useReLoginStore.getState();
      store.show();
      return new Promise((resolve, reject) => {
        store.enqueueRetry(async () => {
          try {
            const newToken = localStorage.getItem('token');
            if (newToken) {
              err.config.headers.Authorization = `Bearer ${newToken}`;
            }
            const res = await client.request(err.config);
            resolve(res);
          } catch (retryErr) {
            reject(retryErr);
          }
        });
      });
    }

    if (err.response?.status === 404 && !err.config.__retried) {
      const msg = err.response?.data?.detail || err.response?.data?.message || '';
      // 只有认证失效导致的 404 才清除 token 并弹重新登录；
      // 业务级 404（任务不存在、资源未找到等）不应登出用户。
      if (msg.includes('认证') || msg.includes('token') || msg.includes('登录')) {
        err.config.__retried = true;
        localStorage.removeItem('token');
        localStorage.removeItem('user');

        const store = useReLoginStore.getState();
        store.show();
        return new Promise((resolve, reject) => {
          store.enqueueRetry(async () => {
            try {
              const newToken = localStorage.getItem('token');
              if (newToken) {
                err.config.headers.Authorization = `Bearer ${newToken}`;
              }
              const res = await client.request(err.config);
              resolve(res);
            } catch (retryErr) {
              reject(retryErr);
            }
          });
        });
      }
    }

    if (err.response?.status === 401 && !err.config.__retried && code !== 'COOKIES_EXPIRED') {
      // 登录端点的 401 是密码错误，不应触发重新登录机制，否则 Promise 永远 pending 导致卡死
      const reqUrl = err.config?.url || '';
      if (reqUrl.includes('/login') || reqUrl.includes('/sso-login')) {
        return Promise.reject(err);
      }
      err.config.__retried = true;
      localStorage.removeItem('token');

      const store = useReLoginStore.getState();
      store.show();
      return new Promise((resolve, reject) => {
        store.enqueueRetry(async () => {
          try {
            const newToken = localStorage.getItem('token');
            if (newToken) {
              err.config.headers.Authorization = `Bearer ${newToken}`;
            }
            const res = await client.request(err.config);
            resolve(res);
          } catch (retryErr) {
            reject(retryErr);
          }
        });
      });
    }
    return Promise.reject(err);
  },
);

export { authHeaders };
