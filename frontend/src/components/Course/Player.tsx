import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import ArtPlayer from 'artplayer';
import Hls from 'hls.js';
import type { Transcript } from '@/types';
import { PlayerSkeleton } from '@/components/Skeleton';

export type SeekFn = (t: number) => void;
export const SeekContext = createContext<SeekFn | null>(null);

interface PlayerProps {
  src: string;
  transcripts?: Transcript[];
  loading?: boolean;
  initialTime?: number;
  onTimeUpdate?: (t: number) => void;
  onSeekReady?: (seek: SeekFn) => void;
  onPlay?: () => void;
  onPause?: () => void;
  children?: ReactNode;
}

function secToVttTime(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const ms = Math.floor((safe % 1) * 1000);
  const total = Math.floor(safe);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const pad = (n: number, w: number) => n.toString().padStart(w, '0');
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(ms, 3)}`;
}

function escapeVtt(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function transcriptsToVtt(transcripts: Transcript[]): string {
  const lines: string[] = ['WEBVTT', ''];
  for (const t of transcripts) {
    const text = t.text?.trim();
    if (!text) continue;
    lines.push(`${secToVttTime(t.start_sec)} --> ${secToVttTime(t.end_sec)}`);
    lines.push(escapeVtt(text));
    lines.push('');
  }
  return lines.join('\n');
}

// 字幕大小挡位：非全屏 / 全屏各一组值，全屏时整体放大
const SUBTITLE_SIZES_NORMAL = ['14px', '18px', '22px', '28px'];
const SUBTITLE_SIZES_FULLSCREEN = ['22px', '28px', '34px', '40px'];

export default function Player({ src, transcripts, loading, initialTime, onTimeUpdate, onSeekReady, onPlay, onPause, children }: PlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const artRef = useRef<ArtPlayer | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const subtitleUrlRef = useRef<string>('');
  const transcriptsRef = useRef<Transcript[] | undefined>(undefined);
  const hlsRef = useRef<Hls | null>(null);
  const pipObserverRef = useRef<IntersectionObserver | null>(null);
  const subtitleSizeIdxRef = useRef(1); // 默认"中"挡位
  const [error, setError] = useState<string | null>(null);
  const wasPlayingRef = useRef(false);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onPlayRef = useRef(onPlay);
  const onPauseRef = useRef(onPause);

  useEffect(() => { onTimeUpdateRef.current = onTimeUpdate; }, [onTimeUpdate]);
  useEffect(() => { onPlayRef.current = onPlay; }, [onPlay]);
  useEffect(() => { onPauseRef.current = onPause; }, [onPause]);

  const seek = useCallback((t: number) => {
    if (!Number.isFinite(t) || t < 0) return;
    const art = artRef.current;
    if (!art) {
      pendingSeekRef.current = t;
      return;
    }
    art.currentTime = t;
  }, []);

  // 根据全屏状态和当前挡位索引，将字幕大小应用到 DOM
  const applySubtitleSize = useCallback(() => {
    const art = artRef.current;
    const container = containerRef.current;
    if (!art || !container) return;
    const isFs = art.fullscreen || art.fullscreenWeb;
    const sizes = isFs ? SUBTITLE_SIZES_FULLSCREEN : SUBTITLE_SIZES_NORMAL;
    const px = sizes[subtitleSizeIdxRef.current];
    const el = container.querySelector('.art-subtitle') as HTMLElement | null;
    if (el) el.style.fontSize = px;
  }, []);

  useEffect(() => {
    transcriptsRef.current = transcripts;
  }, [transcripts]);

  const setupSubtitles = useCallback(async () => {
    const art = artRef.current;
    if (!art) return;

    const currentTranscripts = transcriptsRef.current;

    if (!currentTranscripts || currentTranscripts.length === 0) {
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
        subtitleUrlRef.current = '';
      }
      try { art.subtitle.show = false; } catch (e) { console.warn('[Player] subtitle.show=false failed:', e); }
      return;
    }

    const vtt = transcriptsToVtt(currentTranscripts);
    if (!vtt.trim() || vtt === 'WEBVTT') return;

    if (subtitleUrlRef.current) {
      URL.revokeObjectURL(subtitleUrlRef.current);
    }

    const blob = new Blob([vtt], { type: 'text/vtt' });
    const url = URL.createObjectURL(blob);
    subtitleUrlRef.current = url;

    try {
      await art.subtitle.switch(url, { type: 'vtt' });
      art.subtitle.show = true;
      applySubtitleSize();
    } catch (e) { console.warn('[Player] subtitle.switch failed:', e); }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;


    if (artRef.current) {
      try { artRef.current.destroy(); } catch { /* noop */ }
      artRef.current = null;
    }
    if (hlsRef.current) {
      try { hlsRef.current.destroy(); } catch { /* noop */ }
      hlsRef.current = null;
    }

    pendingSeekRef.current = null;

    if (!src) return;

    if (initialTime && initialTime > 0) {
      pendingSeekRef.current = initialTime;
    }

    const isM3u8 = src.includes('.m3u8');

    try {
      const art = new ArtPlayer({
        container,
        url: src,
        type: isM3u8 ? 'm3u8' : '',
        customType: {
          m3u8: (video: HTMLVideoElement, url: string) => {
            if (Hls.isSupported()) {
              const hls = new Hls();
              hlsRef.current = hls;
              hls.loadSource(url);
              hls.attachMedia(video);
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
              video.src = url;
            }
          },
        },
        volume: 1,
        autoplay: false,
        pip: true,
        setting: false,
        controls: [
          {
            name: 'subtitle-size',
            position: 'right',
            html: '<svg viewBox="0 0 24 24" width="28" height="28" style="fill:none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M6 13h6M15 13h3M6 16h2M11 16h7"/></svg>',
            tooltip: '字幕大小',
            selector: [
              { html: '小', value: 0 },
              { html: '中', value: 1, default: true },
              { html: '大', value: 2 },
              { html: '特大', value: 3 },
            ],
            onSelect(item: any) {
              subtitleSizeIdxRef.current = item.value;
              const art = artRef.current;
              if (art) {
                const isFs = art.fullscreen || art.fullscreenWeb;
                const sizes = isFs ? SUBTITLE_SIZES_FULLSCREEN : SUBTITLE_SIZES_NORMAL;
                const px = sizes[item.value];
                const el = container.querySelector('.art-subtitle') as HTMLElement | null;
                if (el) el.style.fontSize = px;
              }
              return item.html;
            },
          },
          {
            name: 'playback-rate',
            position: 'right',
            html: '<span style="font-size:16px;font-weight:600;display:inline-block;text-align:center;min-width:42px;padding:0 4px">1x</span>',
            tooltip: '播放速度',
            selector: [
              { html: '3x', value: 3 },
              { html: '2x', value: 2 },
              { html: '1.5x', value: 1.5 },
              { html: '1.25x', value: 1.25 },
              { html: '1x', value: 1, default: true },
              { html: '0.75x', value: 0.75 },
              { html: '0.5x', value: 0.5 },
            ],
            onSelect(item: any) {
              const art = artRef.current;
              if (art) art.playbackRate = item.value;
              return `<span style="font-size:16px;font-weight:600;display:inline-block;text-align:center;min-width:42px;padding:0 4px">${item.html}</span>`;
            },
          },
        ],
        playbackRate: false,
        fullscreen: true,
        fullscreenWeb: !window.matchMedia('(pointer: coarse)').matches,
        mutex: true,
        backdrop: true,
        playsInline: true,
        theme: '#2f7d70',
        lang: 'zh-cn',
        subtitle: {
          type: 'vtt',
          url: '',
        },
        moreVideoAttr: {
          crossOrigin: 'anonymous',
        },
      });

      artRef.current = art;

      // 自动画中画：播放器滚出视口时自动进入 PiP，滚回时退出
      const pipObserver = new IntersectionObserver(
        ([entry]) => {
          const video = art.video as HTMLVideoElement;
          if (entry.intersectionRatio < 0.5 && art.playing && !document.pictureInPictureElement) {
            video.requestPictureInPicture?.().catch(() => {});
          } else if (entry.intersectionRatio >= 0.5 && document.pictureInPictureElement === video) {
            document.exitPictureInPicture?.().catch(() => {});
          }
        },
        { threshold: [0, 0.5, 1] }
      );
      pipObserver.observe(container);
      pipObserverRef.current = pipObserver;

      art.on('ready', () => {
        if (pendingSeekRef.current !== null) {
          const t = pendingSeekRef.current;
          pendingSeekRef.current = null;
          art.currentTime = t;
        }
        setupSubtitles();

        // 保存原始 tooltip 文本
        container.querySelectorAll('.art-control-selector').forEach((sel) => {
          const tip = sel.getAttribute('aria-label');
          if (tip) sel.setAttribute('data-tooltip', tip);
        });

        // 触摸端面板控制
        if (!window.matchMedia('(hover: hover)').matches) {
          const closeAllPanels = () => {
            container.querySelector('.art-volume-panel')?.classList.remove('panel-show');
            container.querySelectorAll('.art-control-selector').forEach((sel) => {
              sel.querySelector('.art-selector-list')?.classList.remove('panel-show');
              sel.setAttribute('aria-label', sel.getAttribute('data-tooltip') || '');
              sel.classList.add('hint--rounded', 'hint--top');
            });
          };

          container.addEventListener('click', (e) => {
            const target = e.target as HTMLElement;

            // selector 按钮
            const sel = target.closest('.art-control-selector');
            if (sel && !target.closest('.art-selector-list')) {
              const list = sel.querySelector('.art-selector-list');
              if (list) {
                const isVisible = list.classList.contains('panel-show');
                if (!isVisible) closeAllPanels();
                list.classList.toggle('panel-show');
                if (isVisible) {
                  sel.removeAttribute('aria-label');
                  sel.classList.remove('hint--rounded', 'hint--top');
                } else {
                  sel.setAttribute('aria-label', sel.getAttribute('data-tooltip') || '');
                  sel.classList.add('hint--rounded', 'hint--top');
                }
                return;
              }
            }

            // 音量按钮（非面板区域）
            const vol = target.closest('.art-control-volume');
            if (vol && !target.closest('.art-volume-panel')) {
              const panel = vol.querySelector('.art-volume-panel');
              if (panel) {
                const isVisible = panel.classList.contains('panel-show');
                if (!isVisible) closeAllPanels();
                panel.classList.toggle('panel-show');
                if (art.muted) setTimeout(() => { art.muted = false; }, 0);
                return;
              }
            }
          });
        }
      });


      art.on('video:timeupdate', () => {
        onTimeUpdateRef.current?.(art.currentTime);
      });

      art.on('video:play', () => {
        onPlayRef.current?.();
      });

      art.on('video:pause', () => {
        onPauseRef.current?.();
      });

      art.on('video:loadedmetadata', () => {
        if (pendingSeekRef.current !== null) {
          const t = pendingSeekRef.current;
          pendingSeekRef.current = null;
          art.currentTime = t;
        }
      });

      art.on('error', () => {
        setError('视频加载失败，可能需要先在浏览器中打开视频地址信任证书');
      });

      // 全屏切换时，字幕大小自动适配
      art.on('fullscreen', () => requestAnimationFrame(applySubtitleSize));
      art.on('fullscreenWeb', () => requestAnimationFrame(applySubtitleSize));
    } catch (err) {
      console.error('[Player] ArtPlayer init error:', err);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setError('播放器初始化失败');
    }

    return () => {
      pipObserverRef.current?.disconnect();
      pipObserverRef.current = null;
      if (hlsRef.current) {
        try { hlsRef.current.destroy(); } catch { /* noop */ }
        hlsRef.current = null;
      }
      try { artRef.current?.destroy(); } catch { /* noop */ }
      artRef.current = null;
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
        subtitleUrlRef.current = '';
      }
      if (container) {
        container.innerHTML = '';
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    if (artRef.current) {
      setupSubtitles();
    }
  }, [transcripts, setupSubtitles]);

  useEffect(() => {
    onSeekReady?.(seek);
  }, [seek, onSeekReady]);

  useEffect(() => {
    const resumePlayback = () => {
      const art = artRef.current;
      if (!art) return;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const t = art.currentTime;
          art.switchUrl(art.url).then(() => {
            art.currentTime = t;
            if (wasPlayingRef.current) art.play().catch(() => {});
          }).catch(() => {});
        });
      });
    };

    const handleVisibility = () => {
      const art = artRef.current;
      if (!art) return;
      if (document.visibilityState === 'hidden') {
        wasPlayingRef.current = art.playing;
      } else {
        resumePlayback();
      }
    };

    const handleWindowFocus = () => {
      resumePlayback();
    };

    const handleWindowBlur = () => {
      const art = artRef.current;
      if (!art) return;
      wasPlayingRef.current = art.playing;
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, []);

  return (
    <SeekContext.Provider value={seek}>
      <style>{`.art-video-player .art-selector-list{border-radius:10px!important;overflow:visible!important;max-height:none!important}.art-video-player .art-control-volume:hover .art-volume-panel{display:flex!important;opacity:1!important;transform:translateY(0)!important;pointer-events:auto!important}.art-video-player .art-control-selector[aria-label]::before,.art-video-player .art-control-selector[aria-label]::after{display:none!important}`}</style>
      <div className="relative w-full isolate" style={{ aspectRatio: '16 / 9' }}>
        <div key={src} ref={containerRef} className="absolute inset-0" />
        {loading && (
          <div className="absolute inset-0 z-10">
            <PlayerSkeleton />
          </div>
        )}
        {!src && !loading && (
          <div className="absolute inset-0 flex items-center justify-center text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800">
            暂无视频
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-red-500 dark:text-red-400 bg-gray-100/80 dark:bg-gray-800/80 z-10 p-4 text-center">
            {error}
          </div>
        )}
      </div>
      {children}
    </SeekContext.Provider>
  );
}
