import { useEffect } from 'react';
import { Outlet, Link } from 'react-router-dom';
import { useAuthStore } from '@/store/auth';
import { useReLoginStore } from '@/store/relogin';
import { useLoginModalStore } from '@/store/loginModal';
import { useTaskStore } from '@/store/task';
import { useCourseListStore } from '@/store/courseListData';
import { listActiveTasks, getTask } from '@/api/tasks';
import TaskBadge from '@/components/TaskBadge';
import ReLoginModal from '@/components/ReLoginModal';
import LoginModal from '@/components/LoginModal';
import { useTheme } from '@/hooks/useTheme';
import FeedbackModal from '@/components/FeedbackModal';

export default function Layout() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const { theme, toggle } = useTheme();
  const isDark = theme === 'dark';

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
          <Link to="/" className="text-sm text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors">主页</Link>
        </div>
        <nav className="flex items-center gap-6 text-sm">
          {user?.role === 'admin' && (
            <Link to="/admin/auth" className="text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors">授权管理</Link>
          )}

          <TaskBadge />
          <FeedbackModal />
          {user ? (
            <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-gray-200 dark:bg-gray-700">
              <span className="text-gray-600 dark:text-gray-300">{user.user_id}</span>
              <span className="text-gray-300 dark:text-gray-600">|</span>
              <button onClick={handleLogout} className="text-gray-400 dark:text-gray-500 hover:text-danger-600 dark:hover:text-danger-500 transition-colors">退出</button>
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
        <span>AI 生成内容仅供参考 · v1.2.1</span>
        <button
          onClick={toggle}
          title={isDark ? '切换到浅色模式' : '切换到深色模式'}
          aria-label={isDark ? '切换到浅色模式' : '切换到深色模式'}
          className="absolute right-3 text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
        >
          {isDark ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
            </svg>
          )}
        </button>
      </footer>
      {!user && <LoginModal />}
      {user && <ReLoginModal />}
    </div>
  );
}