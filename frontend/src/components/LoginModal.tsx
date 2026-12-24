import { useState } from 'react';
import { client } from '@/api/client';
import { syncCourses } from '@/api/courses';
import { useAuthStore } from '@/store/auth';
import { useLoginModalStore } from '@/store/loginModal';
import { useCourseListStore } from '@/store/courseListData';
import { toast } from '@/store/toast';
import type { User } from '@/types';

interface SsoLoginOut {
  user_id: number;
  access_token: string;
  user: User;
}

export default function LoginModal() {
  const visible = useLoginModalStore((s) => s.visible);

  const setAuth = useAuthStore((s) => s.setAuth);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!visible) return null;

  const submit = async () => {
    if (submitting || !username || !password) return;
    setSubmitting(true);
    setError('');
    try {
      const { data } = await client.post<SsoLoginOut>('/platform/sso-login', {
        username,
        password,
      });
      setAuth(data.user, data.access_token);
      sessionStorage.removeItem('coursesSynced');
      toast.success('登录成功');
      useLoginModalStore.getState().hide();
      setPassword('');
      setUsername('');
      // 触发课程平台同步（非主页登录时 CourseList 未挂载，需在此主动同步）
      syncCourses()
        .then(() => {
          sessionStorage.setItem('coursesSynced', '1');
          useCourseListStore.getState().refresh();
        })
        .catch(() => {
          useCourseListStore.getState().load();
        });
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

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/10 backdrop-blur-sm">
      <div className="bg-gray-25 dark:bg-gray-800 rounded-xl shadow-2xl p-6 max-w-sm w-full mx-4 space-y-4">
        <h3 className="text-lg font-bold text-center">您好，请先登录</h3>
        <p className="text-sm text-gray-500 dark:text-gray-400 text-center -mt-2">
          北交大统一身份认证
        </p>

        <div className="space-y-2">
          <input
            className="w-full border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 rounded-md px-3 py-2 focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none"
            placeholder="学号 / 教工号"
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

        {error && <div className="text-sm text-danger-600 dark:text-danger-500">{error}</div>}

        <button
          className={`w-full bg-primary-600 text-white rounded-md py-2.5 font-medium hover:bg-primary-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${submitting ? 'animate-pulse' : ''}`}
          disabled={submitting || !username || !password}
          onClick={submit}
        >
          {submitting ? '正在登录...' : '登录'}
        </button>
        <p className="text-xs text-gray-400 dark:text-gray-500 text-center">本站不会保存您的密码</p>
      </div>
    </div>
  );
}