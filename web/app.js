(function (global) {
  'use strict';

  const {
    StudySyncEngine,
    timeId,
    localDateStr,
    normalizeSyncCode,
    DEFAULT_SUPABASE_URL,
    DEFAULT_SUPABASE_KEY
  } = global.StudyFlowSync;

  const LS_KEY = 'studyflow_state_v1';
  const LS_OUTBOX_KEY = 'studyflow_outbox_v1';

  const SUBJECT_COLORS = ['#30BD19', '#1B412D', '#258F22', '#3B8F6E', '#5E8D6A', '#2D7D46'];

  function detectDeviceLabel() {
    if (global.StudyFlowNative && global.StudyFlowNative.getPlatform) {
      return global.StudyFlowNative.getPlatform();
    }
    const ua = navigator.userAgent || '';
    if (/HarmonyOS|ArkWeb|HUAWEI/i.test(ua)) return 'harmonyos-web';
    if (/Android/i.test(ua)) return 'android';
    if (/Windows/i.test(ua)) return 'windows';
    return 'web';
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatClock(totalSec) {
    const sec = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function formatDurationHM(totalSec) {
    const totalMin = Math.round(Math.max(0, totalSec) / 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h === 0) return `${m} 分钟`;
    if (m === 0) return `${h} 小时`;
    return `${h}h ${m}m`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function playForestChime() {
    try {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + idx * 0.16 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + idx * 0.16 + 0.65);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + idx * 0.16);
        osc.stop(ctx.currentTime + idx * 0.16 + 0.7);
      });
    } catch (_) {}
  }

  // Initial URL hash pairing check: #sync=SAGE-2027
  function consumeHashSyncCode() {
    const h = global.location.hash || '';
    const m = h.match(/(?:sync|code)=([A-Za-z0-9_-]{3,64})/);
    if (m) {
      try {
        history.replaceState(null, '', global.location.pathname + global.location.search);
      } catch (_) {}
      return normalizeSyncCode(m[1]);
    }
    return null;
  }

  const hashCode = consumeHashSyncCode();

  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    } catch (_) {
      return {};
    }
  })();

  function getOrGenerateDefaultCode() {
    if (global.__STUDYFLOW_DEFAULT_SYNC_CODE__) {
      return normalizeSyncCode(global.__STUDYFLOW_DEFAULT_SYNC_CODE__);
    }
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `QW-${rand}`;
  }

  const state = {
    page: 'timer', // 'timer' | 'notes' | 'stats' | 'sync'
    supabaseUrl: saved.supabaseUrl || DEFAULT_SUPABASE_URL,
    supabaseKey: saved.supabaseKey || DEFAULT_SUPABASE_KEY,
    syncCode: hashCode || saved.syncCode || getOrGenerateDefaultCode(),
    deviceLabel: detectDeviceLabel(),

    // Data synced with Supabase
    subjects: Array.isArray(saved.subjects) ? saved.subjects : [],
    sessions: Array.isArray(saved.sessions) ? saved.sessions : [],
    notes: Array.isArray(saved.notes) ? saved.notes : [],
    initializedDefaults: Boolean(saved.initializedDefaults),

    // Timer state: DEFAULT IS STOPWATCH (正向计时在默认第一位!)
    mode: saved.mode || 'stopwatch', // 'stopwatch' | 'pomodoro' | 'custom'
    pomodoroFocusMin: saved.pomodoroFocusMin || 25,
    pomodoroBreakMin: saved.pomodoroBreakMin || 5,
    isBreakPhase: false,
    customMin: saved.customMin || 45,
    selectedSubjectId: saved.selectedSubjectId || null,

    isRunning: Boolean(saved.isRunning),
    startedAtMs: saved.startedAtMs || null,
    accumulatedSec: saved.accumulatedSec || 0,
    sessionStartIso: saved.sessionStartIso || null,

    // UI transient states
    showSubjectManager: false,
    editingSubjectId: null,
    showManualLog: false,
    statsTab: 'today', // 'today' | 'total'
    trendDays: 7,
    noteFilter: 'all',
    noteSearch: '',
    activeNoteId: null,
    composerMode: null, // null | 'pdf' | 'image' | 'text' | 'edit'
    uploadProgress: 0,
    isUploading: false,
    pendingFile: null,
    activeBlobUrl: null,
    activeBlobPath: null,
    activeBlobMime: null,
    online: navigator.onLine
  };

  let tickTimer = null;
  let wakeLockObj = null;
  let toastTimeout = null;

  function persistLocal() {
    try {
      localStorage.setItem(
        LS_KEY,
        JSON.stringify({
          supabaseUrl: state.supabaseUrl,
          supabaseKey: state.supabaseKey,
          syncCode: state.syncCode,
          subjects: state.subjects,
          sessions: state.sessions,
          notes: state.notes,
          initializedDefaults: state.initializedDefaults,
          mode: state.mode,
          pomodoroFocusMin: state.pomodoroFocusMin,
          pomodoroBreakMin: state.pomodoroBreakMin,
          customMin: state.customMin,
          selectedSubjectId: state.selectedSubjectId,
          isRunning: state.isRunning,
          startedAtMs: state.startedAtMs,
          accumulatedSec: state.accumulatedSec,
          sessionStartIso: state.sessionStartIso
        })
      );
    } catch (_) {}
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      el.style.display = 'none';
    }, 2800);
  }

  // Offline outbox queue
  function enqueueOutbox(op) {
    try {
      const list = JSON.parse(localStorage.getItem(LS_OUTBOX_KEY) || '[]');
      list.push(op);
      localStorage.setItem(LS_OUTBOX_KEY, JSON.stringify(list.slice(-200)));
    } catch (_) {}
  }

  async function flushOutbox() {
    let list = [];
    try {
      list = JSON.parse(localStorage.getItem(LS_OUTBOX_KEY) || '[]');
    } catch (_) {}
    if (!list.length) return;
    const remaining = [];
    for (const item of list) {
      try {
        if (item.kind === 'upsertSubject') await syncEngine.upsertSubject(item.payload);
        else if (item.kind === 'deleteSubject') await syncEngine.deleteSubject(item.payload);
        else if (item.kind === 'upsertSession') await syncEngine.upsertSession(item.payload);
        else if (item.kind === 'deleteSession') await syncEngine.deleteSession(item.payload);
        else if (item.kind === 'upsertNote') await syncEngine.upsertNote(item.payload);
        else if (item.kind === 'deleteNote') await syncEngine.deleteNote(item.payload);
      } catch (_) {
        remaining.push(item);
      }
    }
    localStorage.setItem(LS_OUTBOX_KEY, JSON.stringify(remaining));
  }

  const syncEngine = new StudySyncEngine({
    url: state.supabaseUrl,
    key: state.supabaseKey,
    syncCode: state.syncCode,
    onStatusChange: (isOnline) => {
      state.online = isOnline;
      updateChromeStatus();
    },
    onRemoteChange: () => {
      pullFromCloud(true);
    }
  });

  function updateChromeStatus() {
    const railDot = document.getElementById('rail-dot');
    const railLabel = document.getElementById('rail-status-label');
    const headerText = document.getElementById('header-sync-text');
    const codeChip = document.getElementById('header-code-chip');

    if (railDot) railDot.className = 'status-dot' + (state.online ? '' : ' offline');
    if (railLabel) railLabel.textContent = state.online ? '已互通' : '离线缓存';
    if (headerText) {
      headerText.textContent = state.online
        ? `Supabase 实时互通 (${state.syncCode})`
        : `本地离线缓存模式 (${state.syncCode})`;
    }
    if (codeChip) codeChip.textContent = `配对码：${state.syncCode}`;
  }

  async function requestWakeLock(enable) {
    if (!navigator.wakeLock) return;
    try {
      if (enable && !wakeLockObj) {
        wakeLockObj = await navigator.wakeLock.request('screen');
        wakeLockObj.addEventListener('release', () => {
          wakeLockObj = null;
        });
      } else if (!enable && wakeLockObj) {
        await wakeLockObj.release();
        wakeLockObj = null;
      }
    } catch (_) {}
  }

  async function pullFromCloud(silent) {
    try {
      await flushOutbox();
      const data = await syncEngine.fetchAll();

      // Seed friendly initial subjects ONLY on brand-new sync space that has never been initialized
      if (data.subjects.length === 0 && data.sessions.length === 0 && data.notes.length === 0 && !state.initializedDefaults && state.subjects.length === 0) {
        const defaults = [
          { id: timeId('sub'), name: '高等数学', daily_goal_minutes: 120, color: '#30BD19', sort_order: 1 },
          { id: timeId('sub'), name: '线性代数', daily_goal_minutes: 60, color: '#1B412D', sort_order: 2 },
          { id: timeId('sub'), name: '考研英语', daily_goal_minutes: 60, color: '#258F22', sort_order: 3 },
          { id: timeId('sub'), name: '专业课', daily_goal_minutes: 90, color: '#3B8F6E', sort_order: 4 }
        ];
        state.subjects = defaults;
        state.selectedSubjectId = defaults[0].id;
        state.initializedDefaults = true;
        persistLocal();
        for (const s of defaults) {
          syncEngine.upsertSubject(s).catch(() => enqueueOutbox({ kind: 'upsertSubject', payload: s }));
        }
      } else {
        state.subjects = data.subjects;
        state.sessions = data.sessions;
        state.notes = data.notes;
        state.initializedDefaults = true;

        if (!state.subjects.some((s) => s.id === state.selectedSubjectId)) {
          state.selectedSubjectId = state.subjects[0] ? state.subjects[0].id : null;
        }
        if (data.liveTimer) {
          applyRemoteLiveTimer(data.liveTimer);
        }
        persistLocal();
      }

      updateChromeStatus();
      if (!state.composerMode && !state.showSubjectManager && !state.showManualLog) {
        render();
      } else {
        refreshClockDomOnly();
      }
      if (!silent) showToast('✓ 已与云端完成实时同步');
    } catch (_) {
      updateChromeStatus();
      if (!silent) showToast('当前处于离线模式，记录已保存在本机');
    }
  }

  function applyRemoteLiveTimer(lt) {
    // Sync live timer state across devices & Antigravity AI plugin
    const remoteUpdated = lt.updated_at ? new Date(lt.updated_at).getTime() : 0;
    if (!remoteUpdated) return;
    state.mode = lt.mode || state.mode || 'stopwatch';
    if (lt.subject_id && state.subjects.some((s) => s.id === lt.subject_id)) {
      state.selectedSubjectId = lt.subject_id;
    }
    state.isRunning = Boolean(lt.is_running);
    state.accumulatedSec = lt.accumulated_seconds || 0;
    state.startedAtMs = lt.is_running && lt.started_at ? new Date(lt.started_at).getTime() : null;
    if (lt.is_running && lt.started_at && !state.sessionStartIso) {
      state.sessionStartIso = lt.started_at;
    }
    if (lt.mode === 'custom' && lt.target_seconds > 0) {
      state.customMin = Math.round(lt.target_seconds / 60);
    }
    ensureTicker();
  }

  function getElapsedSeconds() {
    let elapsed = state.accumulatedSec || 0;
    if (state.isRunning && state.startedAtMs) {
      elapsed += Math.max(0, Math.floor((Date.now() - state.startedAtMs) / 1000));
    }
    return elapsed;
  }

  function getTargetSeconds() {
    if (state.mode === 'pomodoro') {
      return (state.isBreakPhase ? state.pomodoroBreakMin : state.pomodoroFocusMin) * 60;
    }
    if (state.mode === 'custom') {
      return state.customMin * 60;
    }
    return 0; // stopwatch
  }

  function getDisplaySeconds() {
    const elapsed = getElapsedSeconds();
    if (state.mode === 'stopwatch') return elapsed;
    return Math.max(0, getTargetSeconds() - elapsed);
  }

  function ensureTicker() {
    clearInterval(tickTimer);
    if (state.isRunning) {
      requestWakeLock(true);
      tickTimer = setInterval(() => {
        if (state.mode !== 'stopwatch') {
          const rem = getDisplaySeconds();
          if (rem <= 0) {
            handleCountdownCompleted();
            return;
          }
        }
        refreshClockDomOnly();
      }, 500);
    } else {
      requestWakeLock(false);
    }
  }

  function refreshClockDomOnly() {
    const clockEl = document.getElementById('live-clock-digits');
    const fsClockEl = document.getElementById('fs-clock-digits');
    const text = formatClock(getDisplaySeconds());
    if (clockEl) clockEl.textContent = text;
    if (fsClockEl) fsClockEl.textContent = text;
    if (state.isRunning) {
      const sub = getSelectedSubject();
      document.title = `${text} · ${sub ? sub.name : '专注中'} - 青雾学时`;
    } else {
      document.title = '青雾学时 · StudyFlow 多端学习计时与笔记';
    }
  }

  async function pushLiveTimerState() {
    const sub = getSelectedSubject();
    const payload = {
      is_running: state.isRunning,
      mode: state.mode,
      subject_id: sub ? sub.id : null,
      subject_name: sub ? sub.name : '',
      started_at: state.isRunning && state.startedAtMs ? new Date(state.startedAtMs).toISOString() : null,
      accumulated_seconds: state.accumulatedSec,
      target_seconds: getTargetSeconds(),
      active_device: state.deviceLabel
    };
    syncEngine.upsertLiveTimer(payload).catch(() => {});
  }

  function handleCountdownCompleted() {
    playForestChime();
    if (state.mode === 'pomodoro' && state.isBreakPhase) {
      state.isRunning = false;
      state.startedAtMs = null;
      state.accumulatedSec = 0;
      state.isBreakPhase = false;
      ensureTicker();
      persistLocal();
      pushLiveTimerState();
      showToast('🌿 休息结束！准备好可以开始下一轮专注');
      render();
      return;
    }

    const durationSec = getTargetSeconds();
    finishAndRecordSession(durationSec, state.mode === 'pomodoro');
  }

  function getSelectedSubject() {
    return state.subjects.find((s) => s.id === state.selectedSubjectId) || state.subjects[0] || null;
  }

  // ==================== Timer Actions ====================
  function startOrPauseTimer() {
    const sub = getSelectedSubject();
    if (!sub) {
      state.showSubjectManager = true;
      showToast('请先添加一个学习学科再开始计时');
      render();
      return;
    }

    if (!state.isRunning) {
      if ('Notification' in global && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      state.isRunning = true;
      state.startedAtMs = Date.now();
      if (!state.sessionStartIso) state.sessionStartIso = new Date().toISOString();
    } else {
      state.accumulatedSec = getElapsedSeconds();
      state.isRunning = false;
      state.startedAtMs = null;
    }
    ensureTicker();
    persistLocal();
    pushLiveTimerState();
    render();
  }

  function finishAndRecordSession(overrideSeconds, enterPomodoroBreak) {
    const sub = getSelectedSubject();
    const elapsed = overrideSeconds != null ? overrideSeconds : getElapsedSeconds();
    state.isRunning = false;
    state.startedAtMs = null;
    state.accumulatedSec = 0;
    ensureTicker();

    if (!sub || elapsed < 5) {
      state.sessionStartIso = null;
      persistLocal();
      pushLiveTimerState();
      if (elapsed > 0 && elapsed < 5) showToast('不足 5 秒的计时未计入统计');
      render();
      return;
    }

    const now = new Date();
    const session = {
      id: timeId('ses'),
      sync_code: state.syncCode,
      subject_id: sub.id,
      subject_name: sub.name,
      mode: state.mode,
      duration_seconds: elapsed,
      study_date: localDateStr(now),
      started_at: state.sessionStartIso || new Date(now.getTime() - elapsed * 1000).toISOString(),
      ended_at: now.toISOString(),
      device_name: state.deviceLabel,
      note: ''
    };
    state.sessionStartIso = null;
    state.sessions.unshift(session);

    if (enterPomodoroBreak) {
      state.isBreakPhase = true;
      showToast(`🍅 已完成 ${sub.name} ${formatDurationHM(elapsed)}！进入 ${state.pomodoroBreakMin} 分钟休息`);
    } else {
      playForestChime();
      showToast(`✓ 已计入「${sub.name}」${formatDurationHM(elapsed)}，三端已同步`);
    }

    if ('Notification' in global && Notification.permission === 'granted' && overrideSeconds != null) {
      try {
        new Notification('专注完成 · 青雾学时', {
          body: `${sub.name} 已记录 ${formatDurationHM(elapsed)}`
        });
      } catch (_) {}
    }

    persistLocal();
    syncEngine.upsertSession(session).catch(() => enqueueOutbox({ kind: 'upsertSession', payload: session }));
    pushLiveTimerState();
    render();
  }

  function resetTimer() {
    state.isRunning = false;
    state.startedAtMs = null;
    state.accumulatedSec = 0;
    state.sessionStartIso = null;
    state.isBreakPhase = false;
    ensureTicker();
    persistLocal();
    pushLiveTimerState();
    render();
  }

  function setMode(newMode) {
    if (state.isRunning || state.accumulatedSec > 0) {
      if (!confirm('当前计时正在进行中，切换模式将重置当前未结算的秒数，确定切换吗？')) return;
    }
    state.mode = newMode;
    state.isRunning = false;
    state.startedAtMs = null;
    state.accumulatedSec = 0;
    state.isBreakPhase = false;
    state.sessionStartIso = null;
    ensureTicker();
    persistLocal();
    pushLiveTimerState();
    render();
  }

  // ==================== Subject Self-Management (自由添加 / 改名 / 删除) ====================
  function selectSubject(id) {
    if (state.isRunning) {
      showToast('正在计时中，请先暂停/结算后再切换学科');
      return;
    }
    state.selectedSubjectId = id;
    persistLocal();
    render();
  }

  function saveSubjectFromForm() {
    const nameEl = document.getElementById('sub-form-name');
    const goalEl = document.getElementById('sub-form-goal');
    const name = nameEl ? nameEl.value.trim() : '';
    if (!name) {
      showToast('请输入学科名称');
      return;
    }
    const goal = Math.max(5, Math.min(1440, parseInt(goalEl ? goalEl.value : '60', 10) || 60));

    if (state.editingSubjectId) {
      const target = state.subjects.find((s) => s.id === state.editingSubjectId);
      if (target) {
        target.name = name;
        target.daily_goal_minutes = goal;
        persistLocal();
        syncEngine.upsertSubject(target).catch(() => enqueueOutbox({ kind: 'upsertSubject', payload: target }));
        showToast(`✓ 已更新学科「${name}」`);
      }
      state.editingSubjectId = null;
    } else {
      const newSub = {
        id: timeId('sub'),
        sync_code: state.syncCode,
        name,
        daily_goal_minutes: goal,
        color: SUBJECT_COLORS[state.subjects.length % SUBJECT_COLORS.length],
        sort_order: state.subjects.length + 1
      };
      state.subjects.push(newSub);
      state.selectedSubjectId = newSub.id;
      persistLocal();
      syncEngine.upsertSubject(newSub).catch(() => enqueueOutbox({ kind: 'upsertSubject', payload: newSub }));
      showToast(`✓ 已添加学科「${name}」`);
    }
    render();
  }

  function deleteSubject(id, evt) {
    if (evt) evt.stopPropagation();
    const target = state.subjects.find((s) => s.id === id);
    if (!target) return;
    if (state.isRunning && state.selectedSubjectId === id) {
      showToast('该学科正在计时中，请先停止计时再删除');
      return;
    }
    state.subjects = state.subjects.filter((s) => s.id !== id);
    if (state.selectedSubjectId === id) {
      state.selectedSubjectId = state.subjects[0] ? state.subjects[0].id : null;
    }
    if (state.editingSubjectId === id) state.editingSubjectId = null;
    persistLocal();
    syncEngine.deleteSubject(id).catch(() => enqueueOutbox({ kind: 'deleteSubject', payload: id }));
    showToast(`已删除学科「${target.name}」`);
    render();
  }

  function submitManualSession() {
    const subId = document.getElementById('manual-sub').value;
    const mins = parseInt(document.getElementById('manual-min').value, 10) || 0;
    const dateVal = document.getElementById('manual-date').value || localDateStr();
    const noteVal = document.getElementById('manual-note').value.trim();
    const sub = state.subjects.find((s) => s.id === subId);
    if (!sub || mins <= 0) {
      showToast('请选择学科并填写大于 0 的分钟数');
      return;
    }
    const now = new Date();
    const session = {
      id: timeId('ses'),
      sync_code: state.syncCode,
      subject_id: sub.id,
      subject_name: sub.name,
      mode: 'manual',
      duration_seconds: mins * 60,
      study_date: dateVal,
      started_at: now.toISOString(),
      ended_at: now.toISOString(),
      device_name: state.deviceLabel,
      note: noteVal
    };
    state.sessions.unshift(session);
    state.showManualLog = false;
    persistLocal();
    syncEngine.upsertSession(session).catch(() => enqueueOutbox({ kind: 'upsertSession', payload: session }));
    showToast(`✓ 已补录「${sub.name}」${mins} 分钟`);
    render();
  }

  function deleteSessionRecord(id) {
    state.sessions = state.sessions.filter((s) => s.id !== id);
    persistLocal();
    syncEngine.deleteSession(id).catch(() => enqueueOutbox({ kind: 'deleteSession', payload: id }));
    showToast('已删除该条学习记录');
    render();
  }

  // ==================== Notes & PDF / Image / Text Actions ====================
  function openNoteComposer(mode) {
    state.composerMode = mode;
    state.pendingFile = null;
    state.uploadProgress = 0;
    state.isUploading = false;
    render();
  }

  function handleFilePicked(file) {
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      showToast('单个文件最大支持 50 MB');
      return;
    }
    state.pendingFile = file;
    const titleInput = document.getElementById('note-form-title');
    if (titleInput && !titleInput.value.trim()) {
      titleInput.value = file.name;
    }
    const labelEl = document.getElementById('picked-file-label');
    if (labelEl) {
      labelEl.textContent = `已选择：${file.name} (${formatBytes(file.size)})`;
    }
  }

  async function saveNoteFromComposer() {
    if (state.isUploading) return;
    const subId = document.getElementById('note-form-subject').value;
    const title = document.getElementById('note-form-title').value.trim();
    const content = document.getElementById('note-form-content').value.trim();
    const sub = state.subjects.find((s) => s.id === subId);
    const subjectName = sub ? sub.name : '未分类';

    if (state.composerMode === 'edit') {
      const existing = state.notes.find((n) => n.id === state.activeNoteId);
      if (!existing) return;
      existing.title = title || existing.title;
      existing.content = content;
      existing.subject_id = sub ? sub.id : null;
      existing.subject_name = subjectName;
      existing.updated_at = new Date().toISOString();
      state.composerMode = null;
      persistLocal();
      syncEngine.upsertNote(existing).catch(() => enqueueOutbox({ kind: 'upsertNote', payload: existing }));
      showToast('✓ 笔记修改已保存并同步');
      render();
      return;
    }

    const noteType = state.composerMode === 'pdf' ? 'pdf' : state.composerMode === 'image' ? 'image' : 'text';
    if (noteType !== 'text' && !state.pendingFile) {
      showToast(noteType === 'pdf' ? '请先选择要上传的 PDF 文件' : '请先选择或粘贴要上传的图片');
      return;
    }
    if (!title && !state.pendingFile) {
      showToast('请填写笔记标题');
      return;
    }

    const noteId = timeId('note');
    let fileMeta = {};

    if (state.pendingFile) {
      try {
        state.isUploading = true;
        state.uploadProgress = 1;
        render();
        fileMeta = await syncEngine.uploadFile(state.pendingFile, noteId, (pct) => {
          state.uploadProgress = pct;
          const bar = document.getElementById('upload-progress-bar');
          const txt = document.getElementById('upload-progress-txt');
          if (bar) bar.style.width = `${pct}%`;
          if (txt) txt.textContent = `正在上传至云端存储... ${pct}%`;
        });
      } catch (err) {
        state.isUploading = false;
        showToast(err.message || '文件上传失败，请检查网络连接');
        render();
        return;
      }
    }

    const newNote = Object.assign(
      {
        id: noteId,
        sync_code: state.syncCode,
        subject_id: sub ? sub.id : null,
        subject_name: subjectName,
        note_type: noteType,
        title: title || (state.pendingFile ? state.pendingFile.name : '无标题笔记'),
        content,
        file_path: null,
        file_name: null,
        file_mime: null,
        file_size: null,
        source_device: state.deviceLabel,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      },
      fileMeta
    );

    state.isUploading = false;
    state.pendingFile = null;
    state.notes.unshift(newNote);
    state.activeNoteId = newNote.id;
    state.composerMode = null;
    persistLocal();

    syncEngine.upsertNote(newNote).catch(() => enqueueOutbox({ kind: 'upsertNote', payload: newNote }));
    showToast('✓ 笔记资料已上传并同步至三端');
    selectNote(newNote.id);
  }

  async function selectNote(id) {
    state.activeNoteId = id;
    state.composerMode = null;
    const note = state.notes.find((n) => n.id === id);
    if (state.activeBlobUrl && state.activeBlobPath !== (note && note.file_path)) {
      URL.revokeObjectURL(state.activeBlobUrl);
      state.activeBlobUrl = null;
      state.activeBlobPath = null;
    }
    render();
    if (note && note.file_path && state.activeBlobPath !== note.file_path) {
      try {
        const mime = note.file_mime || (note.note_type === 'pdf' ? 'application/pdf' : 'image/png');
        const blob = await syncEngine.getFileBlob(note.file_path, mime);
        state.activeBlobUrl = URL.createObjectURL(blob);
        state.activeBlobPath = note.file_path;
        state.activeBlobMime = mime;
        render();
      } catch (err) {
        showToast('加载云端附件失败：' + err.message);
      }
    }
  }

  async function deleteCurrentNote(id) {
    const note = state.notes.find((n) => n.id === id);
    if (!note) return;
    if (!confirm(`确定删除笔记「${note.title}」吗？`)) return;
    state.notes = state.notes.filter((n) => n.id !== id);
    if (state.activeNoteId === id) {
      state.activeNoteId = state.notes[0] ? state.notes[0].id : null;
    }
    persistLocal();
    syncEngine.deleteNote(note).catch(() => enqueueOutbox({ kind: 'deleteNote', payload: note }));
    showToast('已删除该笔记资料');
    render();
  }

  async function openExternalOrDownload(noteId) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note || !note.file_path) return;
    try {
      const mime = note.file_mime || (note.note_type === 'pdf' ? 'application/pdf' : 'application/octet-stream');
      const blob = await syncEngine.getFileBlob(note.file_path, mime);

      // Android native bridge support for system PDF viewer
      if (global.StudyFlowNative && global.StudyFlowNative.openFileBase64) {
        const reader = new FileReader();
        reader.onloadend = () => {
          const b64 = String(reader.result || '').split(',')[1] || '';
          global.StudyFlowNative.openFileBase64(b64, note.file_name || note.title, mime);
        };
        reader.readAsDataURL(blob);
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = note.file_name || note.title;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
    } catch (err) {
      showToast('下载文件失败：' + err.message);
    }
  }

  function openFullscreenReader(noteId) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note || !state.activeBlobUrl) return;
    const modal = document.getElementById('fullscreen-reader');
    const sub = getSelectedSubject();
    modal.style.display = 'flex';
    modal.innerHTML = `
      <div class="fullscreen-bar">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;">
          <span class="badge-type ${note.note_type === 'pdf' ? 'badge-pdf' : 'badge-image'}">${note.note_type.toUpperCase()}</span>
          <strong style="font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(note.title)}</strong>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-shrink:0;">
          <div style="display:flex;align-items:center;gap:8px;background:rgba(48,189,25,0.18);border:1px solid rgba(48,189,25,0.4);padding:5px 12px;border-radius:999px;font-size:13px;">
            <span>${sub ? escapeHtml(sub.name) : '计时'}</span>
            <strong id="fs-clock-digits" style="font-family:monospace;font-size:15px;">${formatClock(getDisplaySeconds())}</strong>
            <button onclick="App.toggleFromFullscreen()" style="color:#8EF27F;font-weight:700;font-size:12px;">
              ${state.isRunning ? '⏸ 暂停' : '▶ 开始计时'}
            </button>
          </div>
          <button class="btn-ghost-light" onclick="App.openExternalOrDownload('${note.id}')">下载 / 外部打开</button>
          <button class="btn-ghost-light" onclick="App.closeFullscreenReader()">✕ 退出全屏</button>
        </div>
      </div>
      <div style="flex:1;background:#1B2820;display:flex;align-items:center;justify-content:center;overflow:auto;">
        ${
          note.note_type === 'pdf'
            ? `<iframe src="${state.activeBlobUrl}" style="width:100%;height:100%;border:none;background:#FFFFFF;"></iframe>`
            : `<img src="${state.activeBlobUrl}" alt="${escapeHtml(note.title)}" style="max-width:96%;max-height:94%;object-fit:contain;border-radius:8px;" />`
        }
      </div>
    `;
  }

  function closeFullscreenReader() {
    const modal = document.getElementById('fullscreen-reader');
    if (modal) {
      modal.style.display = 'none';
      modal.innerHTML = '';
    }
  }

  // ==================== Analytics Calculations (当日 + 累计总时长 + 按实际打卡天数有效日均) ====================
  function computeAnalytics() {
    const todayStr = localDateStr();
    let totalSec = 0;
    let todaySec = 0;
    let todayCount = 0;
    const activeDates = new Set();
    const todayBySubName = {};
    const totalBySubName = {};
    const byDateSec = {};

    // Pre-fill current subjects with 0 so every active subject shows up cleanly
    state.subjects.forEach((s) => {
      todayBySubName[s.name] = 0;
      totalBySubName[s.name] = 0;
    });

    state.sessions.forEach((ses) => {
      const dur = Number(ses.duration_seconds) || 0;
      if (dur <= 0) return;
      totalSec += dur;
      const d = ses.study_date || (ses.started_at ? ses.started_at.slice(0, 10) : todayStr);
      activeDates.add(d);
      byDateSec[d] = (byDateSec[d] || 0) + dur;

      // Match live subject name if subject still exists, otherwise keep snapshot name
      const liveSub = ses.subject_id ? state.subjects.find((x) => x.id === ses.subject_id) : null;
      const sName = liveSub ? liveSub.name : ses.subject_name || '未分类';

      totalBySubName[sName] = (totalBySubName[sName] || 0) + dur;
      if (d === todayStr) {
        todaySec += dur;
        todayCount += 1;
        todayBySubName[sName] = (todayBySubName[sName] || 0) + dur;
      }
    });

    const activeDaysCount = activeDates.size;
    // 严格按用户选定口径：总时长 ÷ 实际有学习记录的天数
    const effectiveAvgSec = activeDaysCount > 0 ? totalSec / activeDaysCount : 0;

    // Build N-day trend ending today
    const trend = [];
    const now = new Date();
    for (let i = state.trendDays - 1; i >= 0; i--) {
      const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = localDateStr(dt);
      const label = i === 0 ? '今日' : `${dt.getMonth() + 1}/${dt.getDate()}`;
      trend.push({
        date: key,
        label,
        isToday: i === 0,
        seconds: byDateSec[key] || 0
      });
    }

    return {
      todayStr,
      todaySec,
      todayCount,
      totalSec,
      activeDaysCount,
      effectiveAvgSec,
      todayBySubName,
      totalBySubName,
      trend
    };
  }

  // ==================== SVG Semi-Circular Gauge ====================
  function renderSemiGauge(percent, caption) {
    const clamped = Math.min(100, Math.max(0, Math.round(percent)));
    const r = 58;
    const circ = Math.PI * r;
    const offset = circ * (1 - clamped / 100);
    return `
      <div style="display:flex;flex-direction:column;align-items:center;padding-top:6px;">
        <svg viewBox="0 0 148 88" style="width:168px;height:98px;overflow:visible;">
          <path d="M 16 76 A 58 58 0 0 1 132 76" fill="none" stroke="#C5D5C9" stroke-width="12" stroke-linecap="round"/>
          <path d="M 16 76 A 58 58 0 0 1 132 76" fill="none" stroke="#30BD19" stroke-width="12" stroke-linecap="round"
            stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
            style="transition:stroke-dashoffset 0.45s ease;"/>
          <text x="74" y="60" text-anchor="middle" fill="#1B412D" font-size="23" font-weight="800">${clamped}%</text>
          <text x="74" y="79" text-anchor="middle" fill="#557260" font-size="12">${escapeHtml(caption)}</text>
        </svg>
      </div>
    `;
  }

  // ==================== Views ====================
  function renderTimerPage(stats) {
    const sub = getSelectedSubject();
    const subTodaySec = sub ? stats.todayBySubName[sub.name] || 0 : 0;
    const subTotalSec = sub ? stats.totalBySubName[sub.name] || 0 : 0;
    const subGoalSec = sub ? (sub.daily_goal_minutes || 60) * 60 : 3600;
    const pct = sub && subGoalSec > 0 ? (subTodaySec / subGoalSec) * 100 : 0;

    const pillsHtml =
      state.subjects.length === 0
        ? `<div style="width:100%;padding:14px;border-radius:14px;background:#E3EEE6;border:1px dashed #93B29D;font-size:13px;color:#4B6755;text-align:center;">
             当前暂无学科，点击右上角「+ 添加 / 管理学科」创建你的专属学习学科
           </div>`
        : state.subjects
            .map((s) => {
              const active = sub && s.id === sub.id;
              return `
                <div class="subject-pill ${active ? 'active' : ''}" onclick="App.selectSubject('${s.id}')">
                  <span class="subject-dot" style="background:${active ? '#30BD19' : escapeHtml(s.color || '#5B8068')};"></span>
                  <span>${escapeHtml(s.name)}</span>
                  <button class="pill-del-btn" title="直接删除此学科" onclick="App.deleteSubject('${s.id}', event)">×</button>
                </div>
              `;
            })
            .join('');

    const editingSub = state.editingSubjectId
      ? state.subjects.find((s) => s.id === state.editingSubjectId)
      : null;

    const managerDrawer = state.showSubjectManager
      ? `
        <div style="margin-top:12px;padding:13px;border-radius:14px;background:#EDF5EF;border:1px solid #B5CABB;display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;">
            <strong>${editingSub ? '修改学科：' + escapeHtml(editingSub.name) : '+ 添加自定义学科'}</strong>
            <button style="font-size:12px;color:#557260;" onclick="App.toggleSubjectManager()">收起</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="sub-form-name" class="input-field" style="flex:1;min-width:130px;" type="text"
              placeholder="输入学科名称（如：控制工程 / 政治）" value="${editingSub ? escapeHtml(editingSub.name) : ''}"
              onkeydown="if(event.key==='Enter')App.saveSubjectFromForm()" />
            <input id="sub-form-goal" class="input-field" style="width:110px;" type="number" min="5" max="1440"
              placeholder="目标(分钟)" value="${editingSub ? editingSub.daily_goal_minutes : 90}"
              onkeydown="if(event.key==='Enter')App.saveSubjectFromForm()" />
            <button class="btn-green-sm" onclick="App.saveSubjectFromForm()">
              ${editingSub ? '保存修改' : '确认添加'}
            </button>
          </div>
          ${
            state.subjects.length > 0
              ? `<div style="display:flex;flex-direction:column;gap:6px;border-top:1px solid #CFE0D3;padding-top:8px;">
                  ${state.subjects
                    .map(
                      (s) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;background:#E2EDE5;padding:7px 10px;border-radius:10px;font-size:12px;">
                      <span><strong>${escapeHtml(s.name)}</strong> <span style="color:#557260;">· 目标 ${s.daily_goal_minutes}分/天</span></span>
                      <span style="display:flex;gap:6px;">
                        <button class="btn-soft" style="padding:4px 9px;" onclick="App.editSubject('${s.id}')">改名/目标</button>
                        <button class="btn-danger-sm" onclick="App.deleteSubject('${s.id}', event)">删除</button>
                      </span>
                    </div>`
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>
      `
      : '';

    const modeDesc =
      state.mode === 'stopwatch'
        ? '默认正向计时 · 从 00:00 自由累计，点击「结束并计入」按实际时长写入当前学科'
        : state.mode === 'pomodoro'
        ? `${state.isBreakPhase ? '🌿 休息放松中' : '🍅 番茄专注中'} · ${state.pomodoroFocusMin}分钟专注 + ${state.pomodoroBreakMin}分钟休息`
        : `🎯 自定义倒计时 · 本次单科目标 ${state.customMin} 分钟`;

    const hasProgress = state.isRunning || state.accumulatedSec > 0;
    const relatedNotesCount = sub ? state.notes.filter((n) => n.subject_id === sub.id).length : state.notes.length;

    return `
      <div class="bento-grid">
        <!-- 左栏：自主管理学科 + 半圆目标仪表盘 -->
        <div class="col-5 mist-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:16px;">
          <div style="display:flex;flex-direction:column;gap:14px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div>
                <div style="font-size:12px;color:#587462;font-weight:600;">当前学习学科</div>
                <div style="font-size:20px;font-weight:800;margin-top:2px;">${sub ? escapeHtml(sub.name) : '请先添加学科'}</div>
              </div>
              ${
                sub
                  ? `<span style="background:#D1E4D5;color:#1B412D;padding:5px 11px;border-radius:999px;font-size:12px;font-weight:700;">
                       每日目标 ${sub.daily_goal_minutes} 分钟
                     </span>`
                  : ''
              }
            </div>

            <div style="border-top:1px solid var(--mist-line);padding-top:12px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;">
                <span style="font-size:12px;font-weight:700;color:#486452;">选择学科（点 × 可直接删）</span>
                <button class="btn-green-sm" onclick="App.toggleSubjectManager()">
                  ${state.showSubjectManager ? '完成管理' : '+ 添加 / 管理学科'}
                </button>
              </div>
              <div class="pills-wrap">${pillsHtml}</div>
              ${managerDrawer}
            </div>

            ${
              sub
                ? `<div style="border-top:1px solid var(--mist-line);padding-top:12px;display:flex;flex-direction:column;gap:6px;font-size:13px;color:#4D6957;">
                     <div style="display:flex;justify-content:space-between;">
                       <span>本学科今日已学</span>
                       <strong style="color:#1B412D;">${formatDurationHM(subTodaySec)}</strong>
                     </div>
                     <div style="display:flex;justify-content:space-between;">
                       <span>本学科历史累计</span>
                       <strong style="color:#1B412D;">${(subTotalSec / 3600).toFixed(1)} 小时</strong>
                     </div>
                   </div>`
                : ''
            }
          </div>

          <div style="border-top:1px solid var(--mist-line);padding-top:8px;">
            ${renderSemiGauge(pct, sub ? '本学科今日目标完成度' : '添加学科后开启目标追踪')}
          </div>
        </div>

        <!-- 右栏：深森林绿焦点计时横幅 + 正向计时置首分段条 + 辅助指标卡 -->
        <div class="col-7" style="display:flex;flex-direction:column;justify-content:space-between;gap:16px;">
          <div class="forest-banner">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:18px;">
              <div style="display:flex;flex-direction:column;gap:8px;">
                <div style="display:inline-flex;align-items:center;gap:8px;align-self:flex-start;padding:4px 12px;border-radius:999px;background:rgba(48,189,25,0.2);color:#92F483;font-size:12px;font-weight:700;">
                  <span style="width:8px;height:8px;border-radius:50%;background:#30BD19;"></span>
                  <span>${sub ? '当前专注：' + escapeHtml(sub.name) : '等待添加学科'}</span>
                </div>
                <div id="live-clock-digits" class="clock-digits">${formatClock(getDisplaySeconds())}</div>
                <div style="font-size:12px;color:#A7C3B1;">${escapeHtml(modeDesc)}</div>
              </div>

              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:10px;">
                <button class="cta-bright" onclick="App.startOrPauseTimer()">
                  <span>${state.isRunning ? '⏸ 暂停计时' : state.accumulatedSec > 0 ? '▶ 继续专注' : '▶ 开始专注'}</span>
                </button>

                ${
                  hasProgress
                    ? `<div style="display:flex;gap:8px;">
                         ${
                           !state.isBreakPhase
                             ? `<button class="btn-ghost-light" style="border-color:rgba(142,242,127,0.5);color:#9BF58E;" onclick="App.finishNow()">
                                  ✓ 结束并计入时长
                                </button>`
                             : ''
                         }
                         <button class="btn-ghost-light" onclick="App.resetTimer()">↺ 放弃重置</button>
                       </div>`
                    : ''
                }

                ${
                  !hasProgress && state.mode === 'custom'
                    ? `<div style="display:flex;align-items:center;gap:6px;">
                         <button class="btn-ghost-light" style="padding:5px 11px;" onclick="App.adjustCustom(-10)">-10m</button>
                         <button class="btn-ghost-light" style="padding:5px 11px;" onclick="App.adjustCustom(-5)">-5m</button>
                         <button class="btn-ghost-light" style="padding:5px 11px;" onclick="App.adjustCustom(5)">+5m</button>
                         <button class="btn-ghost-light" style="padding:5px 11px;" onclick="App.adjustCustom(15)">+15m</button>
                       </div>`
                    : ''
                }

                ${
                  !hasProgress && state.mode === 'pomodoro'
                    ? `<div style="display:flex;align-items:center;gap:6px;font-size:12px;">
                         <button class="btn-ghost-light" style="padding:4px 10px;" onclick="App.setPomodoroPreset(25,5)">25+5</button>
                         <button class="btn-ghost-light" style="padding:4px 10px;" onclick="App.setPomodoroPreset(45,10)">45+10</button>
                         <button class="btn-ghost-light" style="padding:4px 10px;" onclick="App.setPomodoroPreset(60,10)">60+10</button>
                       </div>`
                    : ''
                }
              </div>
            </div>
          </div>

          <!-- 模式切换条：正向计时固定排在默认第一位！ -->
          <div class="mist-card" style="display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
              <div>
                <div style="font-size:14px;font-weight:800;">计时模式（默认正向计时在首位）</div>
                <div style="font-size:12px;color:#587462;margin-top:2px;">支持刷题不限时正向累计、番茄循环与自定义目标倒计时</div>
              </div>
              <button class="btn-soft" onclick="App.toggleManualLog()">
                ${state.showManualLog ? '收起补录' : '+ 手动补录时长'}
              </button>
            </div>

            <div class="tab-track cols-3">
              <button class="tab-item ${state.mode === 'stopwatch' ? 'active' : ''}" onclick="App.setMode('stopwatch')">⏱ 正向计时 (默认)</button>
              <button class="tab-item ${state.mode === 'pomodoro' ? 'active' : ''}" onclick="App.setMode('pomodoro')">🍅 番茄倒计时</button>
              <button class="tab-item ${state.mode === 'custom' ? 'active' : ''}" onclick="App.setMode('custom')">🎯 自定义倒计时</button>
            </div>

            ${
              state.showManualLog
                ? `<div style="padding:12px;border-radius:14px;background:#EDF5EF;border:1px solid #B7CBBc;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                     <select id="manual-sub" class="input-field" style="width:auto;min-width:120px;">
                       ${state.subjects.map((s) => `<option value="${s.id}" ${sub && sub.id === s.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}
                     </select>
                     <input id="manual-min" type="number" min="1" max="720" value="45" class="input-field" style="width:105px;" placeholder="分钟数" />
                     <input id="manual-date" type="date" value="${stats.todayStr}" class="input-field" style="width:145px;" />
                     <input id="manual-note" type="text" class="input-field" style="flex:1;min-width:140px;" placeholder="可选备注（如：忘开计时器）" />
                     <button class="btn-green-sm" onclick="App.submitManualSession()">保存补录</button>
                   </div>`
                : ''
            }
          </div>

          <!-- 底部三张雾绿指标快览卡片 -->
          <div class="metrics-row">
            <div class="mist-subcard" style="display:flex;flex-direction:column;justify-content:space-between;min-height:104px;cursor:pointer;" onclick="App.setPage('stats')">
              <span style="font-size:12px;color:#587462;font-weight:600;">📅 当日已学总计</span>
              <div>
                <div style="font-size:19px;font-weight:800;">${formatDurationHM(stats.todaySec)}</div>
                <div style="font-size:12px;color:#587462;margin-top:2px;">今日专注 ${stats.todayCount} 次 →</div>
              </div>
            </div>

            <div class="mist-subcard" style="display:flex;flex-direction:column;justify-content:space-between;min-height:104px;cursor:pointer;" onclick="App.setPage('notes')">
              <span style="font-size:12px;color:#587462;font-weight:600;">📝 学科资料与笔记</span>
              <div>
                <div style="font-size:19px;font-weight:800;">${relatedNotesCount} 份资料</div>
                <div style="font-size:12px;color:#239114;font-weight:600;margin-top:2px;">传 PDF / 图片 / 文字 →</div>
              </div>
            </div>

            <div class="mist-subcard" style="display:flex;flex-direction:column;justify-content:space-between;min-height:104px;cursor:pointer;" onclick="App.setPage('stats')">
              <span style="font-size:12px;color:#587462;font-weight:600;">⚡ 有效日均时长</span>
              <div>
                <div style="font-size:19px;font-weight:800;">${(stats.effectiveAvgSec / 3600).toFixed(1)} 小时/天</div>
                <div style="font-size:12px;color:#587462;margin-top:2px;">累计 ${stats.activeDaysCount} 个有效打卡日</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderNotesPage() {
    const kw = state.noteSearch.trim().toLowerCase();
    const filtered = state.notes.filter((n) => {
      if (state.noteFilter !== 'all') {
        if (state.noteFilter === 'unassigned' && n.subject_id) return false;
        if (state.noteFilter !== 'unassigned' && n.subject_id !== state.noteFilter) return false;
      }
      if (kw) {
        const hay = `${n.title} ${n.content || ''} ${n.subject_name || ''}`.toLowerCase();
        return hay.includes(kw);
      }
      return true;
    });

    const activeNote = filtered.find((n) => n.id === state.activeNoteId) || filtered[0] || null;
    if (activeNote && state.activeNoteId !== activeNote.id && !state.composerMode) {
      setTimeout(() => selectNote(activeNote.id), 0);
    }

    const filterButtons = [
      { id: 'all', name: `全部 (${state.notes.length})` },
      ...state.subjects.map((s) => ({
        id: s.id,
        name: s.name
      }))
    ]
      .map((f) => {
        const active = state.noteFilter === f.id;
        return `<button onclick="App.setNoteFilter('${f.id}')" style="padding:6px 13px;border-radius:999px;font-size:12px;font-weight:700;background:${active ? '#1B412D' : '#D1E0D4'};color:${active ? '#FFFFFF' : '#1B412D'};">${escapeHtml(f.name)}</button>`;
      })
      .join('');

    const badgeFor = (t) =>
      t === 'pdf'
        ? '<span class="badge-type badge-pdf">PDF</span>'
        : t === 'image'
        ? '<span class="badge-type badge-image">图片</span>'
        : '<span class="badge-type badge-text">文字</span>';

    const listHtml =
      filtered.length === 0
        ? `<div style="padding:28px 14px;text-align:center;font-size:13px;color:#587462;">
             当前筛选下还没有资料笔记。<br/>点击上方按钮上传 <strong>PDF、错题图片或写文字笔记</strong>，也可在聊天框直接让 Antigravity 帮你上传！
           </div>`
        : filtered
            .map((n) => {
              const isSel = activeNote && activeNote.id === n.id && !state.composerMode;
              const liveSub = n.subject_id ? state.subjects.find((s) => s.id === n.subject_id) : null;
              const subLabel = liveSub ? liveSub.name : n.subject_name || '未分类';
              const dateText = (n.created_at || '').slice(0, 10);
              return `
                <div class="note-item ${isSel ? 'active' : ''}" onclick="App.selectNote('${n.id}')">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <strong style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(n.title)}</strong>
                    ${badgeFor(n.note_type)}
                  </div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;margin-top:5px;color:${isSel ? '#A9C6B3' : '#577361'};">
                    <span>${escapeHtml(subLabel)}</span>
                    <span>${escapeHtml(dateText)}</span>
                  </div>
                </div>
              `;
            })
            .join('');

    const editNote = state.composerMode === 'edit' ? state.notes.find((n) => n.id === state.activeNoteId) : null;

    let rightHtml = '';
    if (state.composerMode) {
      const isFile = state.composerMode === 'pdf' || state.composerMode === 'image';
      const acceptAttr = state.composerMode === 'pdf' ? 'application/pdf,.pdf' : 'image/*';
      const selectedSubId = editNote ? editNote.subject_id : state.selectedSubjectId;
      rightHtml = `
        <div class="mist-card" style="display:flex;flex-direction:column;gap:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:16px;">
              ${
                state.composerMode === 'pdf'
                  ? '📄 上传 PDF 讲义 / 教材 / 试卷'
                  : state.composerMode === 'image'
                  ? '🖼️ 上传图片 / 错题拍图（支持 Ctrl+V 粘贴截图）'
                  : state.composerMode === 'edit'
                  ? '✏️ 编辑笔记内容'
                  : '✍️ 新建文字学习笔记'
              }
            </strong>
            <button class="btn-soft" onclick="App.cancelComposer()">返回预览</button>
          </div>

          <div style="display:grid;grid-template-columns:1fr 2fr;gap:10px;">
            <select id="note-form-subject" class="input-field">
              <option value="">未分类 / 通用</option>
              ${state.subjects
                .map(
                  (s) =>
                    `<option value="${s.id}" ${s.id === selectedSubId ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
                )
                .join('')}
            </select>
            <input id="note-form-title" class="input-field" type="text"
              value="${editNote ? escapeHtml(editNote.title) : ''}"
              placeholder="${isFile ? '选择文件后自动填入标题（也可自定义）' : '输入笔记标题...'}" />
          </div>

          ${
            isFile
              ? `<label class="drop-zone" id="file-drop-zone">
                   <input type="file" accept="${acceptAttr}" style="display:none;" onchange="App.onFileInputChange(this)" />
                   <div style="font-size:14px;font-weight:800;color:#1B412D;">
                     点击选择本地 ${state.composerMode === 'pdf' ? 'PDF 文档' : '图片 (JPG/PNG/WebP)'} 或直接拖入此处
                   </div>
                   <div id="picked-file-label" style="font-size:12px;color:#4D6A58;margin-top:6px;">
                     ${
                       state.pendingFile
                         ? `已选择：${escapeHtml(state.pendingFile.name)} (${formatBytes(state.pendingFile.size)})`
                         : '单个文件最大 50 MB · 上传后自动同步至电脑、安卓手机与鸿蒙平板'
                     }
                   </div>
                 </label>`
              : ''
          }

          ${
            state.isUploading
              ? `<div style="display:flex;flex-direction:column;gap:6px;">
                   <div id="upload-progress-txt" style="font-size:12px;font-weight:700;color:#1B412D;">正在上传至云端存储... ${state.uploadProgress}%</div>
                   <div style="height:8px;border-radius:999px;background:#C8D8CC;overflow:hidden;">
                     <div id="upload-progress-bar" style="height:100%;width:${state.uploadProgress}%;background:#30BD19;transition:width 0.2s;"></div>
                   </div>
                 </div>`
              : ''
          }

          <textarea id="note-form-content" class="input-field" rows="7"
            placeholder="输入文字笔记、重点总结或对该 PDF/图片的阅读批注...">${editNote ? escapeHtml(editNote.content || '') : ''}</textarea>

          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button class="btn-soft" onclick="App.cancelComposer()">取消</button>
            <button class="cta-bright" style="padding:10px 22px;" onclick="App.saveNoteFromComposer()">
              ${state.isUploading ? '上传同步中...' : '保存并同步至三端'}
            </button>
          </div>
        </div>
      `;
    } else if (activeNote) {
      const liveSub = activeNote.subject_id ? state.subjects.find((s) => s.id === activeNote.subject_id) : null;
      const subName = liveSub ? liveSub.name : activeNote.subject_name || '未分类';
      const blobReady = state.activeBlobUrl && state.activeBlobPath === activeNote.file_path;

      rightHtml = `
        <div class="mist-card" style="display:flex;flex-direction:column;gap:14px;min-height:420px;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:10px;border-bottom:1px solid var(--mist-line);padding-bottom:12px;">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                ${badgeFor(activeNote.note_type)}
                <span style="font-size:17px;font-weight:800;">${escapeHtml(activeNote.title)}</span>
              </div>
              <div style="font-size:12px;color:#587462;margin-top:5px;">
                学科：<strong>${escapeHtml(subName)}</strong>
                ${activeNote.file_size ? ` · ${formatBytes(activeNote.file_size)}` : ''}
                · 来源：${escapeHtml(activeNote.source_device || 'web')}
                · ${(activeNote.created_at || '').slice(0, 16).replace('T', ' ')}
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${
                activeNote.file_path && blobReady
                  ? `<button class="btn-green-sm" onclick="App.openFullscreenReader('${activeNote.id}')">⛶ 全屏边看边计时</button>`
                  : ''
              }
              ${
                activeNote.file_path
                  ? `<button class="btn-soft" onclick="App.openExternalOrDownload('${activeNote.id}')">⬇ 下载 / 外部阅读</button>`
                  : ''
              }
              <button class="btn-soft" onclick="App.openNoteComposer('edit')">编辑文字</button>
              <button class="btn-danger-sm" onclick="App.deleteCurrentNote('${activeNote.id}')">删除</button>
            </div>
          </div>

          ${
            activeNote.note_type === 'pdf' && activeNote.file_path
              ? blobReady
                ? `<div style="display:flex;flex-direction:column;gap:8px;">
                     <iframe class="pdf-frame" src="${state.activeBlobUrl}"></iframe>
                     <div style="font-size:12px;color:#587462;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                       <span>💡 平板/电脑可直接在此滑动翻页，或点右上角「全屏边看边计时」</span>
                       <span style="cursor:pointer;color:#1B412D;font-weight:700;" onclick="App.openExternalOrDownload('${activeNote.id}')">若手机内置视窗不支持内嵌 PDF，点此用系统阅读器打开 →</span>
                     </div>
                   </div>`
                : `<div style="padding:36px;text-align:center;background:#E4EFE7;border-radius:14px;font-size:13px;color:#4B6755;">正在从云端加载并缓存 PDF 文档...</div>`
              : ''
          }

          ${
            activeNote.note_type === 'image' && activeNote.file_path
              ? blobReady
                ? `<div style="background:#E4EFE7;padding:12px;border-radius:14px;text-align:center;">
                     <img src="${state.activeBlobUrl}" alt="${escapeHtml(activeNote.title)}"
                       onclick="App.openFullscreenReader('${activeNote.id}')"
                       style="max-width:100%;max-height:420px;border-radius:10px;cursor:zoom-in;object-fit:contain;" />
                   </div>`
                : `<div style="padding:36px;text-align:center;background:#E4EFE7;border-radius:14px;font-size:13px;color:#4B6755;">正在加载高清图片...</div>`
              : ''
          }

          ${
            activeNote.content
              ? `<div style="background:#F3F8F4;border:1px solid #C9D9CD;border-radius:14px;padding:15px;font-size:14px;line-height:1.7;white-space:pre-wrap;color:#1B412D;">${escapeHtml(activeNote.content)}</div>`
              : activeNote.note_type === 'text'
              ? `<div style="font-size:13px;color:#587462;">（暂无正文内容，点击右上角「编辑文字」补充）</div>`
              : ''
          }
        </div>
      `;
    } else {
      rightHtml = `
        <div class="mist-card" style="min-height:320px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:12px;">
          <div style="font-size:16px;font-weight:800;">选择左侧笔记或上传新学习资料</div>
          <div style="font-size:13px;color:#587462;max-width:380px;line-height:1.6;">
            支持上传 <strong>PDF 教材讲义</strong>、<strong>图片错题截图</strong> 或 <strong>文字总结</strong>，自动按学科归档并在电脑、安卓手机、鸿蒙平板间实时同步。
          </div>
        </div>
      `;
    }

    return `
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div class="forest-banner" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;">
          <div>
            <div style="font-size:17px;font-weight:800;">学习笔记与资料库（PDF · 图片 · 文字）</div>
            <div style="font-size:12px;color:#A8C3B2;margin-top:3px;">三端云存储互通 · 平板可边看 PDF 边悬浮正计时 · 也支持让 Antigravity 插件直接帮你传资料</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button class="cta-bright" style="padding:9px 18px;font-size:13px;" onclick="App.openNoteComposer('pdf')">+ 上传 PDF</button>
            <button class="btn-ghost-light" onclick="App.openNoteComposer('image')">+ 上传图片</button>
            <button class="btn-ghost-light" onclick="App.openNoteComposer('text')">+ 写文字笔记</button>
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
          <div style="display:flex;flex-wrap:wrap;gap:6px;">${filterButtons}</div>
          <input type="search" class="input-field" style="max-width:240px;padding:7px 12px;"
            placeholder="搜索笔记标题或内容..." value="${escapeHtml(state.noteSearch)}"
            oninput="App.onNoteSearch(this.value)" />
        </div>

        <div class="bento-grid">
          <div class="col-5 mist-card" style="display:flex;flex-direction:column;gap:8px;max-height:580px;overflow-y:auto;">
            ${listHtml}
          </div>
          <div class="col-7">${rightHtml}</div>
        </div>
      </div>
    `;
  }

  function renderStatsPage(stats) {
    const isToday = state.statsTab === 'today';
    const mapObj = isToday ? stats.todayBySubName : stats.totalBySubName;
    const denom = isToday ? stats.todaySec : stats.totalSec;
    const entries = Object.entries(mapObj).sort((a, b) => b[1] - a[1]);

    const subjectRows =
      entries.length === 0
        ? `<div style="padding:26px 10px;text-align:center;font-size:13px;color:#587462;">暂无学科学习数据，开始一次专注计时后即可自动生成</div>`
        : entries
            .map(([name, sec], idx) => {
              const share = denom > 0 ? Math.round((sec / denom) * 100) : 0;
              const valStr = isToday ? formatDurationHM(sec) : `${(sec / 3600).toFixed(1)} 小时`;
              const c = SUBJECT_COLORS[idx % SUBJECT_COLORS.length];
              return `
                <div style="display:flex;flex-direction:column;gap:5px;">
                  <div style="display:flex;justify-content:space-between;font-size:13px;">
                    <span style="font-weight:700;display:flex;align-items:center;gap:7px;">
                      <i style="width:9px;height:9px;border-radius:50%;background:${c};display:inline-block;"></i>
                      ${escapeHtml(name)}
                    </span>
                    <span style="color:#486352;"><strong>${valStr}</strong> (${share}%)</span>
                  </div>
                  <div style="height:8px;border-radius:999px;background:#C7D7CB;overflow:hidden;">
                    <div style="height:100%;width:${share}%;background:${c};border-radius:999px;transition:width 0.3s;"></div>
                  </div>
                </div>
              `;
            })
            .join('');

    const maxTrendSec = Math.max(...stats.trend.map((d) => d.seconds), stats.effectiveAvgSec, 3600);
    const barsHtml = stats.trend
      .map((d) => {
        const pct = Math.round((d.seconds / maxTrendSec) * 100);
        const hoursLabel = d.seconds > 0 ? (d.seconds / 3600).toFixed(1) + 'h' : '0';
        const highlight = d.isToday || (stats.effectiveAvgSec > 0 && d.seconds >= stats.effectiveAvgSec);
        return `
          <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0;">
            <span style="font-size:11px;font-weight:700;color:#1B412D;">${hoursLabel}</span>
            <div style="width:100%;height:152px;border-radius:12px;background:#CDDCD0;padding:4px;display:flex;align-items:flex-end;">
              <div style="width:100%;height:${Math.max(d.seconds > 0 ? 8 : 0, pct)}%;border-radius:8px;background:${highlight ? '#30BD19' : '#1B412D'};transition:height 0.35s;"></div>
            </div>
            <span style="font-size:11px;font-weight:${d.isToday ? '800' : '600'};color:${d.isToday ? '#1B412D' : '#53705E'};">${escapeHtml(d.label)}</span>
          </div>
        `;
      })
      .join('');

    const todaySessions = state.sessions.filter((s) => s.study_date === stats.todayStr);
    const todayLogHtml =
      todaySessions.length === 0
        ? `<div style="font-size:13px;color:#587462;padding:8px 0;">今日还没有已结算的计时记录</div>`
        : todaySessions
            .slice(0, 15)
            .map(
              (s) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;border-radius:11px;background:#E2EDE5;font-size:12px;">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <strong style="color:#1B412D;font-size:13px;">${escapeHtml(s.subject_name)}</strong>
                  <span style="color:#239114;font-weight:700;">+${formatDurationHM(s.duration_seconds)}</span>
                  <span style="color:#587462;">${s.mode === 'stopwatch' ? '正计时' : s.mode === 'pomodoro' ? '番茄钟' : s.mode === 'custom' ? '自定义' : '手动补录'}</span>
                  ${s.note ? `<span style="color:#4B6755;">· ${escapeHtml(s.note)}</span>` : ''}
                </div>
                <button class="btn-danger-sm" onclick="App.deleteSessionRecord('${s.id}')">删除</button>
              </div>
            `
            )
            .join('');

    return `
      <div style="display:flex;flex-direction:column;gap:18px;">
        <!-- 顶部深森林绿核心卡片：当日时长 + 累计总时长 + 有效日均时长 -->
        <div class="forest-banner stats-cards-3">
          <div style="padding:14px;border-radius:16px;background:rgba(48,189,25,0.18);border:1px solid rgba(48,189,25,0.36);">
            <div style="font-size:12px;color:#9CF490;font-weight:700;">📅 当日学习时长（今日）</div>
            <div style="font-size:30px;font-weight:800;font-family:monospace;margin-top:6px;">${formatDurationHM(stats.todaySec)}</div>
            <div style="font-size:12px;color:#C4DFCB;margin-top:4px;">今日已完成 ${stats.todayCount} 次专注记录</div>
          </div>

          <div style="padding:10px 6px;">
            <div style="font-size:12px;color:#9EC0AB;font-weight:600;">📚 累计学习总时长</div>
            <div style="font-size:30px;font-weight:800;font-family:monospace;margin-top:6px;">
              ${(stats.totalSec / 3600).toFixed(1)} <span style="font-size:14px;font-weight:500;">小时</span>
            </div>
            <div style="font-size:12px;color:#A9C4B3;margin-top:4px;">累计打卡 ${stats.activeDaysCount} 个有效学习日</div>
          </div>

          <div style="padding:10px 6px;">
            <div style="font-size:12px;color:#9EC0AB;font-weight:600;">⚡ 有效日均时长</div>
            <div style="font-size:30px;font-weight:800;font-family:monospace;margin-top:6px;color:#6CEB57;">
              ${(stats.effectiveAvgSec / 3600).toFixed(2)} <span style="font-size:14px;font-weight:500;color:#FFFFFF;">小时/天</span>
            </div>
            <div style="font-size:12px;color:#A9C4B3;margin-top:4px;">固定口径：总时长 ÷ 实际有记录天数</div>
          </div>
        </div>

        <!-- 精简双图：学科时长分布（默认当日各科，可切累计占比） + 每日学习趋势柱状图 -->
        <div class="bento-grid">
          <div class="col-5 mist-card" style="display:flex;flex-direction:column;gap:14px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <strong style="font-size:15px;">各学科时长分布</strong>
              <div class="tab-track cols-2" style="width:176px;">
                <button class="tab-item ${isToday ? 'active' : ''}" style="padding:5px 8px;font-size:12px;" onclick="App.setStatsTab('today')">当日各科</button>
                <button class="tab-item ${!isToday ? 'active' : ''}" style="padding:5px 8px;font-size:12px;" onclick="App.setStatsTab('total')">累计占比</button>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:12px;">${subjectRows}</div>
          </div>

          <div class="col-7 mist-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:14px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
              <div>
                <strong style="font-size:15px;">每日学习趋势</strong>
                <div style="font-size:12px;color:#587462;margin-top:2px;">今日与达到有效日均 (${(stats.effectiveAvgSec / 3600).toFixed(1)}h) 的日期以亮绿高亮</div>
              </div>
              <div class="tab-track cols-2" style="width:144px;">
                <button class="tab-item ${state.trendDays === 7 ? 'active' : ''}" style="padding:5px 8px;font-size:12px;" onclick="App.setTrendDays(7)">近 7 天</button>
                <button class="tab-item ${state.trendDays === 14 ? 'active' : ''}" style="padding:5px 8px;font-size:12px;" onclick="App.setTrendDays(14)">近 14 天</button>
              </div>
            </div>
            <div style="display:flex;align-items:flex-end;gap:8px;padding-top:6px;">${barsHtml}</div>
          </div>
        </div>

        <!-- 当日专注记录明细 -->
        <div class="mist-card" style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:14px;">📋 当日学习记录明细（${stats.todayStr}）</strong>
            <span style="font-size:12px;color:#587462;">共 ${todaySessions.length} 条</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:7px;">${todayLogHtml}</div>
        </div>
      </div>
    `;
  }

  function renderSyncPage() {
    const shareUrl = `${global.location.origin}${global.location.pathname}#sync=${encodeURIComponent(state.syncCode)}`;
    return `
      <div style="display:flex;flex-direction:column;gap:18px;">
        <div class="forest-banner" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:16px;">
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div style="font-size:12px;color:#93F485;font-weight:700;">☁️ Supabase 云数据库 + 文件云存储 · 毫秒级实时互通</div>
            <div style="font-size:22px;font-weight:800;">当前同步配对码：<span style="font-family:monospace;letter-spacing:1px;">${escapeHtml(state.syncCode)}</span></div>
            <div style="font-size:12px;color:#A8C3B2;">在电脑桌面应用、安卓手机 App、鸿蒙平板网页端输入同一个配对码，学科、学习时长与 PDF/图文笔记自动实时互通</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="cta-bright" style="padding:10px 20px;font-size:13px;" onclick="App.manualSync()">↻ 立即同步云端</button>
            <button class="btn-ghost-light" onclick="App.exportBackupJson()">导出 JSON 备份</button>
          </div>
        </div>

        <div class="bento-grid">
          <div class="col-6 col-5 mist-card" style="display:flex;flex-direction:column;gap:12px;">
            <strong style="font-size:15px;">🔑 修改或切换同步配对码</strong>
            <div style="font-size:12px;color:#587462;line-height:1.6;">
              无需注册账号密码，只要多台设备的配对码一致（不区分大小写，3~64位字母数字横线），就会连接到同一个加密隔离的学习空间。
            </div>
            <div style="display:flex;gap:8px;">
              <input id="sync-code-input" class="input-field" type="text" value="${escapeHtml(state.syncCode)}" placeholder="例如：SAGE-2027" />
              <button class="btn-green-sm" style="white-space:nowrap;padding:0 16px;" onclick="App.applyNewSyncCode()">保存并重连</button>
            </div>
            ${
              /^https?:/i.test(global.location.protocol)
                ? `<div style="border-top:1px solid var(--mist-line);padding-top:10px;font-size:12px;color:#4D6A58;">
                     <div>鸿蒙平板一键配对直达网址：</div>
                     <div style="margin-top:6px;padding:8px 10px;border-radius:10px;background:#E2EDE5;word-break:break-all;font-family:monospace;color:#1B412D;">${escapeHtml(shareUrl)}</div>
                   </div>`
                : ''
            }
          </div>

          <div class="col-7 mist-card" style="display:flex;flex-direction:column;gap:12px;">
            <strong style="font-size:15px;">🤖 Antigravity 专属直连插件（study-flow）</strong>
            <div style="font-size:12px;color:#587462;">已为你配置好本地 Antigravity 插件（含 MCP 工具与 Skill），你可以直接在聊天框让我帮你操作本软件：</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;font-size:12px;">
              <div class="mist-subcard">
                <strong>📄 直传 PDF 与图片到笔记</strong>
                <div style="color:#557260;margin-top:4px;">“帮我把桌面上的高数讲义.pdf 传到高等数学笔记里”</div>
              </div>
              <div class="mist-subcard">
                <strong>📚 直接增删改学科</strong>
                <div style="color:#557260;margin-top:4px;">“帮我加一门机械控制学科，每日目标 90 分钟”</div>
              </div>
              <div class="mist-subcard">
                <strong>⏱ 远程开关计时与补录</strong>
                <div style="color:#557260;margin-top:4px;">“开始线性代数的正计时” / “帮我补录今天英语 50 分钟”</div>
              </div>
              <div class="mist-subcard">
                <strong>📊 读取当日与累计统计</strong>
                <div style="color:#557260;margin-top:4px;">“看看我今天各科学了多久，离有效日均还差多少”</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function render() {
    const container = document.getElementById('app-view');
    if (!container) return;

    const titles = {
      timer: '专注计时 · 默认正向计时',
      notes: '学习笔记 · PDF / 图片 / 文字云端库',
      stats: '学习统计 · 当日学情与有效日均',
      sync: '多端实时互通 · AI 直连插件'
    };
    const titleEl = document.getElementById('header-title');
    if (titleEl) titleEl.textContent = titles[state.page] || titles.timer;

    ['timer', 'notes', 'stats', 'sync'].forEach((p) => {
      const r = document.getElementById('rail-' + p);
      const d = document.getElementById('dock-' + p);
      if (r) r.classList.toggle('active', state.page === p);
      if (d) d.classList.toggle('active', state.page === p);
    });

    updateChromeStatus();
    const stats = computeAnalytics();

    if (state.page === 'timer') container.innerHTML = renderTimerPage(stats);
    else if (state.page === 'notes') container.innerHTML = renderNotesPage();
    else if (state.page === 'stats') container.innerHTML = renderStatsPage(stats);
    else container.innerHTML = renderSyncPage();

    bindDropZoneEvents();
    refreshClockDomOnly();
  }

  function bindDropZoneEvents() {
    const dz = document.getElementById('file-drop-zone');
    if (!dz) return;
    dz.ondragover = (e) => {
      e.preventDefault();
      dz.classList.add('dragover');
    };
    dz.ondragleave = () => dz.classList.remove('dragover');
    dz.ondrop = (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleFilePicked(e.dataTransfer.files[0]);
      }
    };
  }

  // Clipboard Ctrl+V screenshot paste directly into Notes page!
  global.addEventListener('paste', (evt) => {
    if (state.page !== 'notes') return;
    const items = (evt.clipboardData && evt.clipboardData.items) || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          const ext = item.type.split('/')[1] || 'png';
          const namedFile = new File([blob], `截图笔记_${localDateStr()}_${Date.now().toString().slice(-4)}.${ext}`, {
            type: item.type
          });
          if (state.composerMode !== 'image') {
            state.composerMode = 'image';
            render();
          }
          handleFilePicked(namedFile);
          showToast('📋 已从剪贴板捕获截图，点「保存并同步」即可上传');
        }
        break;
      }
    }
  });

  global.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshClockDomOnly();
      pullFromCloud(true);
    }
  });

  global.addEventListener('online', () => pullFromCloud(true));

  // Public controller
  global.App = {
    setPage(p) {
      state.page = p;
      render();
    },
    selectSubject,
    deleteSubject,
    toggleSubjectManager() {
      state.showSubjectManager = !state.showSubjectManager;
      state.editingSubjectId = null;
      render();
    },
    editSubject(id) {
      state.showSubjectManager = true;
      state.editingSubjectId = id;
      render();
    },
    saveSubjectFromForm,
    setMode,
    startOrPauseTimer,
    finishNow() {
      finishAndRecordSession(null, false);
    },
    resetTimer,
    adjustCustom(delta) {
      state.customMin = Math.max(5, Math.min(300, state.customMin + delta));
      persistLocal();
      render();
    },
    setPomodoroPreset(f, b) {
      state.pomodoroFocusMin = f;
      state.pomodoroBreakMin = b;
      persistLocal();
      showToast(`番茄钟已设为 ${f}分钟专注 + ${b}分钟休息`);
      render();
    },
    toggleManualLog() {
      state.showManualLog = !state.showManualLog;
      render();
    },
    submitManualSession,
    deleteSessionRecord,
    setStatsTab(t) {
      state.statsTab = t;
      render();
    },
    setTrendDays(n) {
      state.trendDays = n;
      render();
    },
    setNoteFilter(f) {
      state.noteFilter = f;
      render();
    },
    onNoteSearch(val) {
      state.noteSearch = val;
      render();
    },
    openNoteComposer,
    cancelComposer() {
      state.composerMode = null;
      state.pendingFile = null;
      render();
    },
    onFileInputChange(input) {
      if (input && input.files && input.files[0]) {
        handleFilePicked(input.files[0]);
      }
    },
    saveNoteFromComposer,
    selectNote,
    deleteCurrentNote,
    openExternalOrDownload,
    openFullscreenReader,
    closeFullscreenReader,
    toggleFromFullscreen() {
      startOrPauseTimer();
      const note = state.notes.find((n) => n.id === state.activeNoteId);
      if (note) openFullscreenReader(note.id);
    },
    manualSync() {
      pullFromCloud(false);
    },
    applyNewSyncCode() {
      const inp = document.getElementById('sync-code-input');
      const code = normalizeSyncCode(inp ? inp.value : '');
      if (code.length < 3 || code.length > 64) {
        showToast('配对码长度需在 3 到 64 个字符之间');
        return;
      }
      state.syncCode = code;
      persistLocal();
      syncEngine.setConfig({ syncCode: code });
      pullFromCloud(false);
    },
    exportBackupJson() {
      const blob = new Blob(
        [
          JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              syncCode: state.syncCode,
              subjects: state.subjects,
              sessions: state.sessions,
              notes: state.notes
            },
            null,
            2
          )
        ],
        { type: 'application/json' }
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `StudyFlow_备份_${state.syncCode}_${localDateStr()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  };

  // Boot
  if ('serviceWorker' in navigator && /^https?:/i.test(global.location.protocol)) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  render();
  ensureTicker();
  syncEngine.connectRealtime();
  pullFromCloud(true);

  // Periodic background sync safety net (every 12s while page visible)
  setInterval(() => {
    if (document.visibilityState === 'visible' && !state.isUploading) {
      pullFromCloud(true);
    }
  }, 12000);
})(window);
