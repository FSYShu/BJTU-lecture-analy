import { useState, useEffect, useRef } from 'react';
import { useIsNarrowScreen } from '@/hooks/useIsNarrowScreen';
import { useHoverSupported } from '@/hooks/useHoverSupported';
import { useFitZoom } from '@/hooks/useFitZoom';

export default function FeedbackModal() {
  const [open, setOpen] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const isNarrow = useIsNarrowScreen();
  const isVeryNarrow = useIsNarrowScreen(380);
  const canHover = useHoverSupported();
  const containerRef = useRef<HTMLDivElement>(null);
  const zoom = useFitZoom(256, 16);

  // 预加载二维码图片，避免弹窗打开时才开始加载
  useEffect(() => {
    const img = new Image();
    img.src = '/feedback-qr.png';
    img.onload = () => setImgLoaded(true);
    img.onerror = () => setImgError(true);
  }, []);

  // 点击空白处关闭弹窗（捕获阶段阻止底部元素响应点击）
  useEffect(() => {
    if (!open) return;
    const onClickCapture = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, [open]);

  return (
    <div
      ref={containerRef}
      className="relative flex items-center"
      onMouseLeave={() => { if (canHover) setOpen(false); }}
    >
      <button
        onMouseEnter={() => { if (canHover) setOpen(true); }}
        onClick={() => setOpen((v) => !v)}
        title="意见反馈"
        aria-label="意见反馈"
        className={`transition-colors flex items-center gap-1 ${open ? 'text-primary-600 dark:text-primary-400' : 'text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400'}`}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        <span className={isVeryNarrow ? 'hidden' : 'inline'}>反馈</span>
      </button>

      {open && (
        <div className={isNarrow ? 'fixed left-1/2 -translate-x-1/2 top-14 pt-2 z-50' : 'absolute left-1/2 -translate-x-1/2 top-full pt-2 z-50'}>
          <div className="w-64 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-lg p-4 space-y-3" style={{ zoom }}>
            <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">意见反馈</h3>
            <div className="flex flex-col items-center gap-2">
              <div className="w-48 h-48 flex items-center justify-center">
                {imgError ? (
                  <div className="text-gray-400 text-sm">二维码图片待放置</div>
                ) : !imgLoaded ? (
                  <div className="w-6 h-6 border-2 border-gray-300 dark:border-gray-600 border-t-primary-500 rounded-full animate-spin" />
                ) : (
                  <img
                    src="/feedback-qr.png"
                    alt="意见反馈二维码"
                    className="w-full h-full rounded-xl object-contain"
                    onError={() => setImgError(true)}
                  />
                )}
              </div>
              <p className="text-sm text-gray-500 dark:text-gray-400 text-center">
                扫描二维码提交意见反馈
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}