import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';

const RETRY_INTERVAL = 5; // 自动重试间隔（秒）

export default function MaintenancePage() {
  const navigate = useNavigate();
  const [countdown, setCountdown] = useState(0);
  const [checking, setChecking] = useState(false);
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const checkHealth = async () => {
    setChecking(true);
    try {
      const res = await fetch('/api/v1/health', { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        navigateRef.current('/', { replace: true });
        return;
      }
    } catch {
      // 仍然不可达，继续等待
    } finally {
      setChecking(false);
      setCountdown(RETRY_INTERVAL);
    }
  };

  // 倒计时：每秒递减，到 0 时自动触发健康检查
  useEffect(() => {
    document.title = '服务暂时不可用 - 交大课录智析';
  }, []);

  useEffect(() => {
    if (checking) return;
    if (countdown <= 0) {
      checkHealth();
      return;
    }
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown, checking]);

  return (
    <div className="h-screen flex flex-col items-center justify-center bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100">
      <div className="max-w-md w-full mx-4 text-center space-y-6">
        <div className="flex justify-center">
          <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-gray-400 dark:text-gray-500">
            <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
          </svg>
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-bold">服务暂时不可用</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            服务器可能正在维护或偶发连接失败。
          </p>
        </div>

        <div className="text-sm text-gray-400 dark:text-gray-500">
          {checking
            ? '正在检查连接...'
            : `${countdown}s 后自动重试连接`}
        </div>
      </div>
    </div>
  );
}