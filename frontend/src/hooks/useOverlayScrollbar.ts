import { useEffect, useRef } from 'react';

/**
 * 窄屏时给滚动容器添加 overlay 滚动条行为：
 * 完全隐藏原生滚动条，用 JS 创建 fixed 定位的自定义指示器，
 * 滚动时显示，停止后延迟隐藏，叠加在内容上方不占布局空间。
 */
export function useOverlayScrollbar<T extends HTMLElement>(enabled: boolean) {
  const ref = useRef<T>(null);

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;

    // 隐藏原生滚动条
    el.style.scrollbarWidth = 'none';
    el.classList.add('hide-native-scrollbar');

    // 创建自定义滚动条指示器
    const indicator = document.createElement('div');
    indicator.className = 'overlay-scrollbar-indicator';
    document.body.appendChild(indicator);

    let timer: ReturnType<typeof setTimeout>;
    let isDragging = false;

    const update = () => {
      const { scrollTop, scrollHeight, clientHeight } = el;
      if (scrollHeight <= clientHeight) {
        indicator.style.opacity = '0';
        return;
      }
      const rect = el.getBoundingClientRect();
      const ratio = clientHeight / scrollHeight;
      const thumbHeight = Math.max(ratio * clientHeight, 20);
      const maxScroll = scrollHeight - clientHeight;
      const thumbTop = rect.top + (maxScroll > 0 ? (scrollTop / maxScroll) * (clientHeight - thumbHeight) : 0);
      indicator.style.height = `${thumbHeight}px`;
      indicator.style.top = `${thumbTop}px`;
      indicator.style.left = `${rect.right - 6}px`;
    };

    const onScroll = () => {
      indicator.style.opacity = '1';
      update();
      if (!isDragging) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          indicator.style.opacity = '0';
        }, 500);
      }
    };

    // 指示器拖动
    const onDragStart = (e: Event) => {
      e.preventDefault();
      isDragging = true;
      const startY = e instanceof MouseEvent ? e.clientY : (e as TouchEvent).touches[0].clientY;
      const startScrollTop = el.scrollTop;
      const { scrollHeight, clientHeight } = el;
      const ratio = clientHeight / scrollHeight;
      const thumbHeight = Math.max(ratio * clientHeight, 20);
      const scrollRange = scrollHeight - clientHeight;
      const thumbRange = clientHeight - thumbHeight;

      const onMove = (e: Event) => {
        if (thumbRange <= 0) return;
        e.preventDefault();
        const currentY = e instanceof MouseEvent ? e.clientY : (e as TouchEvent).touches[0].clientY;
        const deltaY = currentY - startY;
        el.scrollTop = Math.max(0, Math.min(startScrollTop + deltaY * scrollRange / thumbRange, scrollRange));
      };

      const onEnd = () => {
        isDragging = false;
        clearTimeout(timer);
        timer = setTimeout(() => { indicator.style.opacity = '0'; }, 500);
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onEnd);
        document.removeEventListener('touchmove', onMove);
        document.removeEventListener('touchend', onEnd);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onEnd);
      document.addEventListener('touchmove', onMove, { passive: false });
      document.addEventListener('touchend', onEnd);
    };

    update();
    el.addEventListener('scroll', onScroll);
    indicator.addEventListener('mousedown', onDragStart);
    indicator.addEventListener('touchstart', onDragStart, { passive: false });
    const ro = new ResizeObserver(update);
    ro.observe(el);

    return () => {
      el.removeEventListener('scroll', onScroll);
      indicator.removeEventListener('mousedown', onDragStart);
      indicator.removeEventListener('touchstart', onDragStart);
      clearTimeout(timer);
      indicator.remove();
      ro.disconnect();
      el.style.scrollbarWidth = '';
      el.classList.remove('hide-native-scrollbar');
    };
  }, [enabled]);

  return ref;
}