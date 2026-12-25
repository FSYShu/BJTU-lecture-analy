import { Routes, Route, Navigate } from 'react-router-dom';
import Shell from './components/Shell';
import Home from './pages/Home';
import Replay from './pages/Course/Replay';
import Maintenance from './pages/Maintenance';
import AdminLayout from './components/Admin/Layout';
import PlaceholderPage from './pages/Admin/Placeholder';
import { useAuthStore } from './store/auth';

function HomeRoute() {
  const role = useAuthStore((s) => s.user?.role);
  if (role === 'admin') return <Navigate to="/admin/auth" replace />;
  return <Home />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/maintenance" element={<Maintenance />} />
      <Route element={<Shell />}>
        <Route path="/" element={<HomeRoute />} />
        <Route path="/courses/:courseKey" element={<Replay />} />
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="auth" element={<PlaceholderPage title="课程授权" description="管理课程访问权限、授权用户" />} />
          <Route path="aigc" element={<PlaceholderPage title="AIGC 管理" description="管理 AI 生成内容、模型配置" />} />
          <Route path="storage" element={<PlaceholderPage title="存储管理" description="查看磁盘使用、清理文件" />} />
          <Route path="users" element={<PlaceholderPage title="用户管理" description="查看和管理用户账号、角色权限" />} />
          <Route path="tasks" element={<PlaceholderPage title="任务监控" description="查看任务队列状态、运行进度、历史记录" />} />
          <Route path="ops" element={<PlaceholderPage title="网站运营" description="网站运行状态、访问统计、日志监控" />} />
        </Route>
      </Route>
    </Routes>
  );
}
