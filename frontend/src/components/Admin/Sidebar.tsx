import { useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useIsNarrowScreen } from '@/hooks/useIsNarrowScreen';

const NAV_ITEMS = [
  {
    path: '/admin/users',
    label: '用户管理',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    ),
  },
  {
    path: '/admin/tasks',
    label: '任务监控',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <path d="M9 4V2h6v2" />
        <path d="M9 12l2 2 4-4" />
      </svg>
    ),
  },
  {
    path: '/admin/auth',
    label: '课程授权',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
        <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
        <path d="M8 7h8" />
        <path d="M20 5l3 1v4l-3 1" />
      </svg>
    ),
  },
  {
    path: '/admin/aigc',
    label: 'AIGC 管理',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />
        <path d="M5 3v4" />
        <path d="M3 5h4" />
        <path d="M19 17v4" />
        <path d="M17 19h4" />
      </svg>
    ),
  },
  {

    path: '/admin/storage',
    label: '存储管理',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <ellipse cx="12" cy="5" rx="9" ry="3" />
        <path d="M3 5v14a9 3 0 0 0 18 0V5" />
        <path d="M3 12a9 3 0 0 0 18 0" />
      </svg>
    ),
  },
  {
    path: '/admin/ops',
    label: '网站运营',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <path d="M2 12h20" />
        <path d="M12 2a15 15 0 0 1 0 20a15 15 0 0 1 0-20" />
      </svg>
    ),
  },
];

interface AdminSidebarProps {
  expanded: boolean;
  onExpandedChange: (v: boolean) => void;
}

export default function AdminSidebar({ expanded, onExpandedChange }: AdminSidebarProps) {
  const isNarrow = useIsNarrowScreen();
  const [justCollapsed, setJustCollapsed] = useState(false);

  const handleCollapse = () => {
    onExpandedChange(false);
    setJustCollapsed(true);
    setTimeout(() => setJustCollapsed(false), 400);
  };

  return (
    <>
      {isNarrow && expanded && (
        <div
          className="fixed inset-0 bg-black/30 z-10"
          onClick={handleCollapse}
        />
      )}
      <div
        className={`absolute top-0 left-0 h-full transition-transform duration-300 z-20 ${isNarrow ? 'w-[18rem]' : 'w-[21rem]'}`}
        style={{ transform: expanded ? 'translateX(0)' : 'translateX(-100%)' }}
      >
      <div className="h-full flex flex-col border-r border-gray-200 dark:border-gray-700/50 bg-accent-50 dark:bg-gray-825">
        <div className="h-full flex flex-col">
          {isNarrow && (
            <>
              <div className="px-4 py-3">
                <Link to="/admin/auth" className="flex items-center gap-2 text-primary-600 dark:text-primary-400">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="7" height="9" rx="1" />
                    <rect x="14" y="3" width="7" height="5" rx="1" />
                    <rect x="14" y="12" width="7" height="9" rx="1" />
                    <rect x="3" y="16" width="7" height="5" rx="1" />
                  </svg>
                  <span className="text-base font-medium">管理后台</span>
                </Link>
              </div>
              <div className="border-b border-gray-200 dark:border-gray-700/50 mx-4" />
            </>
          )}
          <div className="flex-1 overflow-y-auto px-3 pt-3 pb-3 sidebar-scroll overlay-scroll">
            <nav className="space-y-1">
              {NAV_ITEMS.map((item) => (
                <div key={item.path}>
                  <NavLink
                    to={item.path}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all ${
                        isActive
                          ? 'bg-primary-50 dark:bg-primary-900/30'
                          : 'hover:bg-gray-25 dark:hover:bg-gray-700/40'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <span className={isActive ? 'text-primary-500 dark:text-primary-400' : 'text-gray-400 dark:text-gray-500'}>
                          {item.icon}
                        </span>
                        <span className={`text-base ${isActive ? 'text-primary-700 dark:text-primary-300 font-medium' : 'text-gray-700 dark:text-gray-300'}`}>
                          {item.label}
                        </span>
                      </>
                    )}
                  </NavLink>

                </div>
              ))}
            </nav>
          </div>
        </div>
      </div>

      {!expanded && !isNarrow && (
        <div
          className="absolute left-full top-0 bottom-0 w-12 z-10"
          onMouseEnter={() => { if (!justCollapsed) onExpandedChange(true); }}
        />
      )}
      <button
        onClick={expanded ? handleCollapse : () => onExpandedChange(true)}
        className="absolute left-full top-1/2 -translate-y-1/2 group z-20"
        title={expanded ? '收起管理菜单' : '展开管理菜单'}
      >
        <svg width="24" height="128" viewBox="0 0 24 128" fill="none">
          <path
            d="M0,0 A102,102 0 0 1 0,128 Z"
            className="fill-primary-50 dark:fill-primary-900/30 group-hover:fill-primary-100 dark:group-hover:fill-primary-900/50 transition-colors"
          />
          <path
            d="M0,0 A102,102 0 0 1 0,128"
            className="stroke-primary-200 dark:stroke-primary-700"
            strokeWidth="1" fill="none"
          />
          <path
            d="M0,-6 L6,0 L0,6"
            transform={expanded ? 'translate(11,64) scale(-1,1)' : 'translate(5,64)'}
            className="stroke-primary-600 dark:stroke-primary-400"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none"
          />
        </svg>
      </button>
    </div>
    </>
  );
}