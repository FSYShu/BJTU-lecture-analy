import { useEffect, useState } from 'react';
import { Outlet, Navigate } from 'react-router-dom';
import Sidebar from '@/components/Admin/Sidebar';
import { useIsNarrowScreen } from '@/hooks/useIsNarrowScreen';
import { useAuthStore } from '@/store/auth';

export default function AdminLayout() {
  const user = useAuthStore((s) => s.user);
  const isNarrow = useIsNarrowScreen();
  const [sidebarExpanded, setSidebarExpanded] = useState(true);

  useEffect(() => {
    if (isNarrow) setSidebarExpanded(false);
  }, [isNarrow]);

  if (!user) return null;
  if (user.role !== 'admin') return <Navigate to="/" replace />;

  return (
    <div className="relative h-full overflow-hidden">
      <Sidebar
        expanded={sidebarExpanded}
        onExpandedChange={setSidebarExpanded}
      />
      <div
        className="h-full overflow-hidden p-6 transition-[margin-left] duration-300 flex flex-col"
        style={{ marginLeft: isNarrow ? '0' : (sidebarExpanded ? '21rem' : '0') }}
      >
        <div className="flex-1 min-h-0 flex flex-col">
          <Outlet />
        </div>
      </div>

    </div>
  );
}