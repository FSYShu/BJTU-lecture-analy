import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

export default function MaintenancePage() {
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);
  const [countdown, setCountdown] = useState(0);

  const checkHealth = async () => {
    setRetrying(true);
    try {
      const res = await fetch('/api/v1/health', { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        navigate('/', { replace: true });
      } else {
        setCountdown(10);
      }
    } catch {
      setCountdown(10);
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  return (
    <div className="h-screen flex flex-col items-center justify-center bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100">
      <div className="max-w-md w-full mx-4 text-center space-y-6">
        <div className="flex justify-center">
          <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-gray-400 dark:text-gray-500">
            <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
          </svg>
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-bold">服务器维护中</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            服务暂时不可用，可能正在维护或重启中。请稍后重试。
          </p>
        </div>

        <button
          onClick={checkHealth}
          disabled={retrying || countdown > 0}
          className={`px-6 py-2.5 rounded-lg font-medium transition-colors ${
            retrying || countdown > 0
              ? 'bg-gray-200 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed'
              : 'bg-primary-600 text-white hover:bg-primary-700'
          }`}
        >
          {retrying
            ? '正在检查...'
            : countdown > 0
              ? `${countdown}s 后可重试`
              : '重试连接'}
        </button>
      </div>
    </div>
  );
}