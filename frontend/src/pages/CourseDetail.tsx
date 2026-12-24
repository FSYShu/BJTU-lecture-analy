import { useEffect, useRef, useState, useCallback } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import Player, { SeekContext } from '@/components/Player';
import Subtitle from '@/components/Subtitle';
import Keypoints from '@/components/Keypoints';
import SummaryView from '@/components/Summary';
import MindmapView from '@/components/Mindmap';
import Courseware from '@/components/Courseware';
import CourseSidebar from '@/components/CourseSidebar';
import ApiKeyModal from '@/components/ApiKeyModal';
import { getCourse, fetchReplays, parseReplay, fetchReplayStream, regenerateLecture } from '@/api/courses';
import { getLectureOverview, listTranscripts, listCoursewarePages } from '@/api';
import { getTask, cancelTask } from '@/api/tasks';
import { getSiliconflowKeyStatus } from '@/api/settings';
import { useTaskWatcher } from '@/hooks/useTask';
import { toast } from '@/store/toast';
import { useAuthStore } from '@/store/auth';
import { getFriendlyErrorMessage } from '@/utils/errorMessage';
import { useTaskStore } from '@/store/task';
import { useCourseCacheStore, loadCurrentSec, saveCurrentSec } from '@/store/courseCache';
import { useCourseListStore } from '@/store/courseListData';
import { Skeleton, PlayerSkeleton } from '@/components/Loading';
import type { Course, Replay, Transcript, Keypoint, Summary, Mindmap, Task, LectureOverview, CoursewarePage } from '@/types';

const ACTIVE_STATUSES = new Set(['queued', 'downloading', 'extracting_audio', 'asr_running', 'llm_running', 'courseware_running', 'persisting']);


export default function CourseDetail() {
  const { courseKey = '' } = useParams<{ courseKey: string }>();
  const [searchParams] = useSearchParams();
  const replayParam = searchParams.get('replay');
  const [course, setCourse] = useState<Course | null>(null);
  const [currentSec, setCurrentSec] = useState(0);
  const currentSecRef = useRef(0);
  const lastSaveSecRef = useRef(0);
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  const [keypoints, setKeypoints] = useState<Keypoint[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [mindmap, setMindmap] = useState<Mindmap | null>(null);
  const [coursewarePages, setCoursewarePages] = useState<CoursewarePage[]>([]);

  const [seek, setSeek] = useState<(t: number) => void>(() => {});
  const [replays, setReplays] = useState<Replay[]>([]);
  const [loadingReplays, setLoadingReplays] = useState(true);
  const [selectedReplayId, setSelectedReplayId] = useState<number | null>(null);

  const [replayVideoUrl, setReplayVideoUrl] = useState<string>('');
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [loadingStream, setLoadingStream] = useState<number | null>(null);
  const loadingStreamRef = useRef<number | null>(null);
  const [parseStarting, setParseStarting] = useState(false);
  const [showApiKeyRecommend, setShowApiKeyRecommend] = useState(false);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const pendingParseRef = useRef<{ r: Replay; force: boolean } | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [regeneratingTarget, setRegeneratingTarget] = useState<string | null>(null);
  const [cardCollapsed, setCardCollapsed] = useState<{ keypoints: boolean; mindmap: boolean; summary: boolean }>({
    keypoints: false, mindmap: false, summary: false,
  });

  const toggleCardCollapsed = (card: 'keypoints' | 'mindmap' | 'summary') => {
    setCardCollapsed((prev) => {
      // 已经收起两个时，最后一个展开的卡片不允许再收起
      const collapsedCount = Object.values(prev).filter(Boolean).length;
      if (collapsedCount >= 2 && !prev[card]) {
        return prev;
      }
      return { ...prev, [card]: !prev[card] };
    });
  };

  const [splitRatio, setSplitRatio] = useState(0.66);
  const splitDragging = useRef(false);
  const [cardRatios, setCardRatios] = useState({ keypoints: 1, mindmap: 1, summary: 1.5 });
  const playerWrapRef = useRef<HTMLDivElement>(null);
  const rightColumnRef = useRef<HTMLDivElement>(null);

  const setTask = useTaskStore((s) => s.setTask);
  const autoParse = useTaskStore((s) => s.autoParse);


  const courseRef = useRef<Course | null>(null);
  const replaysRef = useRef<Replay[]>([]);
  const pendingReplayRef = useRef<Replay | null>(null);

  useEffect(() => {
    courseRef.current = course;
    replaysRef.current = replays;
  });

  const enrichTask = useCallback((t: Task): Task => {
    const enriched = { ...t };
    if (!enriched.course_title && courseRef.current?.title) enriched.course_title = courseRef.current.title;
    if (!enriched.teach_time_str) {
      const replay = replaysRef.current.find(rp => rp.lecture_id === t.lecture_id);
      if (replay?.teach_time_str) enriched.teach_time_str = replay.teach_time_str;
    }
    return enriched;
  }, []);


  // 任务订阅：当前在看哪个课次、订阅哪个任务
  const [activeLectureId, setActiveLectureId] = useState<number | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<number | null>(null);
  const lastStepRef = useRef<string | null>(null);
  const lastCoursewareStatusRef = useRef<string | null>(null);

  /** 首屏聚合：1 次 overview + 1 次转写（docs/11 流量优化 F4）。 */
  const refreshAll = useCallback(async (lectureId: number): Promise<LectureOverview | null> => {
    try {
      const [overview, transcriptList, coursewareList] = await Promise.all([
        getLectureOverview(lectureId),
        listTranscripts(lectureId),
        listCoursewarePages(lectureId).catch(() => []),
      ]);
      setKeypoints(overview.keypoints);
      setSummary(overview.summary);
      setMindmap(overview.mindmap);
      setTranscripts(transcriptList);
      setCoursewarePages(coursewareList);
      console.log('[refreshAll] ok:', { kp: overview.keypoints.length, sm: !!overview.summary, mm: !!overview.mindmap, tr: transcriptList.length, cw: coursewareList.length });
      return overview;
    } catch (e) {
      console.warn('[refreshAll] failed:', e);
      return null;
    }
  }, []);

  /** 解析进行中只想尽快看到新产生的转写，不动其它面板。 */
  const refreshBasic = useCallback((lectureId: number) => {
    listTranscripts(lectureId).then(setTranscripts).catch(() => {});
  }, []);

  /** LLM 阶段每子任务完成即刷 overview（重点/总结/导图），不动转写。 */
  const refreshOverview = useCallback(async (lectureId: number) => {
    try {
      const overview = await getLectureOverview(lectureId);
      setKeypoints(overview.keypoints);
      setSummary(overview.summary);
      setMindmap(overview.mindmap);
      console.log('[refreshOverview] ok:', { kp: overview.keypoints.length, sm: !!overview.summary, mm: !!overview.mindmap });
    } catch (e) {
      console.warn('[refreshOverview] failed:', e);
    }
  }, []);

  /** 发起解析：调 parseReplay 后写入全局 task store 并订阅。 */
  const startParse = async (r: Replay, force = false) => {
    // 首次解析时检测用户是否配置了自定义 API Key（每次登录会话都检测）
    const user = useAuthStore.getState().user;
    if (user && !useAuthStore.getState().apiKeyChecked) {
      useAuthStore.getState().markApiKeyChecked();
      try {
        const status = await getSiliconflowKeyStatus();
        if (!status.has_key) {
          pendingParseRef.current = { r, force };
          setShowApiKeyRecommend(true);
          return;
        }
      } catch {
        // 检测失败时不阻塞解析
      }
    }

    setParseStarting(true);
    try {
      console.log('[startParse] 调用 parseReplay:', { courseKey, replayId: r.id, force, lecture_id: r.lecture_id });
      const res: Task = await parseReplay(courseKey, r.id, force);
      console.log('[startParse] parseReplay 返回:', { status: res.status, lecture_id: res.lecture_id, id: res.id });
      setTask(enrichTask(res));
      lastStepRef.current = res.current_step ?? null;
      setActiveTaskId(res.id);
      // 后端复用了已有任务（succeeded/failed），刷新解析结果以展示已有数据
      if (!ACTIVE_STATUSES.has(res.status) && res.lecture_id) {
        console.log('[startParse] 非活跃状态，刷新解析结果:', res.lecture_id);
        refreshAll(res.lecture_id);
      }
    } catch (err: any) {
      console.error('[startParse] parseReplay 失败:', err?.message, err?.response?.status, err?.response?.data);
      const msg = err?.response?.data?.detail || err?.response?.data?.message || '发起解析失败';
      toast.error(typeof msg === 'string' ? msg : '发起解析失败');
    } finally {
      setParseStarting(false);
    }
  };

  /** 取消当前解析任务（乐观更新：先清除 UI，再异步调 API）。 */
  const handleCancelParse = async () => {
    const t = useTaskStore.getState().task;
    if (!t) return;
    setTask(null);
    setActiveTaskId(null);
    setRegeneratingTarget(null);
    useTaskStore.getState().setActiveTasks(
      useTaskStore.getState().activeTasks.filter((at) => at.id !== t.id),
    );
    try {
      await cancelTask(t.id);
    } catch {
      /* 静默 */
    }
  };

  /** 单项重新生成：调 regenerateLecture 后写入 task store 并订阅。 */
  const handleRegenerate = async (target: 'transcript' | 'keypoints' | 'summary' | 'mindmap' | 'courseware') => {
    if (!activeLectureId) return;
    try {
      const res: Task = await regenerateLecture(activeLectureId, target);
      setTask(enrichTask(res));
      lastStepRef.current = res.current_step ?? null;
      setActiveTaskId(res.id);
      setRegeneratingTarget(target);
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.response?.data?.message || '重新生成失败';
      toast.error(typeof msg === 'string' ? msg : '重新生成失败');
    }
  };

  /** 入队解析：直接调后端，后端管理排队（返回 queued 状态）。 */
  const enqueueParse = (r: Replay, force = false) => {
    console.log('[enqueueParse] 入口:', { force, lecture_id: r.lecture_id, replay_id: r.id });
    if (!force) {
      const lid = r.lecture_id;
      if (lid) {
        const activeMatch = useTaskStore.getState().activeTasks.find(
          (t) => t.lecture_id === lid && ACTIVE_STATUSES.has(t.status),
        );
        console.log('[enqueueParse] activeMatch:', activeMatch);
        if (activeMatch) {
          setTask(enrichTask(activeMatch));
          lastStepRef.current = activeMatch.current_step ?? null;
          setActiveTaskId(activeMatch.id);
          return;
        }
      }
    }
    void startParse(r, force);
  };

  useTaskWatcher(activeTaskId, {
    onTask: (t) => {
      if (t.status === 'failed' && t.error_code === 'CANCELLED') {
        setTask(null);
        return;
      }
      setTask(enrichTask(t));
      // 换步骤时才刷一次，避免 SSE 每帧都打接口
      if (t.current_step !== lastStepRef.current) {
        const prevStep = lastStepRef.current;
        lastStepRef.current = t.current_step ?? null;
        console.log('[onTask] step change:', { prev: prevStep, cur: t.current_step, lecture_id: t.lecture_id, activeLectureId });
        if (t.lecture_id && t.lecture_id === activeLectureId) {
          const isLlm = t.current_step?.startsWith('llm');
          const wasLlm = prevStep?.startsWith('llm');
          // current_step 含 done 表示结果已落库，可以安全刷新 overview；
          // 否则只是子任务完成但结果尚未落库（全部重新生成路径），跳过避免空数据覆盖
          if (isLlm && !wasLlm) {
            refreshBasic(t.lecture_id);
            if (t.current_step?.includes('done')) {
              refreshOverview(t.lecture_id);
            }
          } else if (isLlm) {
            if (t.current_step?.includes('done')) {
              refreshOverview(t.lecture_id);
            }
          } else if (wasLlm) {
            // 从 LLM 步骤切换到非 LLM 步骤（如 done），刷新全部
            refreshBasic(t.lecture_id);
            refreshOverview(t.lecture_id);
          } else {
            refreshBasic(t.lecture_id);
          }
        }
      }

      // 课件子进度变化时刷新课件页
      const cwStatus = t.sub_progress?.courseware?.status;
      if (cwStatus && cwStatus !== lastCoursewareStatusRef.current) {
        lastCoursewareStatusRef.current = cwStatus;
        if (cwStatus === 'succeeded' && t.lecture_id && t.lecture_id === activeLectureId) {
          listCoursewarePages(t.lecture_id).then(setCoursewarePages).catch(() => {});
        }
      }
    },
    onTerminal: (t) => {
      console.log('[onTerminal] task:', { id: t.id, status: t.status, lecture_id: t.lecture_id, activeLectureId });
      setActiveTaskId(null);
      setRegeneratingTarget(null);
      if (t.lecture_id && t.lecture_id === activeLectureId) {
        refreshAll(t.lecture_id);
      } else {
        console.warn('[onTerminal] lecture_id mismatch, skip refreshAll:', { task_lecture: t.lecture_id, activeLectureId });
      }
      // 任务终态时重新拉取 replays，更新 has_result/has_full_result 标签状态并缓存
      if (t.lecture_id) {
        fetchReplays(courseKey)
          .then((list) => {
            const reversed = [...list].reverse();
            setReplays(reversed);
            // 同步更新 courseListData store（CourseList 页面的标签数据源）
            const store = useCourseListStore.getState();
            if (course) {
              const newAllReplays = store.allReplays.filter((r) => r.key !== courseKey);
              for (const r of reversed) {
                newAllReplays.push({ ...r, course, key: courseKey });
              }
              useCourseListStore.setState({
                allReplays: newAllReplays,
                replayCounts: { ...store.replayCounts, [course.id]: reversed.length },
                parsedCounts: {
                  ...store.parsedCounts,
                  [course.id]: reversed.filter((r) => r.has_result).length,
                },
              });
            }
          })
          .catch(() => {});
      }
      if (t.status !== 'succeeded' && t.error_code !== 'CANCELLED') {
        toast.error(getFriendlyErrorMessage(t));
      }
    },
  });

  /** 订阅任务：非终态才订阅，终态直接展示。 */
  const watchTask = useCallback((latest: Task | null) => {
    if (latest && ACTIVE_STATUSES.has(latest.status)) {
      setTask(enrichTask(latest));
      lastStepRef.current = latest.current_step ?? null;
      setActiveTaskId(latest.id);
    } else {
      setTask(latest ? enrichTask(latest) : null);
    }
  }, [setTask, enrichTask]);

  // 进入详情：加载课程 + 回放列表，自动选中第一个回放并加载播放器与对应 AI 解析
  useEffect(() => {
    let cancelled = false;

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCourse(null);
     
    setReplays([]);
     
    setReplayVideoUrl('');
     
    setSelectedReplayId(null);
     
    setTranscripts([]);
     
    setKeypoints([]);
     
    setSummary(null);
     
    setMindmap(null);
    
    setCoursewarePages([]);
    
    setActiveLectureId(null);
     
    setActiveTaskId(null);
     
    setLoadingReplays(true);
     
    setTask(null);


    const restoredSec = loadCurrentSec(courseKey);
    setCurrentSec(restoredSec);
    currentSecRef.current = restoredSec;
    lastSaveSecRef.current = restoredSec;

    const cached = useCourseCacheStore.getState().cache[courseKey];
    if (cached && cached.course && cached.replays.length > 0) {
      setCourse(cached.course);
      setTranscripts(cached.transcripts);
      setKeypoints(cached.keypoints);
      setSummary(cached.summary);
      setMindmap(cached.mindmap);
      setCoursewarePages(cached.coursewarePages ?? []);
      setReplays(cached.replays);
      setSelectedReplayId(cached.selectedReplayId);
      setReplayVideoUrl(cached.replayVideoUrl);
      setActiveLectureId(cached.activeLectureId);
      setActiveTaskId(cached.activeTaskId);
      lastStepRef.current = cached.lastStep;
      setSidebarExpanded(cached.sidebarExpanded ?? true);
      setSplitRatio(cached.splitRatio ?? 0.66);
      setCardRatios(cached.cardRatios ?? { keypoints: 1, mindmap: 1, summary: 1.5 });
      setCardCollapsed(cached.cardCollapsed ?? { keypoints: false, mindmap: false, summary: false });
      setLoadingReplays(false);

      if (cached.activeLectureId) {
        setLoadingStream(cached.selectedReplayId ?? -1);
        refreshAll(cached.activeLectureId).finally(() => {
          if (!cancelled) setLoadingStream(null);
        });
      }

      if (cached.activeTaskId) {
        getTask(cached.activeTaskId)
          .then((t) => {
            if (cancelled) return;
            if (ACTIVE_STATUSES.has(t.status)) {
              setTask(t);
              lastStepRef.current = t.current_step ?? null;
            } else {
              setActiveTaskId(null);
              if (t.status !== 'succeeded') {
                setTask(null);
              }
            }
          })
          .catch(() => {
            if (!cancelled) setActiveTaskId(null);
          });
      }

      return () => {
        cancelled = true;
        saveCurrentSec(courseKey, currentSecRef.current);
      };
    }

    getCourse(courseKey).then((c) => { if (!cancelled) setCourse(c); }).catch(() => {});
    setLoadingReplays(true);

    const loadReplaysWithRetry = async (attempt = 0): Promise<void> => {
      try {
        const list = await fetchReplays(courseKey, true);
        if (cancelled) return;
        const reversed = [...list].reverse();
        setReplays(reversed);
        setLoadingReplays(false);
        if (reversed.length > 0) {
          const target = replayParam
            ? reversed.find(r => String(r.id) === replayParam)
            : null;
          const first = target || reversed[0];
          setSelectedReplayId(first.id);

          setLoadingStream(first.id);
          try {
            const res = await fetchReplayStream(courseKey, first.id);
            if (cancelled) return;
            const url = typeof res === 'string' ? res : (res?.video_url || '');
            if (url) setReplayVideoUrl(url);
          } catch (err: any) {
            if (cancelled) return;
            const msg = err?.response?.data?.detail || err?.response?.data?.message || '获取视频流失败';
            toast.error(typeof msg === 'string' ? msg : '获取视频流失败');
          }
          if (cancelled) return;
          const lid = first.lecture_id;
          if (lid) {
            setActiveLectureId(lid);
            const overview = await refreshAll(lid);
            if (cancelled) return;
            const latest = overview?.task ?? null;
            watchTask(latest);
          }
          if (!cancelled) setLoadingStream(null);
        }
      } catch {
        if (cancelled) return;
        if (attempt < 3) {
          setTimeout(() => { if (!cancelled) loadReplaysWithRetry(attempt + 1); }, 3000);
        } else {
          setLoadingReplays(false);
        }
      }
    };
    loadReplaysWithRetry();

    return () => {
      cancelled = true;
      setActiveTaskId(null);
      saveCurrentSec(courseKey, currentSecRef.current);
    };
  }, [courseKey, refreshAll, watchTask]);


  // 业务状态变化时同步写入缓存（currentSec 高频变化，单独处理不进此 effect）
  useEffect(() => {
    if (course || transcripts.length > 0 || replays.length > 0) {
      useCourseCacheStore.getState().patch(courseKey, {
        course, transcripts, keypoints, summary, mindmap, coursewarePages,
        replays, selectedReplayId, replayVideoUrl,
        activeLectureId, activeTaskId,
        lastStep: lastStepRef.current,
        sidebarExpanded, splitRatio, cardRatios, cardCollapsed,
      });
    }
  }, [course, transcripts, keypoints, summary, mindmap, coursewarePages, replays, selectedReplayId, replayVideoUrl, activeLectureId, activeTaskId, sidebarExpanded, splitRatio, cardRatios, cardCollapsed, courseKey]);

  // 浏览器刷新/关闭前保存播放进度
  useEffect(() => {
    const handler = () => saveCurrentSec(courseKey, currentSecRef.current);
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [courseKey]);


  const handleTimeUpdate = useCallback((t: number) => {
    setCurrentSec(t);
    currentSecRef.current = t;
    if (t - lastSaveSecRef.current >= 1) {
      lastSaveSecRef.current = t;
      saveCurrentSec(courseKey, t);
    }
  }, [courseKey]);

  const handlePlayerPlay = useCallback(() => {
    setIsPlaying(true);
    if (!autoParse) return;
    const r = replays.find((rp) => rp.id === selectedReplayId);
    if (!r || !r.lecture_id) return;
    const current = useTaskStore.getState().task;
    const isActive = current != null && ACTIVE_STATUSES.has(current.status) && current.lecture_id === r.lecture_id;
    if (isActive) return;
    const hasResult = keypoints.length > 0 || !!summary || !!mindmap;
    if (hasResult) return;
    enqueueParse(r);
  }, [autoParse, selectedReplayId, replays, keypoints, summary, mindmap]);

  const handlePlayerPause = useCallback(() => {
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    if (!autoParse || !isPlaying) return;
    const r = replays.find((rp) => rp.id === selectedReplayId);
    if (!r || !r.lecture_id) return;
    const current = useTaskStore.getState().task;
    const isActive = current != null && ACTIVE_STATUSES.has(current.status) && current.lecture_id === r.lecture_id;
    if (isActive) return;
    const hasResult = keypoints.length > 0 || !!summary || !!mindmap;
    if (hasResult) return;
    enqueueParse(r);
  }, [autoParse, isPlaying]);

  // 点击回放项：加载视频 + 对应 AI 解析
  const handleSelectReplay = async (r: Replay) => {
    if (loadingStreamRef.current !== null) {
      pendingReplayRef.current = r;
      return;
    }
    setSelectedReplayId(r.id);
    setCurrentSec(0);
    currentSecRef.current = 0;
    lastSaveSecRef.current = 0;
    saveCurrentSec(courseKey, 0);
    setReplayVideoUrl('');
    const lid = r.lecture_id ?? null;

    loadingStreamRef.current = r.id;
    setLoadingStream(r.id);

    const streamPromise = fetchReplayStream(courseKey, r.id).catch((err: any) => {
      const msg = err?.response?.data?.detail || err?.response?.data?.message || '获取视频流失败';
      toast.error(typeof msg === 'string' ? msg : '获取视频流失败');
      return null;
    });
    const overviewPromise = lid ? refreshAll(lid) : Promise.resolve(null);
    const [res, overview] = await Promise.all([streamPromise, overviewPromise]);

    const url = typeof res === 'string' ? res : (res?.video_url || '');

    setReplayVideoUrl(url);
    if (!url) toast.error('未获取到视频地址');
    loadingStreamRef.current = null;
    setLoadingStream(null);

    if (lid) {
      setActiveLectureId(lid);
      const latest = overview?.task ?? null;
      if (latest && ACTIVE_STATUSES.has(latest.status)) {
        watchTask(latest);
      } else {
        setTask(null);
      }

    } else {
      setTranscripts([]);
      setKeypoints([]);
      setSummary(null);
      setMindmap(null);
      setCoursewarePages([]);
      setTask(null);
      setActiveLectureId(null);
      setActiveTaskId(null);
    }

    const pending = pendingReplayRef.current;
    if (pending) {
      pendingReplayRef.current = null;
      handleSelectReplay(pending);
    }
  };

  useEffect(() => {
    if (!replayParam || replays.length === 0) return;
    const target = replays.find(r => String(r.id) === replayParam);
    if (target && target.id !== selectedReplayId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      handleSelectReplay(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replayParam, replays]);


  const handleSplitMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    splitDragging.current = true;
    const container = e.currentTarget.parentElement;
    if (!container) return;


    const onMove = (ev: MouseEvent) => {
      if (!splitDragging.current || !container) return;
      const rect = container.getBoundingClientRect();
      const ratio = (ev.clientX - rect.left) / rect.width;
      setSplitRatio(Math.min(0.85, Math.max(0.3, ratio)));
    };
    const onUp = () => {
      splitDragging.current = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };


  // 右侧卡片间拖拽调整高度
  const handleCardResizeMouseDown = (
    e: React.MouseEvent,
    upperKey: 'keypoints' | 'mindmap',
    lowerKey: 'mindmap' | 'summary',
  ) => {
    // 两侧任一卡片已收起时不响应拖拽
    if (cardCollapsed[upperKey] || cardCollapsed[lowerKey]) return;
    e.preventDefault();
    const container = rightColumnRef.current;
    if (!container) return;

    const startY = e.clientY;
    const containerHeight = container.parentElement?.getBoundingClientRect().height || container.getBoundingClientRect().height || 600;
    const startUpper = cardRatios[upperKey];
    const startLower = cardRatios[lowerKey];
    const totalRatio = startUpper + startLower;
    const totalAllRatio = cardRatios.keypoints + cardRatios.mindmap + cardRatios.summary;
    const minRatio = 0.2;

    const onMove = (ev: MouseEvent) => {
      const deltaY = ev.clientY - startY;
      // flexGrow 比例到像素映射：像素变化 ≈ 可用空间 × (ratioDelta / totalAllRatio)
      // 反推：ratioDelta = deltaY × totalAllRatio / containerHeight
      const ratioDelta = deltaY * totalAllRatio / containerHeight;

      let newUpper = startUpper + ratioDelta;
      let newLower = startLower - ratioDelta;

      if (newUpper < minRatio) {
        newUpper = minRatio;
        newLower = totalRatio - minRatio;
      }
      if (newLower < minRatio) {
        newLower = minRatio;
        newUpper = totalRatio - minRatio;
      }

      setCardRatios((prev) => ({ ...prev, [upperKey]: newUpper, [lowerKey]: newLower }));
    };

    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
  };

  const videoUrl = replayVideoUrl || '';
  const isLoading = loadingReplays || loadingStream !== null;
  const hasParseResult = keypoints.length > 0 || !!summary || !!mindmap;
  const isPlatformCourse = course?.source === 'platform';
  const coursewareReady = coursewarePages.length > 0;
  const allParsed = transcripts.length > 0 && keypoints.length > 0 && !!summary && !!mindmap && coursewareReady;
  const hasSomeResult = transcripts.length > 0 || hasParseResult;
  const hasReplays = replays.length > 0;
  const currentTask = useTaskStore((s) => s.task);
  const selectedReplay = replays.find((rp) => rp.id === selectedReplayId);
  const isCurrentReplayParsing = currentTask != null
    && currentTask.lecture_id === selectedReplay?.lecture_id
    && (ACTIVE_STATUSES.has(currentTask.status)
        || currentTask.sub_progress?.courseware?.status === 'courseware_running');

  return (
    <SeekContext.Provider value={seek}>
      <div className="relative h-full overflow-hidden">
        <CourseSidebar selectedReplayId={selectedReplayId} expanded={sidebarExpanded} onExpandedChange={setSidebarExpanded} replays={replays} courseLoading={isLoading} />
        <div className="h-full overflow-y-auto space-y-6 py-6 pr-6 transition-[margin-left] duration-300" style={{ marginLeft: sidebarExpanded ? '22.5rem' : '1.5rem' }}>
        <div className="flex items-center gap-4 min-w-0">
            {!course ? (
              <>
                <Skeleton className="h-8 w-64" />
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-7 w-24 ml-auto rounded-lg" />
              </>
            ) : (
            <>
              <h1 className="text-2xl font-bold truncate">
                {isPlatformCourse
                  ? (course?.title ?? '课程详情')
                  : (selectedReplay?.teach_time_str || course?.title || '课程详情')}
              </h1>
              {isPlatformCourse ? (
                course?.teacher_name && (
                  <span className="text-base text-gray-500 dark:text-gray-400 shrink-0">
                    {course.teacher_name}
                  </span>
                )
              ) : (
                <span className="text-base text-gray-500 dark:text-gray-400 shrink-0">
                  {course?.title}
                </span>
              )}
              {isLoading ? (
                <Skeleton className="h-7 w-24 ml-auto shrink-0 rounded-lg" />
              ) : (
                <button
                  onClick={() => {
                    console.log('[解析按钮] 点击:', {
                      isCurrentReplayParsing,
                      selectedReplayId,
                      hasSomeResult,
                      allParsed,
                      parseStarting,
                      currentTask: useTaskStore.getState().task,
                      selectedReplay,
                      activeTasks: useTaskStore.getState().activeTasks,
                    });
                    if (isCurrentReplayParsing) {
                      handleCancelParse();
                    } else {
                      const r = replays.find((rp) => rp.id === selectedReplayId);
                      console.log('[解析按钮] 找到 replay:', r);
                      if (r) enqueueParse(r);
                    }
                  }}
                  disabled={!selectedReplayId || parseStarting || (allParsed && !isCurrentReplayParsing)}
                  className={`ml-auto shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm transition-colors disabled:opacity-40 ${
                    isCurrentReplayParsing
                      ? 'bg-danger-50 dark:bg-danger-900/30 text-danger-600 dark:text-danger-300 hover:bg-danger-100 dark:hover:bg-danger-900/50'
                      : allParsed
                        ? 'bg-green-50 dark:bg-green-900/30 text-green-600 dark:text-green-300'
                        : 'bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-300 hover:bg-primary-100 dark:hover:bg-primary-900/50'
                  }`}
                  title={isCurrentReplayParsing ? "取消解析" : allParsed ? "已解析" : hasSomeResult ? "继续解析" : "解析"}
                >
                  {parseStarting ? (
                    <svg className="animate-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                    </svg>
                  ) : isCurrentReplayParsing ? (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="6" y="6" width="12" height="12" rx="2" />
                    </svg>
                  ) : allParsed ? (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  ) : null}
                  {parseStarting ? '任务创建中...' : isCurrentReplayParsing ? '取消解析' : allParsed ? '已解析' : hasSomeResult ? '继续解析' : '解析'}
                </button>
              )}
            </>
          )}
        </div>

        <div className="flex gap-0 lg:gap-0 items-stretch" style={{ minHeight: 0 }}>
          {/* 左侧：播放器 + 字幕 + 课程概览 */}
          <div
            className="space-y-4 min-w-0"
            style={{ width: (hasReplays || loadingReplays) ? `${splitRatio * 100}%` : '100%', paddingRight: '12px' }}
          >
            {isLoading ? (
              <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden bg-gray-25 dark:bg-gray-800">
                <div style={{ aspectRatio: '16 / 9' }} className="relative">
                  <PlayerSkeleton />
                </div>
              </div>
            ) : !hasReplays ? (
              <div className="flex items-center justify-center text-gray-400 dark:text-gray-500 text-sm" style={{ aspectRatio: '16 / 9' }}>
                暂无视频回放
              </div>
            ) : (
              <div ref={playerWrapRef} className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-800" style={{ colorScheme: 'light' }}>
                <Player src={videoUrl} transcripts={transcripts} loading={false} initialTime={currentSec} onTimeUpdate={handleTimeUpdate} onSeekReady={(s) => setSeek(() => s)} onPlay={handlePlayerPlay} onPause={handlePlayerPause} />
              </div>
            )}
            {isLoading ? (
              <Skeleton className="h-20 w-full rounded-lg" />
            ) : hasReplays ? (
              <Subtitle transcripts={transcripts} currentSec={currentSec} onRegenerate={() => handleRegenerate('transcript')} regenerating={regeneratingTarget === 'transcript'} lectureId={selectedReplay?.lecture_id} />
            ) : null}
            {isLoading ? (
              <div className="border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800">
                <div className="flex items-center gap-2 px-4 py-2 border-b dark:border-gray-700">
                  <Skeleton className="h-4 w-12" />
                  <Skeleton className="h-3 w-8" />
                </div>
                <div className="relative">
                  <div className="p-3" style={{ marginRight: '10rem' }}>
                    <Skeleton className="w-full aspect-[16/9] rounded" />
                  </div>
                  <div className="absolute top-0 right-0 bottom-0 w-40 border-l border-gray-200 dark:border-gray-700 p-2 flex flex-col gap-2">
                    <Skeleton className="h-[4.5rem] rounded" />
                    <Skeleton className="h-[4.5rem] rounded" />
                  </div>
                </div>
              </div>
            ) : hasReplays ? (
              coursewarePages.length > 0 ? (
                <Courseware
                  pages={coursewarePages}
                  currentSec={currentSec}

                  lectureId={selectedReplay?.lecture_id}
                  onRegenerate={() => handleRegenerate('courseware')}
                  regenerating={regeneratingTarget === 'courseware'}
                />

              ) : (
                <div className="border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800">
                  <div className="flex items-center gap-2 px-4 py-2 border-b dark:border-gray-700">
                    <span className="text-sm font-medium">课件</span>
                    <span className="text-[10px] text-accent-500 dark:text-accent-200 bg-accent-50 dark:bg-accent-700/30 px-1 rounded">Beta</span>
                    <span className="text-[10px] text-green-600 dark:text-green-300 bg-green-50 dark:bg-green-700/30 px-1 rounded">New</span>
                  </div>
                  <div className="flex items-center justify-center text-gray-400 dark:text-gray-500 text-sm" style={{ minHeight: '30rem' }}>
                    解析完成后自动提取
                  </div>
                </div>
              )
            ) : null}
          </div>

          {/* 可拖拽分隔条 */}
          {(hasReplays || loadingReplays) && (
            <div
              onMouseDown={handleSplitMouseDown}
              className="hidden lg:block shrink-0 w-px cursor-col-resize relative group"
              title="拖拽调整列宽"
            >
              <div className="absolute inset-y-0 -left-2 -right-2" />
              <div className="h-full w-px bg-transparent group-hover:bg-primary-400 dark:group-hover:bg-primary-500 transition-colors" />
            </div>
          )}

          {/* 右侧：重点 + 总结 */}
          {(hasReplays || loadingReplays) && (
            <div
              className="relative min-w-0"
              style={{ width: `${(1 - splitRatio) * 100}%` }}
            >
              <div ref={rightColumnRef} className="absolute inset-0 flex flex-col overflow-hidden" style={{ paddingLeft: '12px' }}>
                {isLoading ? (
                  <>
                    <div className="flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden min-h-0" style={{ flexGrow: 1, flexBasis: 0, minHeight: 120 }}>
                      <div className="flex items-center gap-2 px-4 py-2 border-b dark:border-gray-700 shrink-0">
                        <Skeleton className="h-4 w-20" />
                      </div>
                      <div className="flex-1 p-4 space-y-3 min-h-0">
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-4 w-5/6" />
                      </div>
                    </div>
                    <div className="shrink-0 h-3" />
                    <div className="flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden min-h-0" style={{ flexGrow: 1, flexBasis: 0, minHeight: 120 }}>
                      <div className="flex items-center gap-2 px-4 py-2 border-b dark:border-gray-700 shrink-0">
                        <Skeleton className="h-4 w-20" />
                      </div>
                      <div className="flex-1 p-2 min-h-0">
                        <Skeleton className="h-full w-full rounded" />
                      </div>
                    </div>
                    <div className="shrink-0 h-3" />
                    <div className="flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden min-h-0" style={{ flexGrow: 1.5, flexBasis: 0, minHeight: 120 }}>
                      <div className="flex items-center gap-2 px-4 py-2 border-b dark:border-gray-700 shrink-0">
                        <Skeleton className="h-4 w-20" />
                      </div>
                      <div className="flex-1 p-4 space-y-3 min-h-0">
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-2/3" />
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <Keypoints
                      keypoints={keypoints}
                      currentSec={currentSec}
                      onRegenerate={() => handleRegenerate('keypoints')}
                      regenerating={regeneratingTarget === 'keypoints'}
                      style={{ flexGrow: cardRatios.keypoints, flexBasis: 0, minHeight: '10rem' }}
                      collapsed={cardCollapsed.keypoints}
                      onCollapsedChange={() => toggleCardCollapsed('keypoints')}
                    />
                    <div
                      onMouseDown={(e) => handleCardResizeMouseDown(e, 'keypoints', 'mindmap')}
                      className="shrink-0 h-3 cursor-row-resize flex items-center justify-center group"
                      title="拖拽调整高度"
                    >
                      <div className="w-full h-px bg-transparent group-hover:bg-primary-400 dark:group-hover:bg-primary-500 transition-colors" />
                    </div>
                    {mindmap ? (
                      <MindmapView
                        mindmap={mindmap}
                        onRegenerate={() => handleRegenerate('mindmap')}
                        regenerating={regeneratingTarget === 'mindmap'}
                        style={{ flexGrow: cardRatios.mindmap, flexBasis: 0, minHeight: '10rem' }}
                        collapsed={cardCollapsed.mindmap}
                        onCollapsedChange={() => toggleCardCollapsed('mindmap')}
                      />
                    ) : (
                      <div
                        className={`flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden min-h-0 ${cardCollapsed.mindmap ? 'shrink-0' : ''}`}
                        style={cardCollapsed.mindmap ? undefined : { flexGrow: cardRatios.mindmap, flexBasis: '25rem', minHeight: '10rem' }}
                      >
                        <div className="flex items-center justify-between px-4 py-2 border-b dark:border-gray-700 shrink-0">
                          <span className="text-sm font-medium">思维导图</span>
                          <button
                            onClick={() => toggleCardCollapsed('mindmap')}
                            className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                          >
                            <svg
                              width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                              strokeLinecap="round" strokeLinejoin="round"
                              className={`transition-transform ${cardCollapsed.mindmap ? '' : 'rotate-180'}`}
                            >
                              <path d="M6 9l6 6 6-6" />
                            </svg>
                          </button>
                        </div>
                        {!cardCollapsed.mindmap && (
                          <div className="flex-1 flex items-center justify-center text-gray-400 dark:text-gray-500 text-sm min-h-0">解析完成后自动生成</div>
                        )}
                      </div>
                    )}
                    <div
                      onMouseDown={(e) => handleCardResizeMouseDown(e, 'mindmap', 'summary')}
                      className="shrink-0 h-3 cursor-row-resize flex items-center justify-center group"
                      title="拖拽调整高度"
                    >
                      <div className="w-full h-px bg-transparent group-hover:bg-primary-400 dark:group-hover:bg-primary-500 transition-colors" />
                    </div>
                    {summary ? (
                      <SummaryView
                        summary={summary}
                        onRegenerate={() => handleRegenerate('summary')}
                        regenerating={regeneratingTarget === 'summary'}
                        style={{ flexGrow: cardRatios.summary, flexBasis: 0, minHeight: '10rem' }}
                        collapsed={cardCollapsed.summary}
                        onCollapsedChange={() => toggleCardCollapsed('summary')}
                      />
                    ) : (
                      <div
                        className={`flex flex-col border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-25 dark:bg-gray-800 overflow-hidden min-h-0 ${cardCollapsed.summary ? 'shrink-0' : ''}`}
                        style={cardCollapsed.summary ? undefined : { flexGrow: cardRatios.summary, flexBasis: '25rem', minHeight: '10rem' }}
                      >
                        <div className="flex items-center justify-between px-4 py-2 border-b dark:border-gray-700 shrink-0">
                          <span className="text-sm font-medium">课程总结</span>
                          <button
                            onClick={() => toggleCardCollapsed('summary')}
                            className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                          >
                            <svg
                              width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                              strokeLinecap="round" strokeLinejoin="round"
                              className={`transition-transform ${cardCollapsed.summary ? '' : 'rotate-180'}`}
                            >
                              <path d="M6 9l6 6 6-6" />
                            </svg>
                          </button>
                        </div>
                        {!cardCollapsed.summary && (
                          <div className="flex-1 flex items-center justify-center text-gray-400 dark:text-gray-500 text-sm min-h-0">解析完成后自动生成</div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        </div>
      </div>

      {/* API Key 推荐弹窗 */}
      {showApiKeyRecommend && createPortal(
        <div
          className="fixed inset-0 z-[200] bg-black/10 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => {
            setShowApiKeyRecommend(false);
            const pending = pendingParseRef.current;
            if (pending) {
              pendingParseRef.current = null;
              startParse(pending.r, pending.force);
            }
          }}
        >
          <div
            className="bg-gray-25 dark:bg-gray-800 rounded-lg shadow-xl w-[420px] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">推荐配置自定义 API 密钥</h3>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-sm text-gray-600 dark:text-gray-300">
                您当前使用的是系统共享凭证，解析将以串行模式运行，速度较慢。
              </p>
              <p className="text-sm text-gray-600 dark:text-gray-300">
                配置 API 密钥后，解析请求不与其它用户抢占，可显著提升速度。网站仅调用免费模型，不会产生费用。
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-gray-200 dark:border-gray-700">
              <button
                onClick={() => {
                  setShowApiKeyRecommend(false);
                  const pending = pendingParseRef.current;
                  if (pending) {
                    pendingParseRef.current = null;
                    startParse(pending.r, pending.force);
                  }
                }}
                className="px-4 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              >
                暂时不用
              </button>
              <button
                onClick={() => {
                  setShowApiKeyRecommend(false);
                  setShowApiKeyModal(true);
                }}
                className="px-4 py-2 rounded-lg text-sm bg-primary-600 dark:bg-primary-500 text-white hover:bg-primary-700 dark:hover:bg-primary-600 transition-colors"
              >
                去配置
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* API Key 配置弹窗 */}
      <ApiKeyModal open={showApiKeyModal} onClose={() => {
        setShowApiKeyModal(false);
        const pending = pendingParseRef.current;
        if (pending) {
          pendingParseRef.current = null;
          startParse(pending.r, pending.force);
        }
      }} />
    </SeekContext.Provider>
  );
}
