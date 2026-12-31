import { useState, useEffect, useRef, useCallback } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { SpinnerIcon } from '@/components/Icons';
import { client } from '@/api/client';
import { syncCourses } from '@/api/courses';
import { useAuthStore } from '@/store/auth';
import { useLoginModalStore } from '@/store/loginModal';
import { useReLoginStore } from '@/store/relogin';
import { useCourseListStore } from '@/store/courseListData';
import { toast } from '@/store/toast';
import type { User } from '@/types';

interface QrCodeInitOut {
  session_id: string;
  ctid_qr_text: string;
  wework_qr_image: string;
  expires_at: number;
}

interface QrCodeStatusOut {
  status: 'waiting' | 'success' | 'expired' | 'uid_not_found';
  access_token?: string;
  refresh_token?: string;
  user?: User;
}

interface QrCodeLoginProps {
  variant: 'login' | 'relogin';
  onMessage?: (msg: { text: string; type: 'error' | 'success' } | null) => void;
}

// 模块级锁：防止组件卸载再重新挂载时重复发起 init 请求
let _initPromise: Promise<QrCodeInitOut> | null = null;

export default function QrCodeLogin({ variant, onMessage }: QrCodeLoginProps) {
  const [sessionData, setSessionData] = useState<QrCodeInitOut | null>(null);
  const [qrStatus, setQrStatus] = useState<'loading' | 'waiting' | 'success' | 'expired' | 'uid_not_found'>('loading');
  const [error, setError] = useState('');
  const [ctidImgLoaded, setCtidImgLoaded] = useState(false);
  const [weworkImgLoaded, setWeworkImgLoaded] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const setAuth = useAuthStore((s) => s.setAuth);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMountedRef = useRef(true);
  const sessionRef = useRef<string | null>(null);
  const autoRefreshedRef = useRef(false);

  // 组件卸载时标记，防止异步回调修改状态
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // 组件卸载时清理后端扫码会话
  useEffect(() => {
    return () => {
      const sid = sessionRef.current;
      if (sid) {
        client.post(`/platform/sso-qrcode/cleanup?session_id=${sid}`).catch(() => {});
      }
    };
  }, []);

  const initQrCode = useCallback(async () => {
    // 如果已有 init 请求在进行中，复用它而不是发起新请求
    if (_initPromise) {
      try {
        const data = await _initPromise;
        if (!isMountedRef.current) return;
        sessionRef.current = data.session_id;
        setSessionData(data);
        setQrStatus('waiting');
      } catch {
        if (!isMountedRef.current) return;
        setQrStatus('expired');
      }
      return;
    }
    setQrStatus('loading');
    setError('');
    setCtidImgLoaded(false);
    setWeworkImgLoaded(false);
    _initPromise = client.post<QrCodeInitOut>('/platform/sso-qrcode/init').then((r) => r.data);
    try {
      const data = await _initPromise;
      if (!isMountedRef.current) return;
      sessionRef.current = data.session_id;
      setSessionData(data);
      setQrStatus('waiting');
    } catch (e: any) {
      if (!isMountedRef.current) return;
      const msg = e.response?.data?.message || e.response?.data?.detail;
      if (e.response?.status === 429) {
        // 扫码登录繁忙，延迟后自动重试一次
        setError(msg || '扫码登录繁忙，正在重试...');
        setTimeout(() => {
          if (isMountedRef.current) initQrCode();
        }, 2000);
      } else if (e.response?.status === 503) {
        setError('扫码登录暂不可用');
        setQrStatus('expired');
      } else {
        setError(msg || '二维码获取失败，请稍后重试');
        setQrStatus('expired');
      }
    } finally {
      _initPromise = null;
    }
  }, []);

  const refreshQrCode = useCallback(async () => {
    if (!sessionData) {
      initQrCode();
      return;
    }
    setError('');
    setIsRefreshing(true);
    try {
      const { data } = await client.post<QrCodeInitOut>(
        `/platform/sso-qrcode/refresh?session_id=${sessionData.session_id}`,
      );
      if (!isMountedRef.current) return;
      setSessionData(data);
      setQrStatus('waiting');
    } catch {
      // refresh 失败时重新 init
      initQrCode();
    } finally {
      if (isMountedRef.current) setIsRefreshing(false);
    }
  }, [sessionData, initQrCode]);

  // 二维码过期时自动刷新一次（扫码后不确认登录的情况）
  useEffect(() => {
    if (qrStatus !== 'expired' || !sessionData || autoRefreshedRef.current) return;
    autoRefreshedRef.current = true;
    refreshQrCode();
  }, [qrStatus, sessionData, refreshQrCode]);

  // 初始化扫码会话
  useEffect(() => {
    initQrCode();
  }, [initQrCode]);

  // 轮询扫码状态
  useEffect(() => {
    if (!sessionData || qrStatus !== 'waiting') return;

    const poll = async () => {
      try {
        const { data } = await client.get<QrCodeStatusOut>(
          `/platform/sso-qrcode/status?session_id=${sessionData.session_id}`,
        );
        if (!isMountedRef.current) return;
        if (data.status === 'success' && data.access_token && data.user) {
          setQrStatus('success');
          setAuth(data.user, data.access_token!, data.refresh_token!);

          if (variant === 'login') {
            sessionStorage.removeItem('coursesSynced');
            toast.success('扫码登录成功');
            useLoginModalStore.getState().hide();
            syncCourses(true)
              .then(() => {
                sessionStorage.setItem('coursesSynced', '1');
                useCourseListStore.getState().refresh();
              })
              .catch(() => {
                useCourseListStore.getState().load();
              });
          } else {
            toast.success('扫码重新登录成功');
            useReLoginStore.getState().drainRetries();
          }
        } else if (data.status === 'expired') {
          setQrStatus('expired');
        } else if (data.status === 'uid_not_found') {
          setQrStatus('uid_not_found');
          toast.error('扫码成功但无法获取学号，请使用账号密码登录');
          useLoginModalStore.getState().setLoginTab('password');
        }
      } catch {
        // 网络错误时不改变状态，继续等待
      }
    };

    pollTimerRef.current = setInterval(poll, 2000);
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [sessionData, qrStatus, setAuth, variant]);

  // 判断 ctid_qr_text 是二维码内容文本还是 data URL 图片
  const isCtidDataUrl = sessionData?.ctid_qr_text?.startsWith('data:image/');


  // 将状态消息传给父组件，统一在 footerText 区域显示
  useEffect(() => {
    if (!onMessage) return;
    if (qrStatus === 'success') {
      onMessage({ text: '扫码成功，正在登录...', type: 'success' });
    } else if (qrStatus === 'expired') {
      onMessage({ text: error || '二维码已过期', type: 'error' });
    } else if (qrStatus === 'uid_not_found') {
      onMessage({ text: '扫码成功但无法获取学号信息', type: 'error' });
    } else {
      onMessage(null);
    }
  }, [qrStatus, error, onMessage]);

  return (
    <div className="space-y-3">
      <div
        className={`relative flex gap-4 justify-center ${qrStatus === 'waiting' || qrStatus === 'expired' ? 'cursor-pointer' : ''}`}
        onClick={qrStatus === 'waiting' || qrStatus === 'expired' ? refreshQrCode : undefined}
      >
        {/* CTID 二维码 */}
        <div className="flex flex-col items-center gap-1">
          <div className="relative overflow-hidden rounded-lg">
            <div className={`w-36 h-36 flex flex-col items-center justify-center bg-white p-2 rounded-lg overflow-hidden ${isRefreshing ? 'blur-sm' : ''}`}>
              {qrStatus === 'loading' || !sessionData ? (
                <>
                  <SpinnerIcon size={32} className="animate-spin text-gray-400" />
                  <span className="text-xs text-gray-400 mt-1">加载中...</span>
                </>
              ) : isCtidDataUrl ? (
                <div className="relative w-full h-full">
                  <img src={sessionData.ctid_qr_text} alt="CTID 二维码" className={`w-full h-full ${qrStatus === 'expired' ? 'blur-sm' : ''}`} onLoad={() => setCtidImgLoaded(true)} onError={() => setCtidImgLoaded(true)} />
                  {!ctidImgLoaded && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-white">
                      <SpinnerIcon size={32} className="animate-spin text-gray-400" />
                      <span className="text-xs text-gray-400 mt-1">加载中...</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className={qrStatus === 'expired' ? 'blur-sm' : ''}>
                  <QRCodeCanvas value={sessionData.ctid_qr_text} size={128} />
                </div>
              )}
            </div>
            {isRefreshing && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-white/50 rounded-lg">
                <SpinnerIcon size={32} className="animate-spin text-gray-600" />
                <span className="text-xs text-gray-600 mt-1">刷新中...</span>
              </div>
            )}
          </div>
          <span className="text-xs text-gray-500 dark:text-gray-400">国家网络身份认证</span>
        </div>

        {/* 企业微信二维码 */}
        <div className="flex flex-col items-center gap-1">
          <div className="relative overflow-hidden rounded-lg">
            <div className={`w-36 h-36 flex flex-col items-center justify-center bg-white p-1 rounded-lg overflow-hidden ${isRefreshing ? 'blur-sm' : ''}`}>
              {qrStatus === 'loading' || !sessionData ? (
                <>
                  <SpinnerIcon size={32} className="animate-spin text-gray-400" />
                  <span className="text-xs text-gray-400 mt-1">加载中...</span>
                </>
              ) : sessionData.wework_qr_image ? (
                <div className="relative w-full h-full">
                  <img src={sessionData.wework_qr_image} alt="企业微信二维码" className={`w-full h-full ${qrStatus === 'expired' ? 'blur-sm' : ''}`} onLoad={() => setWeworkImgLoaded(true)} onError={() => setWeworkImgLoaded(true)} />
                  {!weworkImgLoaded && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-white">
                      <SpinnerIcon size={32} className="animate-spin text-gray-400" />
                      <span className="text-xs text-gray-400 mt-1">加载中...</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs text-gray-400">暂不可用</div>
              )}
            </div>
            {isRefreshing && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-white/50 rounded-lg">
                <SpinnerIcon size={32} className="animate-spin text-gray-600" />
                <span className="text-xs text-gray-600 mt-1">刷新中...</span>
              </div>
            )}
          </div>
          <span className="text-xs text-gray-500 dark:text-gray-400">企业微信</span>
        </div>
      </div>

      {/* 操作按钮 */}
      {qrStatus === 'expired' && sessionData && (
        <div className="text-center">
          <button
            onClick={refreshQrCode}
            className="text-sm text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300 transition-colors"
          >
            点击刷新
          </button>
        </div>
      )}
      {qrStatus === 'uid_not_found' && (
        <div className="text-center">
          <button
            onClick={() => useLoginModalStore.getState().setLoginTab('password')}
            className="text-sm text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300 transition-colors"
          >
            使用账号密码登录
          </button>
        </div>
      )}

    </div>
  );
}