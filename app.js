(() => {
  'use strict';

  const DURATIONS = {
    focus: 25 * 60,
    break: 5 * 60
  };

  const MODE_LABELS = {
    focus: 'Focus',
    break: 'Pause'
  };

  const STORAGE_KEY = 'pomodoro_app_v1';
  const RING_RADIUS = 100;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

  // DOM elements
  const body = document.body;
  const sessionCountEl = document.getElementById('session-count');
  const sessionUnitEl = document.getElementById('session-unit');
  const soundToggleBtn = document.getElementById('sound-toggle');
  const themeToggleBtn = document.getElementById('theme-toggle');
  const modeButtons = Array.from(document.querySelectorAll('.mode-btn'));
  const activeTaskLabelEl = document.getElementById('active-task-label');
  const ringProgressEl = document.getElementById('ring-progress');
  const timerDisplayEl = document.getElementById('timer-display');
  const timerStatusEl = document.getElementById('timer-status');
  const srAnnouncerEl = document.getElementById('sr-announcer');
  const startPauseBtn = document.getElementById('start-pause-btn');
  const resetBtn = document.getElementById('reset-btn');
  const tasksSummaryEl = document.getElementById('tasks-summary');
  const taskForm = document.getElementById('task-form');
  const taskInput = document.getElementById('task-input');
  const taskListEl = document.getElementById('task-list');
  const emptyStateEl = document.getElementById('empty-state');
  const tasksFooterEl = document.getElementById('tasks-footer');
  const clearCompletedBtn = document.getElementById('clear-completed-btn');

  // Helpers
  function getTodayKey() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function createId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function formatTime(totalSeconds) {
    const safeSeconds = Math.max(0, Math.floor(totalSeconds));
    const minutes = Math.floor(safeSeconds / 60);
    const seconds = safeSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function announce(message) {
    if (!srAnnouncerEl) return;
    srAnnouncerEl.textContent = '';
    requestAnimationFrame(() => {
      srAnnouncerEl.textContent = message;
    });
  }

  // Persisted state
  function loadState() {
    const today = getTodayKey();
    const fallback = {
      tasks: [],
      activeTaskId: null,
      sessions: { date: today, count: 0 },
      soundEnabled: true,
      theme: 'dark'
    };

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);

      const tasks = Array.isArray(parsed.tasks)
        ? parsed.tasks
            .filter((t) => t && typeof t.id === 'string' && typeof t.title === 'string')
            .map((t) => ({
              id: t.id,
              title: t.title.slice(0, 120),
              completed: Boolean(t.completed),
              createdAt: typeof t.createdAt === 'number' ? t.createdAt : Date.now()
            }))
        : [];

      const activeTaskId =
        typeof parsed.activeTaskId === 'string' &&
        tasks.some((t) => t.id === parsed.activeTaskId && !t.completed)
          ? parsed.activeTaskId
          : null;

      const sessions =
        parsed.sessions &&
        parsed.sessions.date === today &&
        typeof parsed.sessions.count === 'number' &&
        Number.isFinite(parsed.sessions.count) &&
        parsed.sessions.count >= 0
          ? { date: today, count: Math.floor(parsed.sessions.count) }
          : { date: today, count: 0 };

      const soundEnabled = typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true;
      const theme = parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'dark';

      return { tasks, activeTaskId, sessions, soundEnabled, theme };
    } catch {
      return fallback;
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage errors (private mode, quota exceeded)
    }
  }

  function ensureTodaySession() {
    const today = getTodayKey();
    if (state.sessions.date !== today) {
      state.sessions = { date: today, count: 0 };
      saveState();
    }
  }

  // Web Audio gentle 2-note chime
  let audioCtx = null;

  function playChime() {
    if (!state.soundEnabled) return;
    try {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextCtor) return;
      if (!audioCtx) {
        audioCtx = new AudioContextCtor();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      const now = audioCtx.currentTime;
      const notes = [
        { freq: 523.25, start: 0, duration: 0.28 },
        { freq: 659.25, start: 0.2, duration: 0.45 }
      ];

      notes.forEach(({ freq, start, duration }) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + start);

        gain.gain.setValueAtTime(0.0001, now + start);
        gain.gain.exponentialRampToValueAtTime(0.14, now + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);

        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + start);
        osc.stop(now + start + duration + 0.02);
      });
    } catch {
      // Ignore audio errors
    }
  }

  // Application state
  const state = loadState();
  let mode = 'focus';
  let remainingSeconds = DURATIONS.focus;
  let isRunning = false;
  let endTimeMs = null;
  let intervalId = null;
  let statusMessage = 'Prêt';

  // Ring setup
  ringProgressEl.style.strokeDasharray = `${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`;

  // Applique le thème courant sur l'élément racine et met à jour l'état du bouton
  function applyTheme() {
    const isLight = state.theme === 'light';
    document.documentElement.dataset.theme = state.theme;
    themeToggleBtn.setAttribute('aria-pressed', String(isLight));
    const label = isLight ? 'Passer en mode sombre' : 'Passer en mode clair';
    themeToggleBtn.setAttribute('aria-label', label);
    themeToggleBtn.title = label;
  }

  // Bascule entre mode sombre et mode clair puis enregistre la préférence
  function toggleTheme() {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    saveState();
    applyTheme();
    announce(state.theme === 'light' ? 'Mode clair activé.' : 'Mode sombre activé.');
  }

  // Rendering
  function renderHeader() {
    ensureTodaySession();
    const count = state.sessions.count;
    sessionCountEl.textContent = String(count);
    sessionUnitEl.textContent = count > 1 ? 'sessions' : 'session';

    soundToggleBtn.setAttribute('aria-pressed', String(state.soundEnabled));
    soundToggleBtn.setAttribute(
      'aria-label',
      state.soundEnabled ? 'Couper le son de fin de cycle' : 'Activer le son de fin de cycle'
    );
    soundToggleBtn.title = state.soundEnabled ? 'Couper le son' : 'Activer le son';
  }

  function renderTimer() {
    body.dataset.mode = mode;

    modeButtons.forEach((btn) => {
      const isCurrent = btn.dataset.mode === mode;
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-selected', String(isCurrent));
    });

    const formatted = formatTime(remainingSeconds);
    timerDisplayEl.textContent = formatted;
    timerStatusEl.textContent = statusMessage;

    const total = DURATIONS[mode];
    const ratio = total > 0 ? Math.max(0, Math.min(1, remainingSeconds / total)) : 0;
    ringProgressEl.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratio));

    startPauseBtn.textContent = isRunning ? 'Pause' : 'Démarrer';

    const isAtFullIdle = !isRunning && remainingSeconds === total;
    document.title = isAtFullIdle ? 'Pomodoro' : `${formatted} · ${MODE_LABELS[mode]}`;

    const activeTask = state.tasks.find((t) => t.id === state.activeTaskId && !t.completed);
    if (activeTask) {
      activeTaskLabelEl.textContent = activeTask.title;
      activeTaskLabelEl.classList.add('has-task');
    } else {
      activeTaskLabelEl.textContent = 'Aucune tâche sélectionnée';
      activeTaskLabelEl.classList.remove('has-task');
    }
  }

  function renderTasks() {
    const remainingCount = state.tasks.filter((t) => !t.completed).length;
    const completedCount = state.tasks.length - remainingCount;
    tasksSummaryEl.textContent =
      remainingCount > 1 ? `${remainingCount} restantes` : `${remainingCount} restante`;

    taskListEl.textContent = '';

    state.tasks.forEach((task) => {
      const li = document.createElement('li');
      li.className = 'task-item';
      if (task.completed) li.classList.add('is-completed');
      if (task.id === state.activeTaskId && !task.completed) li.classList.add('is-active');

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'task-checkbox';
      checkbox.checked = task.completed;
      checkbox.setAttribute(
        'aria-label',
        task.completed ? `Marquer "${task.title}" comme non terminée` : `Marquer "${task.title}" comme terminée`
      );
      checkbox.addEventListener('change', () => toggleTask(task.id));

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'task-select-btn';
      selectBtn.disabled = task.completed;
      if (!task.completed) {
        selectBtn.setAttribute(
          'aria-pressed',
          String(task.id === state.activeTaskId)
        );
        selectBtn.title =
          task.id === state.activeTaskId
            ? 'Retirer de la tâche active'
            : 'Définir comme tâche active';
      }
      selectBtn.addEventListener('click', () => selectActiveTask(task.id));

      const dot = document.createElement('span');
      dot.className = 'task-active-dot';
      dot.setAttribute('aria-hidden', 'true');

      const titleSpan = document.createElement('span');
      titleSpan.className = 'task-title';
      titleSpan.textContent = task.title;

      selectBtn.appendChild(dot);
      selectBtn.appendChild(titleSpan);

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'task-delete-btn';
      deleteBtn.setAttribute('aria-label', `Supprimer "${task.title}"`);
      deleteBtn.title = 'Supprimer';
      deleteBtn.textContent = '×';
      deleteBtn.addEventListener('click', () => deleteTask(task.id));

      li.appendChild(checkbox);
      li.appendChild(selectBtn);
      li.appendChild(deleteBtn);
      taskListEl.appendChild(li);
    });

    emptyStateEl.hidden = state.tasks.length > 0;
    tasksFooterEl.hidden = completedCount === 0;
  }

  // Timer actions
  function stopInterval() {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    endTimeMs = null;
  }

  function completeCycle() {
    stopInterval();
    isRunning = false;
    playChime();

    if (mode === 'focus') {
      ensureTodaySession();
      state.sessions.count += 1;
      saveState();
      renderHeader();
      mode = 'break';
      remainingSeconds = DURATIONS.break;
      statusMessage = 'Session terminée — place à la pause';
      announce('Session de focus terminée. Place à la pause de 5 minutes.');
    } else {
      mode = 'focus';
      remainingSeconds = DURATIONS.focus;
      statusMessage = 'Pause terminée — prêt pour un focus';
      announce('Pause terminée. Prêt pour une session de focus de 25 minutes.');
    }

    renderTimer();
  }

  function tick() {
    if (!isRunning || endTimeMs === null) return;
    const nextRemaining = Math.max(0, Math.ceil((endTimeMs - Date.now()) / 1000));
    if (nextRemaining !== remainingSeconds) {
      remainingSeconds = nextRemaining;
      renderTimer();
    }
    if (nextRemaining <= 0) {
      completeCycle();
    }
  }

  function startTimer() {
    if (isRunning) return;
    if (remainingSeconds <= 0) {
      remainingSeconds = DURATIONS[mode];
    }
    isRunning = true;
    endTimeMs = Date.now() + remainingSeconds * 1000;
    statusMessage = mode === 'focus' ? 'En cours…' : 'Pause en cours…';
    intervalId = setInterval(tick, 250);
    announce(mode === 'focus' ? 'Minuteur focus démarré.' : 'Pause démarrée.');
    renderTimer();
  }

  function pauseTimer() {
    if (!isRunning) return;
    if (endTimeMs !== null) {
      remainingSeconds = Math.max(0, Math.ceil((endTimeMs - Date.now()) / 1000));
    }
    stopInterval();
    isRunning = false;
    statusMessage = 'En pause';
    announce('Minuteur en pause.');
    renderTimer();
  }

  function toggleTimer() {
    if (isRunning) {
      pauseTimer();
    } else {
      startTimer();
    }
  }

  function resetTimer() {
    stopInterval();
    isRunning = false;
    remainingSeconds = DURATIONS[mode];
    statusMessage = 'Prêt';
    announce('Minuteur réinitialisé.');
    renderTimer();
  }

  function switchMode(nextMode) {
    if (nextMode !== 'focus' && nextMode !== 'break') return;
    if (nextMode === mode && !isRunning && remainingSeconds === DURATIONS[nextMode]) return;
    stopInterval();
    isRunning = false;
    mode = nextMode;
    remainingSeconds = DURATIONS[nextMode];
    statusMessage = 'Prêt';
    renderTimer();
  }

  // Task actions
  function addTask(rawTitle) {
    const title = rawTitle.trim().slice(0, 120);
    if (!title) return;

    const newTask = {
      id: createId(),
      title,
      completed: false,
      createdAt: Date.now()
    };

    state.tasks.push(newTask);

    const hasValidActive = state.tasks.some(
      (t) => t.id === state.activeTaskId && !t.completed
    );
    if (!hasValidActive) {
      state.activeTaskId = newTask.id;
    }

    saveState();
    renderTasks();
    renderTimer();
  }

  function toggleTask(id) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return;

    task.completed = !task.completed;

    if (task.completed && state.activeTaskId === task.id) {
      const nextActive = state.tasks.find((t) => !t.completed);
      state.activeTaskId = nextActive ? nextActive.id : null;
    }

    saveState();
    renderTasks();
    renderTimer();
  }

  function selectActiveTask(id) {
    const task = state.tasks.find((t) => t.id === id && !t.completed);
    if (!task) return;

    state.activeTaskId = state.activeTaskId === id ? null : id;
    saveState();
    renderTasks();
    renderTimer();
  }

  function deleteTask(id) {
    state.tasks = state.tasks.filter((t) => t.id !== id);
    if (state.activeTaskId === id) {
      const nextActive = state.tasks.find((t) => !t.completed);
      state.activeTaskId = nextActive ? nextActive.id : null;
    }

    saveState();
    renderTasks();
    renderTimer();
  }

  function clearCompletedTasks() {
    state.tasks = state.tasks.filter((t) => !t.completed);
    if (
      state.activeTaskId &&
      !state.tasks.some((t) => t.id === state.activeTaskId && !t.completed)
    ) {
      state.activeTaskId = null;
    }

    saveState();
    renderTasks();
    renderTimer();
  }

  // Event listeners
  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  startPauseBtn.addEventListener('click', toggleTimer);
  resetBtn.addEventListener('click', resetTimer);

  soundToggleBtn.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    saveState();
    renderHeader();
  });

  themeToggleBtn.addEventListener('click', toggleTheme);

  taskForm.addEventListener('submit', (event) => {
    event.preventDefault();
    addTask(taskInput.value);
    taskInput.value = '';
    taskInput.focus();
  });

  clearCompletedBtn.addEventListener('click', clearCompletedTasks);

  document.addEventListener('keydown', (event) => {
    if (event.code !== 'Space' && event.key !== ' ') return;
    const active = document.activeElement;
    if (!active) return;
    const tag = active.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'BUTTON' ||
      tag === 'SELECT' ||
      active.isContentEditable
    ) {
      return;
    }
    event.preventDefault();
    toggleTimer();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      ensureTodaySession();
      renderHeader();
      if (isRunning) {
        tick();
      }
    }
  });

  // Initial render
  applyTheme();
  renderHeader();
  renderTasks();
  renderTimer();
})();
