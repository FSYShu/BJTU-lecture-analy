import { useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { uploadVideo } from '@/api/courses';
import { toast } from '@/store/toast';
import { useCourseListStore } from '@/store/courseListData';
import { useFitZoom } from '@/hooks/useFitZoom';

const ALLOWED_EXTENSIONS = ['.mp4', '.flv', '.avi', '.mov', '.mkv', '.webm'];

export default function UploadVideoModal() {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');

  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const zoom = useFitZoom(400, 16);

  const reset = () => {
    setTitle('');

    setFile(null);
    setUploading(false);
    setDragOver(false);
  };

  const handleClose = () => {
    if (uploading) return;
    setOpen(false);
    reset();
  };

  const handleFileSelect = (f: File | null) => {
    if (!f) return;
    const ext = '.' + f.name.split('.').pop()?.toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      toast.error(`不支持的格式：${ext}，仅支持 ${ALLOWED_EXTENSIONS.join(', ')}`);
      return;
    }
    setFile(f);
    if (!title) {
      setTitle(f.name.replace(/\.[^.]+$/, ''));
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files[0];
    handleFileSelect(f);
  };

  const handleSubmit = async () => {
    if (!file || !title || uploading) return;
    setUploading(true);
    try {
      const task = await uploadVideo(title, file);
      toast.success(`视频上传成功，解析任务已创建（#${task.id}）`);
      setOpen(false);
      reset();
      useCourseListStore.getState().refresh();
    } catch (e: any) {
      const msg = e.response?.data?.message || e.response?.data?.detail || '上传失败';
      toast.error(msg);
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 px-5 py-3 rounded-xl bg-white/20 hover:bg-white/30 backdrop-blur-sm text-white text-base font-medium transition-all hover:scale-105"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
        上传视频
      </button>

      {open && createPortal(
        <div
          className="fixed inset-0 z-[200] bg-black/10 backdrop-blur-sm flex items-center justify-center p-4"
          onMouseDown={(e) => { if (e.target === e.currentTarget) handleClose(); }}
        >
          <div
            className="bg-gray-25 dark:bg-gray-800 rounded-lg shadow-xl w-[400px] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            style={{ zoom }}
          >
            {/* 标题栏 */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">
                上传本地视频
              </h3>
              <button
                onClick={handleClose}
                disabled={uploading}
                className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors disabled:opacity-50"
                title="关闭"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* 内容区 */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* 视频文件选择 */}
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">视频文件 *</label>
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={handleDrop}
                  onClick={() => !uploading && fileInputRef.current?.click()}
                  className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-colors ${
                    dragOver
                      ? 'border-primary-400 bg-primary-50 dark:bg-primary-900/20'
                      : file
                        ? 'border-success-300 bg-success-50/50 dark:bg-success-900/10'
                        : 'border-gray-300 dark:border-gray-600 hover:border-primary-300 dark:hover:border-primary-500'
                  } ${uploading ? 'opacity-50 pointer-events-none' : ''}`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={ALLOWED_EXTENSIONS.join(',')}
                    onChange={(e) => handleFileSelect(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                  {file ? (
                    <div className="flex flex-col items-center gap-2">
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-success-500">
                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                        <polyline points="22 4 12 14.01 9 11.01" />
                      </svg>
                      <span className="text-sm text-gray-700 dark:text-gray-300 font-medium">{file.name}</span>
                      <span className="text-xs text-gray-400 dark:text-gray-500">{(file.size / 1024 / 1024).toFixed(1)} MB</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2">
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-gray-400 dark:text-gray-500">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="17 8 12 3 7 8" />
                        <line x1="12" y1="3" x2="12" y2="15" />
                      </svg>
                      <span className="text-sm text-gray-500 dark:text-gray-400">点击或拖拽视频文件到此处</span>
                      <span className="text-xs text-gray-400 dark:text-gray-500">支持 {ALLOWED_EXTENSIONS.join(', ')}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* 回放标题 */}
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">回放标题 *</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="请输入回放标题"
                  disabled={uploading}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-gray-800 dark:text-gray-100 text-sm focus:outline-none focus:border-primary-500 dark:focus:border-primary-400 transition-colors disabled:opacity-50"
                />
              </div>
            </div>

            {/* 底部操作栏 */}
            <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700">
              <button
                onClick={handleSubmit}
                disabled={!file || !title || uploading}
                className="w-full px-4 py-2 rounded-lg text-sm bg-primary-600 dark:bg-primary-500 text-white hover:bg-primary-700 dark:hover:bg-primary-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {uploading ? '上传中...' : '上传并解析'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}