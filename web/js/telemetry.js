(() => {
  const ENDPOINT = '/api/sistema';
  const POLL_INTERVAL_MS = 5000;
  const MIN_COOLDOWN_MS = 3000;
  const BACKOFF_MS = [5000, 15000, 30000, 60000];
  const FETCH_TIMEOUT_MS = 4500;

  let getSessionFn = () => null;
  let onUnauthorizedFn = () => {};
  let containerEl = null;
  let initialized = false;

  const desktopMql = window.matchMedia
    ? window.matchMedia('(min-width: 960px)')
    : null;

  const state = {
    running: false,
    activeTab: 'chat',
    stageContentVisible: false,
    forbiddenForSession: false,
    sessionToken: '',
    pollingActive: false,
    timerId: null,
    controller: null,
    requestSeq: 0,
    lastFetchAt: 0,
    consecutiveFailures: 0,
    lastData: null,
  };

  function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return value < min ? min : (value > max ? max : value);
  }

  function getUserRole(session) {
    if (!session || typeof session !== 'object') return '';
    const role = (session.usuario && session.usuario.perfil) || session.perfil || '';
    return String(role).trim().toLowerCase();
  }

  function isAdminSession(session) {
    return Boolean(session && typeof session.token === 'string' && session.token.length > 0 && getUserRole(session) === 'admin');
  }

  function isDesktopViewport() {
    if (desktopMql) return Boolean(desktopMql.matches);
    return window.innerWidth >= 960;
  }

  function isDocumentVisible() {
    return document.visibilityState === 'visible';
  }

  function canDisplayForSession(session) {
    return Boolean(state.running && !state.forbiddenForSession && isAdminSession(session));
  }

  function canPoll() {
    const session = getSessionFn();
    return Boolean(
      canDisplayForSession(session)
      && isDesktopViewport()
      && state.activeTab === 'chat'
      && !state.stageContentVisible
      && isDocumentVisible()
    );
  }

  function normalizeFaixa(faixa) {
    const clean = String(faixa || 'normal').trim().toLowerCase();
    if (clean === 'critico' || clean === 'crítico') return 'critico';
    if (clean === 'atencao' || clean === 'atenção') return 'atencao';
    return 'normal';
  }

  function formatRamGb(mb) {
    const n = Number(mb);
    if (!Number.isFinite(n) || n < 0) return null;
    return (n / 1024).toFixed(1);
  }

  function formatDiskGb(gb) {
    const n = Number(gb);
    if (!Number.isFinite(n) || n < 0) return null;
    if (n === 0 || n >= 10) return String(Math.round(n));
    return n.toFixed(1);
  }

  function formatPct(pct) {
    const n = Number(pct);
    if (!Number.isFinite(n)) return null;
    return `${Math.round(clamp(n, 0, 100))}%`;
  }

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function buildHeader({ dotState, metaText, metaTitle }) {
    const head = createEl('div', 'telemetry-head');
    const titleWrap = createEl('div', 'telemetry-title-wrap');
    const dot = createEl('span', `telemetry-dot is-${dotState}`);
    dot.setAttribute('aria-hidden', 'true');
    const title = createEl('span', 'telemetry-title', 'SERVIDOR');
    titleWrap.appendChild(dot);
    titleWrap.appendChild(title);

    const meta = createEl('span', 'telemetry-meta', metaText);
    if (metaTitle) meta.title = metaTitle;

    head.appendChild(titleWrap);
    head.appendChild(meta);
    return head;
  }

  function buildMetricRow({
    label,
    value,
    subValue = '',
    unitTag = '',
    pct = 0,
    faixa = 'normal',
    tooltip = '',
    disconnected = false,
    skeleton = false,
  }) {
    const row = createEl('div', 'telemetry-row');
    if (faixa === 'atencao') row.classList.add('is-atencao');
    else if (faixa === 'critico') row.classList.add('is-critico');
    if (disconnected) row.classList.add('is-disconnected');
    if (tooltip) {
      row.classList.add('has-tooltip');
      row.title = tooltip;
    }

    const top = createEl('div', 'telemetry-row-top');
    const labelEl = createEl('span', 'telemetry-label', label);
    const valGroup = createEl('span', 'telemetry-val-group');

    if (faixa === 'atencao' || faixa === 'critico') {
      const icon = createEl('span', 'telemetry-alert-icon', faixa === 'critico' ? '!' : '▲');
      icon.setAttribute('aria-hidden', 'true');
      const sr = createEl('span', 'sr-only', faixa === 'critico' ? 'Crítico: ' : 'Atenção: ');
      valGroup.appendChild(icon);
      valGroup.appendChild(sr);
    }

    valGroup.appendChild(createEl('span', 'telemetry-value', value));

    if (unitTag) {
      valGroup.appendChild(createEl('span', 'telemetry-unit-tag', unitTag));
    }

    if (subValue) {
      valGroup.appendChild(createEl('span', 'telemetry-sub', subValue));
    }

    top.appendChild(labelEl);
    top.appendChild(valGroup);
    row.appendChild(top);

    const track = createEl('div', 'telemetry-bar-track');
    track.setAttribute('aria-hidden', 'true');
    const fill = createEl('div', 'telemetry-bar-fill');
    if (skeleton) {
      fill.classList.add('is-skeleton');
    } else {
      const clampedPct = disconnected ? 0 : clamp(Number(pct) || 0, 0, 100);
      fill.style.width = `${clampedPct.toFixed(1)}%`;
    }
    track.appendChild(fill);
    row.appendChild(track);

    return row;
  }

  function clearContainer() {
    if (!containerEl) return;
    containerEl.replaceChildren();
    containerEl.classList.remove('is-loading', 'is-online', 'is-stale', 'is-offline', 'is-empty');
    containerEl.removeAttribute('aria-busy');
  }

  function hideContainer() {
    if (!containerEl) return;
    containerEl.classList.add('hidden');
    clearContainer();
  }

  function showContainer() {
    if (!containerEl) return;
    containerEl.classList.remove('hidden');
  }

  function setWidgetMode(mode) {
    if (!containerEl) return;
    containerEl.classList.remove('is-loading', 'is-online', 'is-stale', 'is-offline', 'is-empty');
    containerEl.classList.add(`is-${mode}`);
    if (mode === 'loading') {
      containerEl.setAttribute('aria-busy', 'true');
    } else {
      containerEl.setAttribute('aria-busy', 'false');
    }
  }

  function renderLoading() {
    if (!containerEl) return;
    showContainer();
    setWidgetMode('loading');

    const frag = document.createDocumentFragment();
    frag.appendChild(buildHeader({ dotState: 'loading', metaText: '—' }));

    const list = createEl('div', 'telemetry-list');
    for (const label of ['CPU', 'RAM', 'Disco /', 'Temp']) {
      list.appendChild(buildMetricRow({ label, value: '—', skeleton: true }));
    }
    frag.appendChild(list);
    containerEl.replaceChildren(frag);
  }

  function renderOffline() {
    if (!containerEl) return;
    showContainer();
    setWidgetMode('offline');

    const frag = document.createDocumentFragment();
    frag.appendChild(buildHeader({
      dotState: 'offline',
      metaText: 'Indisponível',
      metaTitle: 'Não foi possível coletar telemetria do servidor',
    }));

    const list = createEl('div', 'telemetry-list');
    for (const label of ['CPU', 'RAM', 'Disco /', 'Temp']) {
      list.appendChild(buildMetricRow({ label, value: '—', pct: 0, disconnected: true }));
    }
    frag.appendChild(list);
    containerEl.replaceChildren(frag);
  }

  function renderEmpty() {
    if (!containerEl) return;
    showContainer();
    setWidgetMode('empty');

    const frag = document.createDocumentFragment();
    frag.appendChild(buildHeader({ dotState: 'offline', metaText: 'Sem dados' }));
    frag.appendChild(createEl('div', 'telemetry-empty', 'Métricas indisponíveis no momento.'));
    containerEl.replaceChildren(frag);
  }

  function buildDataRows(data) {
    const rows = [];
    let anyMetricAvailable = false;

    // 1. CPU
    const cpu = data.cpu && typeof data.cpu === 'object' ? data.cpu : null;
    if (cpu && cpu.disponivel && Number.isFinite(Number(cpu.uso_pct))) {
      anyMetricAvailable = true;
      const pct = clamp(Number(cpu.uso_pct), 0, 100);
      const nucleos = Number.isFinite(Number(cpu.nucleos)) ? `${Math.round(Number(cpu.nucleos))} núcleos` : '';
      const load1m = data.servidor && Number.isFinite(Number(data.servidor.load_1m))
        ? `load ${Number(data.servidor.load_1m).toFixed(2)}`
        : '';
      const tipParts = [`CPU: ${pct.toFixed(1)}%`];
      if (nucleos) tipParts.push(nucleos);
      if (load1m) tipParts.push(load1m);
      rows.push(buildMetricRow({
        label: 'CPU',
        value: `${Math.round(pct)}%`,
        pct,
        faixa: normalizeFaixa(cpu.faixa),
        tooltip: tipParts.join(' • '),
      }));
    } else if (cpu) {
      rows.push(buildMetricRow({ label: 'CPU', value: '—', pct: 0, disconnected: true }));
    }

    // 2. RAM
    const mem = data.memoria && typeof data.memoria === 'object' ? data.memoria : null;
    if (mem && mem.disponivel) {
      const usedG = formatRamGb(mem.usada_mb);
      const totalG = formatRamGb(mem.total_mb);
      const pctNum = Number.isFinite(Number(mem.uso_pct))
        ? clamp(Number(mem.uso_pct), 0, 100)
        : (Number(mem.total_mb) > 0 ? clamp((Number(mem.usada_mb) / Number(mem.total_mb)) * 100, 0, 100) : 0);
      if (usedG !== null && totalG !== null) {
        anyMetricAvailable = true;
        const pctLabel = formatPct(pctNum) || '';
        const swapUsed = formatRamGb(mem.swap_usada_mb);
        const swapTotal = formatRamGb(mem.swap_total_mb);
        let tip = `RAM: ${usedG} GB / ${totalG} GB (${pctNum.toFixed(1)}%)`;
        if (swapUsed !== null && swapTotal !== null && Number(mem.swap_total_mb) > 0) {
          tip += ` • Swap: ${swapUsed}/${swapTotal} GB`;
        }
        rows.push(buildMetricRow({
          label: 'RAM',
          value: `${usedG}/${totalG}G`,
          subValue: pctLabel,
          pct: pctNum,
          faixa: normalizeFaixa(mem.faixa),
          tooltip: tip,
        }));
      } else {
        rows.push(buildMetricRow({ label: 'RAM', value: '—', pct: 0, disconnected: true }));
      }
    } else if (mem) {
      rows.push(buildMetricRow({ label: 'RAM', value: '—', pct: 0, disconnected: true }));
    }

    // 3. Disco principal '/'
    const disco = data.disco && typeof data.disco === 'object' ? data.disco : null;
    if (disco && disco.disponivel) {
      const usedG = formatDiskGb(disco.usado_gb);
      const totalG = formatDiskGb(disco.total_gb);
      const pctNum = Number.isFinite(Number(disco.uso_pct))
        ? clamp(Number(disco.uso_pct), 0, 100)
        : (Number(disco.total_gb) > 0 ? clamp((Number(disco.usado_gb) / Number(disco.total_gb)) * 100, 0, 100) : 0);
      if (usedG !== null && totalG !== null) {
        anyMetricAvailable = true;
        const freeG = formatDiskGb(disco.livre_gb);
        const tip = freeG !== null
          ? `Disco /: ${usedG}/${totalG} GB (${pctNum.toFixed(1)}%) • ${freeG} GB livres`
          : `Disco /: ${usedG}/${totalG} GB (${pctNum.toFixed(1)}%)`;
        rows.push(buildMetricRow({
          label: 'Disco /',
          value: `${usedG}/${totalG}G`,
          subValue: formatPct(pctNum) || '',
          pct: pctNum,
          faixa: normalizeFaixa(disco.faixa),
          tooltip: tip,
        }));
      } else {
        rows.push(buildMetricRow({ label: 'Disco /', value: '—', pct: 0, disconnected: true }));
      }
    } else if (disco) {
      rows.push(buildMetricRow({ label: 'Disco /', value: '—', pct: 0, disconnected: true }));
    }

    // 4. Discos extras dinâmicos (ex.: DRIVE_REDE e futuros HDs)
    const extras = Array.isArray(data.discos_extras) ? data.discos_extras : [];
    for (const extra of extras) {
      if (!extra || typeof extra !== 'object') continue;
      const nome = String(extra.nome || extra.id || 'HD').trim() || 'HD';
      if (!extra.disponivel) {
        anyMetricAvailable = true;
        rows.push(buildMetricRow({
          label: nome,
          value: 'Desconectado',
          pct: 0,
          disconnected: true,
          tooltip: `${nome}: unidade desconectada ou não montada`,
        }));
        continue;
      }

      const usedG = formatDiskGb(extra.usado_gb);
      const totalG = formatDiskGb(extra.total_gb);
      const pctNum = Number.isFinite(Number(extra.uso_pct))
        ? clamp(Number(extra.uso_pct), 0, 100)
        : (Number(extra.total_gb) > 0 ? clamp((Number(extra.usado_gb) / Number(extra.total_gb)) * 100, 0, 100) : 0);

      if (usedG !== null && totalG !== null) {
        anyMetricAvailable = true;
        const freeG = formatDiskGb(extra.livre_gb);
        const tip = freeG !== null
          ? `${nome}: ${usedG}/${totalG} GB (${pctNum.toFixed(1)}%) • ${freeG} GB livres`
          : `${nome}: ${usedG}/${totalG} GB (${pctNum.toFixed(1)}%)`;
        rows.push(buildMetricRow({
          label: nome,
          value: `${usedG}/${totalG}G`,
          subValue: formatPct(pctNum) || '',
          pct: pctNum,
          faixa: normalizeFaixa(extra.faixa),
          tooltip: tip,
        }));
      } else {
        rows.push(buildMetricRow({
          label: nome,
          value: '—',
          pct: 0,
          disconnected: true,
        }));
      }
    }

    // 5. Temperatura (com suporte a Tctl + tooltip com aviso)
    const temp = data.temperatura && typeof data.temperatura === 'object' ? data.temperatura : null;
    if (temp && temp.disponivel && Number.isFinite(Number(temp.atual_c))) {
      anyMetricAvailable = true;
      const atualC = Number(temp.atual_c);
      const criticaC = Number(temp.critica_c);
      const pct = Number.isFinite(criticaC) && criticaC > 0
        ? clamp((atualC / criticaC) * 100, 0, 100)
        : 0;
      const isTctl = String(temp.tipo || '').trim().toLowerCase() === 'tctl';
      const aviso = typeof temp.aviso === 'string' ? temp.aviso.trim() : '';
      const tipParts = [`Temperatura: ${atualC.toFixed(1)}°C`];
      if (Number.isFinite(criticaC) && criticaC > 0) tipParts.push(`limite ${Math.round(criticaC)}°C`);
      if (aviso) tipParts.push(aviso);

      rows.push(buildMetricRow({
        label: 'Temp',
        value: `${Math.round(atualC)}°C`,
        unitTag: isTctl ? 'Tctl' : '',
        pct,
        faixa: normalizeFaixa(temp.faixa),
        tooltip: tipParts.join(' • '),
      }));
    } else if (temp) {
      rows.push(buildMetricRow({
        label: 'Temp',
        value: '—',
        pct: 0,
        disconnected: true,
        tooltip: 'Sensor térmico indisponível',
      }));
    }

    return { rows, anyMetricAvailable };
  }

  function renderData(data, { stale = false } = {}) {
    if (!containerEl) return;
    if (!data || typeof data !== 'object') {
      renderEmpty();
      return;
    }

    const { rows, anyMetricAvailable } = buildDataRows(data);
    if (!anyMetricAvailable || rows.length === 0) {
      renderEmpty();
      return;
    }

    showContainer();
    setWidgetMode(stale ? 'stale' : 'online');

    const overallStatus = normalizeFaixa(data.status);
    const dotState = stale ? 'stale' : overallStatus;
    const uptimeText = data.servidor && typeof data.servidor.uptime_texto === 'string'
      ? data.servidor.uptime_texto.trim()
      : '';
    const metaText = stale ? 'Desatualizado' : (uptimeText || 'Online');
    const metaTitle = stale
      ? (uptimeText ? `Última leitura antes da falha • Uptime: ${uptimeText}` : 'Última leitura desatualizada')
      : (uptimeText ? `Tempo ativo do servidor: ${uptimeText}` : 'Servidor online');

    const frag = document.createDocumentFragment();
    frag.appendChild(buildHeader({ dotState, metaText, metaTitle }));

    const list = createEl('div', 'telemetry-list');
    for (const row of rows) {
      list.appendChild(row);
    }
    frag.appendChild(list);
    containerEl.replaceChildren(frag);
  }

  function clearScheduledPoll() {
    if (state.timerId !== null) {
      clearTimeout(state.timerId);
      state.timerId = null;
    }
  }

  function abortInFlight() {
    if (state.controller) {
      try {
        state.controller.abort();
      } catch (_) {}
      state.controller = null;
    }
  }

  function pausePolling() {
    clearScheduledPoll();
    abortInFlight();
    state.pollingActive = false;
  }

  function getBackoffDelayMs(retryAfterMs = 0) {
    const idx = Math.min(state.consecutiveFailures, BACKOFF_MS.length - 1);
    const base = BACKOFF_MS[idx] || POLL_INTERVAL_MS;
    if (retryAfterMs > 0) {
      return clamp(retryAfterMs, POLL_INTERVAL_MS, 60000);
    }
    return base;
  }

  function schedulePoll(delayMs) {
    clearScheduledPoll();
    if (!canPoll()) {
      state.pollingActive = false;
      return;
    }
    state.pollingActive = true;
    const safeDelay = Math.max(0, Number(delayMs) || 0);
    state.timerId = setTimeout(() => {
      state.timerId = null;
      fetchTelemetry();
    }, safeDelay);
  }

  function handleTransientFailure(retryAfterMs = 0) {
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures === 1 && state.lastData) {
      renderData(state.lastData, { stale: true });
    } else {
      renderOffline();
    }
    if (canPoll()) {
      schedulePoll(getBackoffDelayMs(retryAfterMs));
    } else {
      state.pollingActive = false;
    }
  }

  async function fetchTelemetry() {
    if (!canPoll()) {
      pausePolling();
      return;
    }

    const session = getSessionFn();
    if (!isAdminSession(session)) {
      pausePolling();
      hideContainer();
      return;
    }

    abortInFlight();
    const controller = new AbortController();
    state.controller = controller;
    const seq = ++state.requestSeq;

    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch (_) {}
    }, FETCH_TIMEOUT_MS);

    try {
      const resp = await fetch(ENDPOINT, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          'Authorization': `Bearer ${session.token}`,
          'Accept': 'application/json',
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      if (state.controller === controller) state.controller = null;
      if (seq !== state.requestSeq || !state.running) return;

      state.lastFetchAt = Date.now();

      if (resp.status === 401) {
        stop();
        onUnauthorizedFn();
        return;
      }

      if (resp.status === 403) {
        state.forbiddenForSession = true;
        pausePolling();
        hideContainer();
        return;
      }

      if (!resp.ok) {
        let retryAfterMs = 0;
        if (resp.status === 429) {
          const ra = Number(resp.headers.get('Retry-After'));
          if (Number.isFinite(ra) && ra > 0) retryAfterMs = ra * 1000;
        }
        handleTransientFailure(retryAfterMs);
        return;
      }

      let data = null;
      try {
        data = await resp.json();
      } catch (_) {
        handleTransientFailure();
        return;
      }

      if (!data || typeof data !== 'object' || data.ok !== true) {
        handleTransientFailure();
        return;
      }

      state.consecutiveFailures = 0;
      state.lastData = data;
      renderData(data, { stale: false });

      if (canPoll()) {
        schedulePoll(POLL_INTERVAL_MS);
      } else {
        state.pollingActive = false;
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (state.controller === controller) state.controller = null;
      if (seq !== state.requestSeq || !state.running) return;

      const isAbort = err && err.name === 'AbortError';
      if (isAbort && !timedOut) {
        return;
      }

      state.lastFetchAt = Date.now();
      handleTransientFailure();
    }
  }

  function syncPolling({ triggerImmediate = true } = {}) {
    const session = getSessionFn();
    if (!canDisplayForSession(session)) {
      pausePolling();
      hideContainer();
      return;
    }

    if (!canPoll()) {
      pausePolling();
      return;
    }

    showContainer();
    if (!state.lastData && state.consecutiveFailures === 0) {
      renderLoading();
    }

    if (!state.pollingActive) {
      if (triggerImmediate) {
        const elapsed = state.lastFetchAt > 0 ? (Date.now() - state.lastFetchAt) : Infinity;
        const delay = elapsed >= MIN_COOLDOWN_MS ? 0 : (MIN_COOLDOWN_MS - elapsed);
        schedulePoll(delay);
      } else {
        schedulePoll(POLL_INTERVAL_MS);
      }
    }
  }

  function onEnvironmentChange() {
    syncPolling({ triggerImmediate: true });
  }

  function init({ getSession, onUnauthorized, container } = {}) {
    if (typeof getSession === 'function') getSessionFn = getSession;
    if (typeof onUnauthorized === 'function') onUnauthorizedFn = onUnauthorized;
    containerEl = container || document.getElementById('server-telemetry');

    if (!initialized) {
      initialized = true;
      document.addEventListener('visibilitychange', onEnvironmentChange);
      if (desktopMql) {
        if (desktopMql.addEventListener) desktopMql.addEventListener('change', onEnvironmentChange);
        else if (desktopMql.addListener) desktopMql.addListener(onEnvironmentChange);
      }
    }
  }

  function start() {
    if (!containerEl) containerEl = document.getElementById('server-telemetry');
    const session = getSessionFn();
    const token = session && typeof session.token === 'string' ? session.token : '';

    if (token !== state.sessionToken) {
      state.sessionToken = token;
      state.forbiddenForSession = false;
      state.consecutiveFailures = 0;
      state.lastData = null;
      state.lastFetchAt = 0;
    }

    state.running = true;

    if (!canDisplayForSession(session)) {
      pausePolling();
      hideContainer();
      return;
    }

    showContainer();
    if (!state.lastData) {
      renderLoading();
    }
    syncPolling({ triggerImmediate: true });
  }

  function stop() {
    state.running = false;
    state.forbiddenForSession = false;
    state.sessionToken = '';
    state.consecutiveFailures = 0;
    state.lastData = null;
    state.lastFetchAt = 0;
    state.requestSeq += 1;
    pausePolling();
    hideContainer();
  }

  function setActiveTab(tab) {
    state.activeTab = String(tab || 'chat');
    syncPolling({ triggerImmediate: true });
  }

  function setStageContentVisible(visible) {
    state.stageContentVisible = Boolean(visible);
    syncPolling({ triggerImmediate: true });
  }

  function refresh() {
    if (!canPoll()) return;
    const elapsed = state.lastFetchAt > 0 ? (Date.now() - state.lastFetchAt) : Infinity;
    const delay = elapsed >= MIN_COOLDOWN_MS ? 0 : (MIN_COOLDOWN_MS - elapsed);
    schedulePoll(delay);
  }

  window.AtaTelemetry = {
    init,
    start,
    stop,
    setActiveTab,
    setStageContentVisible,
    refresh,
  };
})();
