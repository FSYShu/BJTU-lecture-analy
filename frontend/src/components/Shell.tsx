import { useEffect, useState, useRef } from 'react';
import { Outlet, Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/store/auth';
import { useReLoginStore } from '@/store/relogin';
import { useLoginModalStore } from '@/store/loginModal';
import { useTaskStore } from '@/store/task';
import { useCourseListStore } from '@/store/courseListData';
import { useNowPlayingStore } from '@/store/nowPlaying';
import { useHoverSupported } from '@/hooks/useHoverSupported';
import { listActiveTasks, getTask } from '@/api/tasks';

import TaskProgress from '@/components/TaskProgress';

import LoginModal from '@/components/Modal/LoginModal';
import { useTheme } from '@/hooks/useTheme';
import { useIsNarrowScreen } from '@/hooks/useIsNarrowScreen';
import FeedbackModal from '@/components/Modal/FeedbackModal';
import ApiKeyModal from '@/components/Modal/ApiKeyModal';
import GlobalPlayer from '@/components/GlobalPlayer';

export default function Shell() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const { theme, toggle, setTheme } = useTheme();
  const isNarrow = useIsNarrowScreen();
  const isTitleShort = useIsNarrowScreen(440);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const canHover = useHoverSupported();
  const loginMode = useLoginModalStore((s) => s.mode);
  const navigate = useNavigate();
  const location = useLocation();
  const nowPlaying = useNowPlayingStore();
  const isHomePage = location.pathname === '/';
  const isPlayingPage = location.pathname.startsWith('/courses/');

  // 根据路由动态设置浏览器标签页标题
  useEffect(() => {
    const path = location.pathname;
    if (path.startsWith('/courses/')) return; // Replay 组件自行设置动态标题
    const ADMIN_TITLES: Record<string, string> = {
      '/admin/auth': '课程授权',
      '/admin/aigc': 'AIGC 管理',
      '/admin/storage': '存储管理',
      '/admin/users': '用户管理',
      '/admin/tasks': '任务监控',
      '/admin/ops': '网站运营',
    };
    const sub = ADMIN_TITLES[path];
    document.title = sub ? `${sub} - 交大课录智析` : '主页 - 交大课录智析';
  }, [location.pathname]);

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
    navigate('/');
    logout();
  };

  // 点击空白处关闭主题菜单（捕获阶段阻止底部元素响应点击）
  useEffect(() => {
    if (!themeMenuOpen) return;
    const onClickCapture = (e: MouseEvent) => {
      if (themeMenuRef.current && !themeMenuRef.current.contains(e.target as Node)) {
        e.stopPropagation();
        e.preventDefault();
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, [themeMenuOpen]);

  // 点击空白处关闭用户菜单（捕获阶段阻止底部元素响应点击）
  useEffect(() => {
    if (!userMenuOpen) return;
    const onClickCapture = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        e.stopPropagation();
        e.preventDefault();
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, [userMenuOpen]);

  useEffect(() => {
    const handleVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const role = useAuthStore.getState().user?.role;
      if (role === 'admin') return;
      setTimeout(() => {
        listActiveTasks().then((tasks) => useTaskStore.getState().setActiveTasks(tasks)).catch(() => {});
        const currentTask = useTaskStore.getState().task;
        if (currentTask?.id) {
          getTask(currentTask.id).then((task) => useTaskStore.getState().setTask(task)).catch(() => {});
        }
        useCourseListStore.getState().refresh();
      }, 1500);
    };
    // visibilitychange：切换标签页/最小化恢复；window.focus：Alt+Tab 切回窗口
    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener('focus', handleVisible);
    return () => {
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener('focus', handleVisible);
    };
  }, []);

  // overlay 滚动条：隐藏原生滚动条，用 fixed 指示器代替（侧栏+页面级滚动）
  useEffect(() => {
    const indicator = document.createElement('div');
    indicator.className = 'overlay-scrollbar-indicator';
    document.body.appendChild(indicator);

    const hIndicator = document.createElement('div');
    hIndicator.className = 'overlay-scrollbar-indicator-h';
    document.body.appendChild(hIndicator);

    let timer: ReturnType<typeof setTimeout>;
    let hTimer: ReturnType<typeof setTimeout>;
    let currentTarget: HTMLElement | null = null;
    let isDragging = false;
    let isDraggingH = false;

    const update = (target: HTMLElement) => {
      const { scrollTop, scrollHeight, clientHeight } = target;
      if (scrollHeight <= clientHeight) {
        indicator.style.opacity = '0';
        return;
      }
      const rect = target.getBoundingClientRect();
      const inset = parseFloat(getComputedStyle(target).getPropertyValue('--scrollbar-inset')) || 0;
      const ratio = clientHeight / scrollHeight;
      const thumbHeight = Math.max(ratio * clientHeight, 20);
      const maxScroll = scrollHeight - clientHeight;
      const thumbTop = rect.top + (maxScroll > 0 ? (scrollTop / maxScroll) * (clientHeight - thumbHeight) : 0);
      const baseMargin = 2;
      const topMargin = baseMargin;
      const bottomMargin = Math.max(inset, baseMargin);
      indicator.style.height = `${Math.max(thumbHeight - topMargin - bottomMargin, 10)}px`;
      indicator.style.top = `${thumbTop + topMargin}px`;
      indicator.style.left = `${rect.right - indicator.offsetWidth - 2}px`;
    };

    const updateH = (target: HTMLElement) => {
      const { scrollLeft, scrollWidth, clientWidth } = target;
      if (scrollWidth <= clientWidth) {
        hIndicator.style.opacity = '0';
        return;
      }
      const rect = target.getBoundingClientRect();
      const rightInset = parseFloat(getComputedStyle(target).getPropertyValue('--scrollbar-inset-right')) || 0;
      const baseMargin = 2;
      const leftMargin = baseMargin;
      const rightMargin = Math.max(rightInset, baseMargin);
      const availWidth = clientWidth - leftMargin - rightMargin;
      const ratio = clientWidth / scrollWidth;
      const thumbWidth = Math.max(ratio * availWidth, 20);
      const maxScroll = scrollWidth - clientWidth;
      const thumbLeft = rect.left + leftMargin + (maxScroll > 0 ? (scrollLeft / maxScroll) * (availWidth - thumbWidth) : 0);
      hIndicator.style.width = `${Math.max(thumbWidth, 10)}px`;
      hIndicator.style.left = `${thumbLeft}px`;
      hIndicator.style.top = `${rect.bottom - hIndicator.offsetHeight - baseMargin}px`;
    };

    const onScroll = (e: Event) => {
      const target = e.target as HTMLElement;
      if (!(target instanceof HTMLElement)) return;
      if (!target.classList.contains('overlay-scroll')) return;
      currentTarget = target;

      // 弹窗内滚动时指示器 z-index 高于弹窗，普通滚动时低于弹窗
      const inModal = target.closest('.fixed.inset-0') !== null;
      const z = inModal ? '300' : '50';
      indicator.style.zIndex = z;
      hIndicator.style.zIndex = z;

      // 纵向指示器
      if (target.scrollHeight > target.clientHeight) {
        indicator.style.opacity = '1';
        update(target);
        if (!isDragging) {
          clearTimeout(timer);
          timer = setTimeout(() => { indicator.style.opacity = '0'; }, 500);
        }
      }

      // 横向指示器
      if (target.scrollWidth > target.clientWidth) {
        hIndicator.style.opacity = '1';
        updateH(target);
        if (!isDraggingH) {
          clearTimeout(hTimer);
          hTimer = setTimeout(() => { hIndicator.style.opacity = '0'; }, 500);
        }
      }
    };

    // 纵向指示器拖动
    const onVDragStart = (e: Event) => {
      if (!currentTarget) return;
      e.preventDefault();
      isDragging = true;
      const startY = e instanceof MouseEvent ? e.clientY : (e as TouchEvent).touches[0].clientY;
      const startScrollTop = currentTarget.scrollTop;
      const { scrollHeight, clientHeight } = currentTarget;
      const ratio = clientHeight / scrollHeight;
      const thumbHeight = Math.max(ratio * clientHeight, 20);
      const scrollRange = scrollHeight - clientHeight;
      const thumbRange = clientHeight - thumbHeight;

      const onMove = (e: Event) => {
        if (!currentTarget || thumbRange <= 0) return;
        e.preventDefault();
        const currentY = e instanceof MouseEvent ? e.clientY : (e as TouchEvent).touches[0].clientY;
        const deltaY = currentY - startY;
        currentTarget.scrollTop = Math.max(0, Math.min(startScrollTop + deltaY * scrollRange / thumbRange, scrollRange));
      };

      const onEnd = () => {
        isDragging = false;
        clearTimeout(timer);
        timer = setTimeout(() => { indicator.style.opacity = '0'; }, 500);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onEnd);
        document.removeEventListener('touchmove', onMove);
        document.removeEventListener('touchend', onEnd);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onEnd);
      document.addEventListener('touchmove', onMove, { passive: false });
      document.addEventListener('touchend', onEnd);
    };

    // 横向指示器拖动
    const onHDragStart = (e: Event) => {
      if (!currentTarget) return;
      e.preventDefault();
      isDraggingH = true;
      const startX = e instanceof MouseEvent ? e.clientX : (e as TouchEvent).touches[0].clientX;
      const startScrollLeft = currentTarget.scrollLeft;
      const { scrollWidth, clientWidth } = currentTarget;
      const ratio = clientWidth / scrollWidth;
      const thumbWidth = Math.max(ratio * clientWidth, 20);
      const scrollRange = scrollWidth - clientWidth;
      const thumbRange = clientWidth - thumbWidth;

      const onMove = (e: Event) => {
        if (!currentTarget || thumbRange <= 0) return;
        e.preventDefault();
        const currentX = e instanceof MouseEvent ? e.clientX : (e as TouchEvent).touches[0].clientX;
        const deltaX = currentX - startX;
        currentTarget.scrollLeft = Math.max(0, Math.min(startScrollLeft + deltaX * scrollRange / thumbRange, scrollRange));
      };

      const onEnd = () => {
        isDraggingH = false;
        clearTimeout(hTimer);
        hTimer = setTimeout(() => { hIndicator.style.opacity = '0'; }, 500);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onEnd);
        document.removeEventListener('touchmove', onMove);
        document.removeEventListener('touchend', onEnd);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onEnd);
      document.addEventListener('touchmove', onMove, { passive: false });
      document.addEventListener('touchend', onEnd);
    };

    indicator.addEventListener('mousedown', onVDragStart);
    indicator.addEventListener('touchstart', onVDragStart, { passive: false });
    hIndicator.addEventListener('mousedown', onHDragStart);
    hIndicator.addEventListener('touchstart', onHDragStart, { passive: false });

    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      indicator.removeEventListener('mousedown', onVDragStart);
      indicator.removeEventListener('touchstart', onVDragStart);
      hIndicator.removeEventListener('mousedown', onHDragStart);
      hIndicator.removeEventListener('touchstart', onHDragStart);
      clearTimeout(timer);
      clearTimeout(hTimer);
      indicator.remove();
      hIndicator.remove();
    };
  }, []);

  return (
    <div className="h-screen overflow-hidden flex flex-col bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 transition-colors">
      <header className="h-14 border-b border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 sticky top-0 z-[300] flex items-center justify-between px-6">
        <div className="flex items-center gap-6">
          <span className="text-lg font-bold text-gray-800 dark:text-gray-100">{isTitleShort ? '交课析' : '交大课录智析'}</span>
          {!isNarrow && (
            user?.role !== 'admin' ? (
              <>
                <Link to="/" className={`text-sm transition-colors flex items-center gap-1 ${isHomePage ? 'text-primary-600 dark:text-primary-400' : 'text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400'}`}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 10L12 3L21 10V21a2 2 0 0 1-2 2H15V14H9V23H5a2 2 0 0 1-2-2Z" />
                  </svg>
                  主页
                </Link>
                {nowPlaying.courseKey && (
                  <Link
                    to={`/courses/${nowPlaying.courseKey}${nowPlaying.replayId ? `?replay=${nowPlaying.replayId}` : ''}`}
                    className={`text-sm transition-colors flex items-center gap-1 max-w-[12rem] truncate ${isPlayingPage ? 'text-primary-600 dark:text-primary-400' : 'text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400'}`}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                    正在播放
                  </Link>
                )}
              </>
            ) : (
              <Link to="/admin/auth" className="text-sm text-gray-600 dark:text-gray-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors flex items-center gap-1">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="9" rx="1" />
                  <rect x="14" y="3" width="7" height="5" rx="1" />
                  <rect x="14" y="12" width="7" height="9" rx="1" />
                  <rect x="3" y="16" width="7" height="5" rx="1" />
                </svg>
                管理后台
              </Link>
            )
          )}
        </div>
        <nav className="flex items-center gap-3 text-sm">
          {user?.role !== 'admin' && (
            <>
              <FeedbackModal />
              <div className="w-px h-5 bg-gray-200 dark:bg-gray-600" />
              {user && <TaskProgress />}
            </>
          )}
          {user ? (
            <div
              ref={userMenuRef}
              className="relative flex items-center gap-2 px-3 py-1 rounded-lg bg-gray-200 dark:bg-gray-700"
              onMouseLeave={() => { if (canHover) setUserMenuOpen(false); }}
            >
              <button
                onClick={() => setUserMenuOpen((v) => !v)}
                onMouseEnter={() => { if (canHover) setUserMenuOpen(true); }}
                className="text-gray-600 dark:text-gray-300 transition-colors"
              >
                {user.user_id}
              </button>
              <span className="text-gray-300 dark:text-gray-600">|</span>
              <button onClick={handleLogout} className="text-gray-400 dark:text-gray-500 hover:text-danger-600 dark:hover:text-danger-500 transition-colors">退出</button>
              {userMenuOpen && (
                <div className={isNarrow ? 'fixed right-6 top-12 pt-1 z-[400]' : 'absolute right-0 top-full pt-1 z-[400]'}>
                  <div className="flex flex-col rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-xl overflow-hidden">
                    {user?.role !== 'admin' && (
                      <button
                        onClick={() => { setShowApiKeyModal(true); setUserMenuOpen(false); }}
                        className="flex items-center gap-2.5 px-4 py-2 text-sm whitespace-nowrap text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50 transition-colors"
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                        </svg>
                        自定义 API 密钥
                      </button>
                    )}
                  </div>
                </div>
              )}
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
        {!user && (
          <button
            onClick={() => {
              const store = useLoginModalStore.getState();
              if (store.mode === 'admin') store.setMode('sso');
              else store.show('admin');
            }}
            className="absolute app-footer-left text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
          >
            {loginMode === 'admin' ? '返回' : '管理员登录'}
          </button>
        )}
        <span>AI 生成内容仅供参考 · v1.3.4</span>
        <div
          ref={themeMenuRef}
          className="group absolute app-footer-right"
          onMouseEnter={() => { if (canHover) setThemeMenuOpen(true); }}
          onMouseLeave={() => { if (canHover) setThemeMenuOpen(false); }}
        >
          <button
            onClick={() => { if (!canHover) setThemeMenuOpen((v) => !v); else toggle(); }}
            title="界面显示"
            aria-label="界面显示"
            className={`p-2 -m-2 transition-colors ${themeMenuOpen ? 'text-primary-600 dark:text-primary-400' : 'text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400'}`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 3 A9 9 0 0 1 12 21 Z" fill="currentColor" stroke="none" />
            </svg>
          </button>
          <div className={`${themeMenuOpen ? 'block' : 'hidden'} absolute bottom-full right-0`}>
          <div className="mb-1 flex flex-col rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-xl overflow-hidden z-[400]">
            <button
              onClick={() => { setTheme('light'); setThemeMenuOpen(false); }}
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
              onClick={() => { setTheme('dark'); setThemeMenuOpen(false); }}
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
              onClick={() => { setTheme('system'); setThemeMenuOpen(false); }}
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
        </div>
      </footer>
      {!user && <LoginModal variant="login" />}
      {user && <LoginModal variant="relogin" />}
      {user && <ApiKeyModal open={showApiKeyModal} onClose={() => setShowApiKeyModal(false)} />}
      <GlobalPlayer />
    </div>
  );
}