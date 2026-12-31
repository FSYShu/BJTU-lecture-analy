import { useState, useEffect } from 'react';
import { client } from '@/api/client';
import { syncCourses } from '@/api/courses';
import { useAuthStore } from '@/store/auth';
import { useLoginModalStore } from '@/store/loginModal';
import { useReLoginStore } from '@/store/relogin';
import { useCourseListStore } from '@/store/courseListData';
import { toast } from '@/store/toast';
import type { User } from '@/types';
import { CloseIcon } from '@/components/Icons';
import QrCodeLogin from './QrCodeLogin';

interface SsoLoginOut {
  user_id: number;
  access_token: string;
  refresh_token: string;
  user: User;
}

interface AdminLoginOut {
  access_token: string;
  refresh_token: string;
  user: User;
}

interface LoginModalProps {
  variant?: 'login' | 'relogin';
}

export default function LoginModal({ variant = 'login' }: LoginModalProps) {
  const loginVisible = useLoginModalStore((s) => s.visible);
  const loginMode = useLoginModalStore((s) => s.mode);
  const loginTab = useLoginModalStore((s) => s.loginTab);
  const setLoginTab = useLoginModalStore((s) => s.setLoginTab);
  const reloginVisible = useReLoginStore((s) => s.visible);
  const drainRetries = useReLoginStore((s) => s.drainRetries);
  const dismiss = useReLoginStore((s) => s.dismiss);
  const setAuth = useAuthStore((s) => s.setAuth);
  const user = useAuthStore((s) => s.user);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [qrMessage, setQrMessage] = useState<{ text: string; type: 'error' | 'success' } | null>(null);

  const visible = variant === 'login' ? loginVisible : reloginVisible;
  const isAdmin = variant === 'login' ? loginMode === 'admin' : user?.role === 'admin';

  useEffect(() => {
    if (variant === 'relogin' && visible && user) {
      setUsername(user.user_id);
    }
  }, [variant, visible, user]);

  if (!visible) return null;


  const submit = async () => {
    if (submitting || !username || !password) return;
    setSubmitting(true);
    setError('');
    try {
      if (isAdmin) {
        const { data } = await client.post<AdminLoginOut>('/auth/login', {
          username,
          password,
        });
        setAuth(data.user, data.access_token, data.refresh_token);
      } else {
        const { data } = await client.post<SsoLoginOut>('/platform/sso-login', {
          username,
          password,
        });
        setAuth(data.user, data.access_token, data.refresh_token);
      }
      if (variant === 'login') {
        sessionStorage.removeItem('coursesSynced');
        toast.success('登录成功');
        useLoginModalStore.getState().hide();
        // 触发课程平台同步（非主页登录时 CourseList 未挂载，需在此主动同步）
        if (!isAdmin) {
          syncCourses(true)
            .then(() => {
              sessionStorage.setItem('coursesSynced', '1');
              useCourseListStore.getState().refresh();
            })
            .catch(() => {
              useCourseListStore.getState().load();
            });
        }
      } else {
        toast.success('重新登录成功');
        drainRetries();
      }
      setPassword('');
      setUsername('');
    } catch (e: any) {
      const status = e.response?.status;
      const msg = e.response?.data?.message || e.response?.data?.detail;
      if (!e.response || status === 500 || status === 502 || status === 503) {
        setError('服务暂时不可用，请稍后重试');
      } else if (status === 401 || status === 403) {
        setError(msg || '账号或密码错误');
      } else {
        setError(msg || '登录失败，请检查账号密码');
      }
      setPassword('');
    } finally {
      setSubmitting(false);
    }
  };

  const title =
    variant === 'login'
      ? isAdmin
        ? '交课析管理后台'
        : '统一身份认证'
      : isAdmin
        ? '管理员登录已过期'
        : '课程平台登录已过期';

  const subtitle = isAdmin ? '管理员登录' : '';

  const usernamePlaceholder = isAdmin ? '账号' : '学号 / 教工号';

  const buttonText = variant === 'login' ? '登录' : '重新登录';

  const footerText =
    variant === 'login'
      ? isAdmin
        ? '请联系管理员获取账号'
        : loginTab === 'qrcode'
          ? '点击二维码刷新'
          : '本站不会保存您的密码'
      : isAdmin
        ? '请重新登录以继续使用'
        : '不重新登录仅影响课程同步，已有内容不受影响';

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/10 backdrop-blur-sm">
      <div className="relative max-w-sm w-full mx-4">
        {!isAdmin && loginTab === 'password' && (
          <div className="absolute bottom-full left-0 right-0 mb-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/40 px-3 py-2 text-xs text-amber-800 dark:text-amber-300 leading-relaxed shadow-lg">
            ⚠ 2027年1月5日起账号密码登录统一身份认证需要短信验证码，适配需要时间，届时请先使用扫码登录
          </div>
        )}
        <div className="bg-gray-25 dark:bg-gray-800 rounded-xl shadow-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="w-5" />
          <h3 className="text-lg font-bold text-center">{title}</h3>
          {variant === 'relogin' && !isAdmin ? (
            <button
              className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
              onClick={dismiss}
              aria-label="关闭"
            >
              <CloseIcon size={20} />
            </button>
          ) : (
            <div className="w-5" />
          )}
        </div>
        {!isAdmin ? (
          <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-700 rounded-lg p-1 -mt-2">
            <button
              className={`flex-1 py-1.5 text-sm font-medium rounded-md transition-all ${
                loginTab === 'password'
                  ? 'bg-white dark:bg-gray-600 text-primary-600 dark:text-primary-400 shadow-sm'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
              onClick={() => setLoginTab('password')}
            >
              账号密码登录
            </button>
            <button
              className={`flex-1 py-1.5 text-sm font-medium rounded-md transition-all ${
                loginTab === 'qrcode'
                  ? 'bg-white dark:bg-gray-600 text-primary-600 dark:text-primary-400 shadow-sm'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
              onClick={() => setLoginTab('qrcode')}
            >
              扫码登录
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-700 rounded-lg p-1 -mt-2">
            <div className="flex-1 py-1.5 text-sm font-medium rounded-md bg-white dark:bg-gray-600 text-primary-600 dark:text-primary-400 shadow-sm text-center">
              {subtitle}
            </div>
          </div>
        )}

        <div className="min-h-[11rem] flex flex-col justify-center space-y-4">
          {!isAdmin && loginTab === 'qrcode' ? (
            <QrCodeLogin variant={variant} onMessage={setQrMessage} />
          ) : (
            <>

              <div className="space-y-2">
                <input
                  className="w-full border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 rounded-md px-3 py-2 focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none"
                  placeholder={usernamePlaceholder}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && submit()}
                  autoFocus
                />
                <input
                  className="w-full border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 rounded-md px-3 py-2 focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none"
                  type="password"
                  placeholder="密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && submit()}
                />
              </div>

              <button
                className={`w-full bg-primary-600 text-white rounded-md py-2.5 font-medium hover:bg-primary-700 transition-colors disabled:opacity-50 ${submitting ? 'animate-pulse' : ''}`}
                disabled={submitting || !username || !password}
                onClick={submit}
              >
                {submitting ? '正在登录...' : buttonText}
              </button>
            </>
          )}
        </div>
        <p className={`text-xs text-center ${
          (!isAdmin && loginTab === 'qrcode')
            ? (qrMessage?.type === 'error' ? 'text-danger-600 dark:text-danger-500'
              : qrMessage?.type === 'success' ? 'text-green-600 dark:text-green-400'
              : 'text-gray-400 dark:text-gray-500')
            : (error ? 'text-danger-600 dark:text-danger-500' : 'text-gray-400 dark:text-gray-500')
        }`}>
          {(!isAdmin && loginTab === 'qrcode') ? (qrMessage?.text || footerText) : (error || footerText)}
        </p>
      </div>
      </div>
    </div>
  );
}