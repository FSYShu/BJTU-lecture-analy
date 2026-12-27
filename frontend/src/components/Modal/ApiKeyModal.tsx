  import { useState, useEffect, useCallback, useRef } from 'react';
  import { createPortal } from 'react-dom';
  import {
    getSiliconflowKeyStatus,
    updateSiliconflowKey,
    deleteSiliconflowKey,
    verifySiliconflowKey,
    type SiliconflowKeyStatus,
    type SiliconflowKeyVerifyResult,
  } from '@/api/settings';
  import { toast } from '@/store/toast';
  import { useFitZoom } from '@/hooks/useFitZoom';
  import { useHoverSupported } from '@/hooks/useHoverSupported';

  const ASR_MODEL_URL = 'https://www.siliconflow.cn/models/FunAudioLLM%2FSenseVoiceSmall';
  const LLM_MODEL_URL = 'https://www.siliconflow.cn/models/Qwen%2FQwen3.5-4B';

  type VerifyState = 'idle' | 'verifying' | 'valid' | 'invalid';

  export default function ApiKeyModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const [apiKey, setApiKey] = useState('');
    const [showKey, setShowKey] = useState(false);
    const [status, setStatus] = useState<SiliconflowKeyStatus | null>(null);
    const [verifyState, setVerifyState] = useState<VerifyState>('idle');
    const [verifyMsg, setVerifyMsg] = useState('');
    const [saving, setSaving] = useState(false);
    const [showTip, setShowTip] = useState(false);
    const tipBtnRef = useRef<HTMLButtonElement>(null);
    const [tipPos, setTipPos] = useState({ top: 0, left: 0 });
    const zoom = useFitZoom(400, 16);
    const canHover = useHoverSupported();


    const loadStatus = useCallback(async () => {
      try {
        const s = await getSiliconflowKeyStatus();
        setStatus(s);
        setApiKey('');
      } catch {
        // ignore
      }
    }, []);

    useEffect(() => {
      if (open) {
        loadStatus();
        setVerifyState('idle');
        setVerifyMsg('');
      }
    }, [open, loadStatus]);

    const handleVerifyAndSave = async () => {
      if (!apiKey.trim()) return;
      setVerifyState('verifying');
      setVerifyMsg('');
      try {
        const result: SiliconflowKeyVerifyResult = await verifySiliconflowKey(apiKey.trim());
        if (!result.valid) {
          setVerifyState('invalid');
          setVerifyMsg(result.message);
          return;
        }
        setVerifyState('valid');
        setVerifyMsg(result.message);
      } catch {
        setVerifyState('invalid');
        setVerifyMsg('验证请求失败，请检查网络');
        return;
      }
      setSaving(true);
      try {
        const s = await updateSiliconflowKey(apiKey.trim());
        setStatus(s);
        toast.success('保存成功，后续修改请从顶栏账号菜单进入');
        onClose();
      } catch {
        // ignore
      } finally {
        setSaving(false);
      }
    };

    const handleDelete = async () => {
      try {
        const s = await deleteSiliconflowKey();
        setStatus(s);
        setApiKey('');
        setVerifyState('idle');
        setVerifyMsg('');
      } catch {
        // ignore
      }
    };

    if (!open) return null;

    return createPortal(
      <div
        className="fixed inset-0 z-[200] bg-black/10 backdrop-blur-sm flex items-center justify-center p-4"
        onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      >
        <div
          className="bg-gray-25 dark:bg-gray-800 rounded-lg shadow-xl w-[400px] flex flex-col overflow-hidden"
          onClick={(e) => e.stopPropagation()}
          style={{ zoom }}
        >
          {/* 标题栏 */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">
              自定义 API 密钥
            </h3>
            <button
              onClick={onClose}
              className="text-gray-400 dark:text-gray-500 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
              title="关闭"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* 内容区 */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* API Key 输入框 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {status?.has_key
                      ? `已配置自定义密钥${status.masked_key ? `（${status.masked_key}）` : ''}`
                      : '输入硅基流动 API 密钥'}
                  </label>
                  {status?.has_key && (
                    <button
                      onClick={handleDelete}
                      title="删除密钥"
                      className="text-danger-600 dark:text-danger-400 hover:text-danger-700 dark:hover:text-danger-300 transition-colors"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        <line x1="10" y1="11" x2="10" y2="17" />
                        <line x1="14" y1="11" x2="14" y2="17" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
              <div className="flex gap-2">
                <div className="flex-1 relative">
                  <input
                    type="text"
                    name="siliconflow-api-key"
                    autoComplete="off"
                    style={!showKey ? { WebkitTextSecurity: 'disc' } as React.CSSProperties : undefined}
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setVerifyState('idle');
                      setVerifyMsg('');
                    }}
                    placeholder={status?.has_key ? '输入新密钥以替换...' : '密钥以 sk- 或 pk- 开头'}
                    className="w-full px-3 py-2 pr-10 rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-gray-800 dark:text-gray-100 text-sm focus:outline-none focus:border-primary-500 dark:focus:border-primary-400 transition-colors"
                  />
                  <button
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                    title={showKey ? '隐藏' : '显示'}
                  >
                    {showKey ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                        <path d="M1 1l22 22" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    )}
                  </button>
                </div>
                <button
                  ref={tipBtnRef}
                  onClick={() => {
                    if (!canHover) {
                      setShowTip((v) => !v);
                      if (!showTip) {
                        const rect = tipBtnRef.current?.getBoundingClientRect();
                        if (rect) setTipPos({ top: rect.bottom + 8, left: rect.right });
                      }
                    }
                  }}
                  onMouseEnter={() => {
                    if (canHover) {
                      const rect = tipBtnRef.current?.getBoundingClientRect();
                      if (rect) setTipPos({ top: rect.bottom + 8, left: rect.right });
                      setShowTip(true);
                    }
                  }}
                  onMouseLeave={() => { if (canHover) setShowTip(false); }}
                  title="获取 API 密钥教程"
                  className="shrink-0 flex items-center justify-center gap-1 px-3 py-2 rounded-lg text-sm border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                  </svg>
                  获取教程
                </button>
              </div>
              {/* 验证结果 */}
              {verifyState === 'valid' && (
                <p className="text-xs text-accent-600 dark:text-accent-300 flex items-center gap-1">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <path d="M22 4L12 14.01l-3-3" />
                  </svg>
                  {verifyMsg}
                </p>
              )}
              {verifyState === 'invalid' && (
                <p className="text-xs text-danger-600 dark:text-danger-400 flex items-center gap-1">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <path d="M15 9l-6 6M9 9l6 6" />
                  </svg>
                  {verifyMsg}
                </p>
              )}
            </div>


            {/* 模型公示 */}
            <div className="space-y-2">
              <div className="text-sm font-medium text-gray-700 dark:text-gray-300">网站调用模型公示</div>
              <div className="space-y-1.5">
                <a
                  href={ASR_MODEL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-700/50 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-gray-700 dark:text-gray-300">语音转写 ASR</span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">FunAudioLLM/SenseVoiceSmall</span>
                    <span className="text-xs px-1.5 py-0.5 rounded bg-accent-50 dark:bg-accent-700/30 text-accent-600 dark:text-accent-300 font-medium">免费</span>
                  </div>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary-600 dark:text-primary-400">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <path d="M15 3h6v6M10 14L21 3" />
                  </svg>
                </a>
                <a
                  href={LLM_MODEL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-700/50 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-gray-700 dark:text-gray-300">语义解析 LLM</span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">Qwen/Qwen3.5-4B</span>
                    <span className="text-xs px-1.5 py-0.5 rounded bg-accent-50 dark:bg-accent-700/30 text-accent-600 dark:text-accent-300 font-medium">免费</span>
                  </div>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary-600 dark:text-primary-400">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <path d="M15 3h6v6M10 14L21 3" />
                  </svg>
                </a>
              </div>
              <p className="text-xs text-gray-400 dark:text-gray-500">
                以上模型在硅基流动平台均为免费模型，不会产生费用。可点击链接自行核实。
              </p>
            </div>
          </div>

          {/* 底部操作栏 */}
          <div className="flex items-center justify-between px-4 py-3 border-t border-gray-200 dark:border-gray-700">
            {status?.has_key ? (
              <div className="flex items-center gap-3 text-sm text-accent-600 dark:text-accent-300">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                  <path d="M22 4L12 14.01l-3-3" />
                </svg>
                <span>更新于 {status.updated_at}</span>
              </div>
            ) : (
              <div />
            )}
            <div className="flex items-center gap-2">
              <button

                onClick={handleVerifyAndSave}
                disabled={!apiKey.trim() || saving || verifyState === 'verifying'}
                className="px-4 py-2 rounded-lg text-sm bg-primary-600 dark:bg-primary-500 text-white hover:bg-primary-700 dark:hover:bg-primary-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {verifyState === 'verifying' ? '验证中...' : saving ? '保存中...' : '验证并保存'}
              </button>
            </div>
          </div>
        </div>

        {/* 教程气泡 — portal 到 body，不受弹窗 overflow 裁剪 */}
        {showTip && createPortal(
          <div
            className="fixed w-[360px] flex-col rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-25/95 dark:bg-gray-800/95 backdrop-blur-md shadow-xl overflow-hidden z-[500] flex"
            style={{ top: tipPos.top, left: tipPos.left, transform: 'translateX(-100%)' }}
            onMouseEnter={() => setShowTip(true)}
            onMouseLeave={() => setShowTip(false)}
          >
            <div className="p-4 space-y-3">
              {/* Step 1 */}
              <div className="flex gap-2.5">
                <div className="shrink-0 w-6 h-6 rounded-full bg-primary-600 dark:bg-primary-500 text-white flex items-center justify-center text-xs font-bold">1</div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-gray-700 dark:text-gray-300">注册硅基流动账号</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">访问下方网站，使用微信、手机号或邮箱完成注册。</p>
                  <a href="https://www.siliconflow.cn" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-primary-600 dark:text-primary-400 hover:underline">
                    https://www.siliconflow.cn
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><path d="M15 3h6v6M10 14L21 3" /></svg>
                  </a>
                </div>
              </div>
              {/* Step 2 */}
              <div className="flex gap-2.5">
                <div className="shrink-0 w-6 h-6 rounded-full bg-primary-600 dark:bg-primary-500 text-white flex items-center justify-center text-xs font-bold">2</div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-gray-700 dark:text-gray-300">进入控制台 — API 密钥</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">登录后在左侧菜单找到「API 密钥」。</p>
                  <a href="https://cloud.siliconflow.cn/account/ak" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-primary-600 dark:text-primary-400 hover:underline">
                    直接进入 API 密钥页面
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><path d="M15 3h6v6M10 14L21 3" /></svg>
                  </a>
                </div>
              </div>
              {/* Step 3 */}
              <div className="flex gap-2.5">
                <div className="shrink-0 w-6 h-6 rounded-full bg-primary-600 dark:bg-primary-500 text-white flex items-center justify-center text-xs font-bold">3</div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-gray-700 dark:text-gray-300">创建新密钥</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">点击「新建 API 密钥」，填写名称并选择有效期，点击「新建密钥」。</p>
                </div>
              </div>
              {/* Step 4 */}
              <div className="flex gap-2.5">
                <div className="shrink-0 w-6 h-6 rounded-full bg-primary-600 dark:bg-primary-500 text-white flex items-center justify-center text-xs font-bold">4</div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-gray-700 dark:text-gray-300">复制密钥并粘贴到上方输入框</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">点击密钥下方的「复制」按钮，粘贴到上方输入框，点击「验证并保存」。</p>
                  <div className="px-2.5 py-2 rounded-lg bg-accent-50 dark:bg-accent-700/20 text-xs text-accent-600 dark:text-accent-300 border border-accent-200 dark:border-accent-700/40">
                    密钥明文仅展示一次，请立即复制并妥善保存。关闭后将无法再次查看；如丢失，需要重新创建。
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
      </div>,
      document.body,
    );
  }