import { useEffect, useState } from 'react';
import { Outlet, Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/store/auth';
import { useReLoginStore } from '@/store/relogin';
import { useLoginModalStore } from '@/store/loginModal';
import { useTaskStore } from '@/store/task';
import { useCourseListStore } from '@/store/courseListData';
import { listActiveTasks, getTask } from '@/api/tasks';

import TaskBadge from '@/components/TaskBadge';
import ReLoginModal from '@/components/ReLoginModal';
import LoginModal from '@/components/LoginModal';
import ApiKeyModal from '@/components/ApiKeyModal';
import { useTheme } from '@/hooks/useTheme';
import FeedbackModal from '@/components/FeedbackModal';

export default function Layout() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const { theme, toggle, setTheme } = useTheme();
  const navigate = useNavigate();
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);

  // 启动时健康检查：后端不可达则跳转维护页面（连续 3 次失败才判定不可达）
  useEffect(() => {
    let attempts = 0;
    const maxAttempts = 3;
    const check = () => {
      fetch('/api/v1/health', { signal: AbortSignal.timeout(5000) })
        .then((res) => {
          if (!res.ok) throw new Error('health check failed');
        })
        .catch(() => {
          attempts += 1;
          if (attempts >= maxAttempts) {
            navigate('/maintenance', { replace: true });
          } else {
            setTimeout(check, 2000);
          }
        });
    };
    check();
  }, [navigate]);


  // 未登录时自动弹出登录弹窗
  useEffect(() => {
    if (!user) {
      useLoginModalStore.getState().show();
    } else {
      useLoginModalStore.getState().hide();
    }
  }, [user]);

  const handleLogout = () => {
    useReLoginStore.getState().hide();
    useReLoginStore.setState({ pendingRequests: [] });
    logout();
  };

  useEffect(() => {
    const handleVisible = () => {
      if (document.visibilityState !== 'visible') return;
      setTimeout(() => {
        listActiveTasks().then((tasks) => useTaskStore.getState().setActiveTasks(tasks)).catch(() => {});
        const currentTask = useTaskStore.getState().task;
        if (currentTask?.id) {
          getTask(currentTask.id).then((task) => useTaskStore.getState().setTask(task)).catch(() => {});
        }
        useCourseListStore.getState().refresh();
      }, 1500);
    };
    document.addEventListener('visibilitychange', handleVisible);
    return () => document.removeEventListener('visibilitychange', handleVisible);
  }, []);

  return (
    <div className="h-screen overflow-hidden flex flex-col bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 transition-colors">
      <header className="h-14 border-b border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 sticky top-0 z-[300] flex items-center justify-between px-6">
        <div className="flex items-center gap-6">
          <Link to="/" className="text-lg font-bold text-gray-800 dark:text-gray-100">交大课录智析</Link>
          <Link to="/" className="text-sm text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors flex items-center gap-1">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 10L12 3L21 10V21a2 2 0 0 1-2 2H15V14H9V23H5a2 2 0 0 1-2-2Z" />
            </svg>
            主页
          </Link>
        </div>
        <nav className="flex items-center gap-3 text-sm">
          {user?.role === 'admin' && (
            <Link to="/admin/auth" className="text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors">授权管理</Link>
          )}

          <FeedbackModal />
          <div className="w-px h-5 bg-gray-200 dark:bg-gray-600" />
          <TaskBadge />
          {user ? (
            <div className="group relative flex items-center gap-2 px-3 py-1 rounded-lg bg-gray-200 dark:bg-gray-700">
              <span className="text-gray-600 dark:text-gray-300">{user.user_id}</span>
              <span className="text-gray-300 dark:text-gray-600">|</span>
              <button onClick={handleLogout} className="text-gray-400 dark:text-gray-500 hover:text-danger-600 dark:hover:text-danger-500 transition-colors">退出</button>
              <div className="hidden group-hover:flex absolute top-full right-0 pt-1 z-[400]">
                <div className="flex flex-col rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-xl overflow-hidden">
                  <button
                    onClick={() => setShowApiKeyModal(true)}
                    className="flex items-center gap-2.5 px-4 py-2 text-sm whitespace-nowrap text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50 transition-colors"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                    </svg>
                    自定义 API 密钥
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <button
              onClick={() => useLoginModalStore.getState().show()}
              className="px-3 py-1 rounded-lg bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
            >
              登录
            </button>
          )}
        </nav>
      </header>
      <main className="flex-1 overflow-hidden">
        <Outlet />
      </main>
      <footer className="h-10 border-t border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 flex items-center justify-center relative text-xs text-gray-400 dark:text-gray-500 z-[300]">
        <span>AI 生成内容仅供参考 · v1.3.2</span>
        <div className="group absolute right-3">
          <button
            onClick={toggle}
            title="界面显示"
            aria-label="界面显示"
            className="p-2 -m-2 text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 3 A9 9 0 0 1 12 21 Z" fill="currentColor" stroke="none" />
            </svg>
          </button>
          <div className="hidden group-hover:flex absolute bottom-full right-0 mb-1 flex-col rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-xl overflow-hidden z-[400]">
            <button
              onClick={() => setTheme('light')}
              className={`flex items-center gap-2.5 px-4 py-2 text-sm whitespace-nowrap transition-colors ${
                theme === 'light' ? 'text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/20' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50'
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
              浅色模式
            </button>
            <button
              onClick={() => setTheme('dark')}
              className={`flex items-center gap-2.5 px-4 py-2 text-sm whitespace-nowrap transition-colors ${
                theme === 'dark' ? 'text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/20' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50'
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
              </svg>
              深色模式
            </button>
            <button
              onClick={() => setTheme('system')}
              className={`flex items-center gap-2.5 px-4 py-2 text-sm whitespace-nowrap transition-colors ${
                theme === 'system' ? 'text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-900/20' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50'
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="3" width="20" height="14" rx="2" />
                <path d="M8 21h8M12 17v4" />
              </svg>
              跟随系统
            </button>
          </div>
        </div>
      </footer>
      {!user && <LoginModal />}
      {user && <ReLoginModal />}
      {user && <ApiKeyModal open={showApiKeyModal} onClose={() => setShowApiKeyModal(false)} />}
    </div>
  );
}