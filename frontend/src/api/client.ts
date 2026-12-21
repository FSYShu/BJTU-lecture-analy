import axios from 'axios';
import { useReLoginStore } from '@/store/relogin';

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export const client = axios.create({ baseURL: API_BASE_URL, timeout: 30000 });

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
    return Promise.reject(new axios.Cancel('not logged in'));
  }
  config.headers.Authorization = `Bearer ${token}`;
  return config;
});

client.interceptors.response.use(
  (r) => r,
  async (err) => {
    // 后端不可达（无 HTTP 响应）且不在维护页面时，跳转维护页面
    if (
      !err.response &&
      !(err instanceof axios.Cancel) &&
      !window.location.pathname.startsWith('/maintenance')
    ) {
      window.location.href = '/maintenance';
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
