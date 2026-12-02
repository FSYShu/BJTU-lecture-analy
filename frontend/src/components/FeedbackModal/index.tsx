import { useState } from 'react';

export default function FeedbackModal() {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative flex items-center" onMouseLeave={() => setOpen(false)}>
      <button
        onMouseEnter={() => setOpen(true)}
        onClick={() => setOpen((v) => !v)}
        title="意见反馈"
        aria-label="意见反馈"
        className="text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors flex items-center gap-1"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        <span className="hidden sm:inline">反馈</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full pt-2 z-50">
          <div className="w-64 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-lg p-4 space-y-3">
            <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">意见反馈</h3>
            <div className="flex flex-col items-center gap-2">
              <div className="w-48 h-48 rounded-xl overflow-hidden border border-gray-200 dark:border-gray-700">
                <img
                  src="/feedback-qr.png"
                  alt="意见反馈二维码"
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                    (e.target as HTMLImageElement).parentElement!.innerHTML =
                      '<div class="w-full h-full flex items-center justify-center text-gray-400 text-sm">二维码图片待放置</div>';
                  }}
                />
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