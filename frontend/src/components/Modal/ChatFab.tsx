import { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ChatIcon } from '@/components/Icons';

interface ChatFabProps {
  onClick: () => void;
  bounds: { left: number; top: number; right: number; bottom: number };
}

const FAB_SIZE = 44;

export default function ChatFab({ onClick, bounds }: ChatFabProps) {
  const [posY, setPosY] = useState(0);
  const [initialized, setInitialized] = useState(false);

  // x 固定在最右侧，紧贴 bounds 边界
  const posX = bounds.right - FAB_SIZE;

  const dragState = useRef({
    startY: 0,
    startPosY: 0,
    moved: false,
    active: false,
  });

  // 首次定位到右下角
  useEffect(() => {
    if (!initialized) {
      setPosY(bounds.bottom - FAB_SIZE);
      setInitialized(true);
    }
  }, [initialized, bounds]);

  // bounds 变化时约束 y 不出界
  useEffect(() => {
    if (!initialized) return;
    setPosY((prev) => Math.max(bounds.top, Math.min(prev, bounds.bottom - FAB_SIZE)));
  }, [bounds, initialized]);

  const startDrag = useCallback((clientY: number) => {
    dragState.current = {
      startY: clientY,
      startPosY: posY,
      moved: false,
      active: true,
    };
  }, [posY]);

  const updateDrag = useCallback((clientY: number) => {
    const ds = dragState.current;
    if (!ds.active) return;
    const dy = clientY - ds.startY;
    if (Math.abs(dy) > 3) {
      ds.moved = true;
    }
    const newY = Math.max(bounds.top, Math.min(ds.startPosY + dy, bounds.bottom - FAB_SIZE));
    setPosY(newY);
  }, [bounds]);

  const endDrag = useCallback(() => {
    dragState.current.active = false;
  }, []);

  // Mouse
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    startDrag(e.clientY);

    const onMove = (ev: MouseEvent) => updateDrag(ev.clientY);
    const onUp = () => {
      endDrag();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
  }, [startDrag, updateDrag, endDrag]);

  // Touch
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    startDrag(t.clientY);
  }, [startDrag]);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    updateDrag(t.clientY);
  }, [updateDrag]);

  const handleTouchEnd = useCallback(() => {
    endDrag();
  }, [endDrag]);

  const handleClick = () => {
    if (!dragState.current.moved) {
      onClick();
    }
    dragState.current.moved = false;
  };

  return createPortal(
    <button
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="fixed z-[199] flex items-center justify-center rounded-full bg-primary-600 dark:bg-primary-500 text-white shadow-lg hover:bg-primary-700 dark:hover:bg-primary-600 transition-colors touch-none"
      style={{
        left: posX,
        top: posY,
        width: FAB_SIZE,
        height: FAB_SIZE,
      }}
      title="AI 问答"
    >
      <ChatIcon size={20} />
    </button>,
    document.body,
  );
}