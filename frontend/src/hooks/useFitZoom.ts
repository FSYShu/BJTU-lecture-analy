import { useEffect, useState } from 'react';

/**
 * 根据屏幕宽度无极计算 zoom 值，保证元素左右有指定边距。
 * 当屏幕宽度 >= targetWidth + margin*2 时 zoom = 1；
 * 否则 zoom = (screenWidth - margin*2) / targetWidth。
 */
export function useFitZoom(targetWidth: number, margin: number = 24, enabled: boolean = true) {
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (!enabled) {
      setZoom(1);
      return;
    }

    let raf = 0;
    const calc = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const availableWidth = window.innerWidth - margin * 2;
        if (availableWidth < targetWidth) {
          setZoom(availableWidth / targetWidth);
        } else {
          setZoom(1);
        }
      });
    };

    calc();
    window.addEventListener('resize', calc);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', calc);
    };
  }, [targetWidth, margin, enabled]);

  return zoom;
}