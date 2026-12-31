import axios from 'axios';
import { useReLoginStore } from '@/store/relogin';
import { useLoginModalStore } from '@/store/loginModal';

declare module 'axios' {
  interface AxiosRequestConfig {
    __skipRelogin?: boolean;
    __reloginRetried?: boolean;
    __retried?: boolean;
  }
}

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export const client = axios.create({ baseURL: API_BASE_URL, timeout: 30000 });

// === Token 自动刷新 ===
const REFRESH_THRESHOLD_SEC = 30 * 60; // 距过期不足 30 分钟时刷新
let _refreshing: Promise<string | null> | null = null;

function decodeJwtExp(token: string): number | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

function shouldRefreshToken(token: string): boolean {
  const exp = decodeJwtExp(token);
  if (!exp) return false;
  const now = Math.floor(Date.now() / 1000);
  return exp - now < REFRESH_THRESHOLD_SEC;
}

async function refreshToken(): Promise<string | null> {
  if (_refreshing) return _refreshing;
  const currentRefreshToken = localStorage.getItem('refreshToken');
  if (!currentRefreshToken) return null;
  _refreshing = (async () => {
    try {
      const res = await axios.post(
        `${API_BASE_URL}/auth/refresh`,
        { refresh_token: currentRefreshToken },
        { timeout: 10000 },
      );
      const newToken = res.data.access_token;
      const newRefreshToken = res.data.refresh_token;
      localStorage.setItem('token', newToken);
      localStorage.setItem('refreshToken', newRefreshToken);
      return newToken;
    } catch {
      return null;
    } finally {
      _refreshing = null;
    }
  })();
  return _refreshing;
}

// 网络错误时先验证后端是否真的不可达，避免偶发波动误触发维护页面
let _healthCheckInProgress = false;

async function _checkHealthOnce(): Promise<boolean> {
  try {
    const res = await fetch('/api/v1/health', { signal: AbortSignal.timeout(10000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function _verifyBackendDown(): Promise<boolean> {
  if (_healthCheckInProgress) return false;
  _healthCheckInProgress = true;
  try {
    // 连续两次检查都失败才判定后端不可达，避免偶发波动误触发维护页
    if (await _checkHealthOnce()) return false;
    await new Promise((r) => setTimeout(r, 1000));
    return !(await _checkHealthOnce());
  } finally {
    _healthCheckInProgress = false;
  }
}

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

client.interceptors.request.use(async (config) => {
  const token = localStorage.getItem('token');
  if (!token) {
    const url = config.url || '';
    if (url.includes('/captcha') || url.includes('/sso-login') || url.includes('/sso-qrcode') || url.includes('/login')) {
      return config;
    }
    // token 不存在时弹出登录弹窗，避免页面静默卡加载
    useLoginModalStore.getState().show();
    return Promise.reject(new axios.Cancel('not logged in'));
  }
  // token 快过期时自动刷新（排除 refresh 端点自身，避免循环）
  if (shouldRefreshToken(token) && !(config.url || '').includes('/auth/refresh')) {
    const newToken = await refreshToken();
    if (newToken) {
      config.headers.Authorization = `Bearer ${newToken}`;
      return config;
    }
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

    if (code === 'COOKIES_EXPIRED' && !err.config.__reloginRetried && !err.config.__skipRelogin) {
      err.config.__reloginRetried = true;
      const store = useReLoginStore.getState();
      store.show();
      return new Promise((resolve, reject) => {
        store.enqueueRetry(
          async () => {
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
          },
          () => resolve(undefined as never), // dismiss 时静默放弃重试
        );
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
          store.enqueueRetry(
            async () => {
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
            },
            () => resolve(undefined as never),

          );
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

      // 401 时先尝试刷新 token（可能只是 token 过期但会话仍有效）
      const newToken = await refreshToken();
      if (newToken) {
        err.config.headers.Authorization = `Bearer ${newToken}`;
        try {
          const res = await client.request(err.config);
          return res;
        } catch {
          // 刷新后重试仍失败，继续弹重新登录
        }
      }

      localStorage.removeItem('token');

      const store = useReLoginStore.getState();
      store.show();
      return new Promise((resolve, reject) => {
        store.enqueueRetry(
          async () => {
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
          },
          () => resolve(undefined as never),

        );
      });
    }
    return Promise.reject(err);
  },
);

export { authHeaders };
