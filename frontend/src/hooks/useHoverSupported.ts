import { useEffect, useState } from 'react';

/**
 * 判断当前设备是否支持 hover（鼠标悬停）。
 * 触摸设备（手机/平板）返回 false，桌面设备返回 true。
 */
export function useHoverSupported(): boolean {
  const [supported, setSupported] = useState(() => {
    if (typeof window === 'undefined') return true;
    return window.matchMedia('(hover: hover)').matches;
  });

  useEffect(() => {
    const mediaQuery = window.matchMedia('(hover: hover)');
    const handler = (e: MediaQueryListEvent) => setSupported(e.matches);
    setSupported(mediaQuery.matches);
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  return supported;
}