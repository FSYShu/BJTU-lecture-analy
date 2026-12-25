import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Player from '@/components/Course/Player';
import { usePlayerStore, playerHostEl } from '@/store/player';

export default function GlobalPlayer() {
  const src = usePlayerStore((s) => s.src);
  const transcripts = usePlayerStore((s) => s.transcripts);
  const initialTime = usePlayerStore((s) => s.initialTime);
  const setCurrentSec = usePlayerStore((s) => s.setCurrentSec);
  const setSeekFn = usePlayerStore((s) => s.setSeekFn);
  const setPlaying = usePlayerStore((s) => s.setPlaying);
  const setPlayerHome = usePlayerStore((s) => s.setPlayerHome);

  const homeRef = useRef<HTMLDivElement>(null);

  // useLayoutEffect 在 DOM 变更后同步执行，确保 playerHome 在 CourseDetail 的回调 ref 之前注册
  useLayoutEffect(() => {
    if (homeRef.current) {
      setPlayerHome(homeRef.current);
      // 仅当 playerHostEl 无父节点时才放入 home（CourseDetail 可能已抢先拿走）
      if (!playerHostEl.parentElement) {
        homeRef.current.appendChild(playerHostEl);
      }
    }
    return () => {
      setPlayerHome(null);
    };
  }, [setPlayerHome]);

  return (
    <>
      <div ref={homeRef} className="hidden" aria-hidden />
      {createPortal(
        <Player
          src={src}
          transcripts={transcripts}
          loading={false}
          initialTime={initialTime}
          onTimeUpdate={setCurrentSec}
          onSeekReady={setSeekFn}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />,
        playerHostEl,
      )}
    </>
  );
}