(() => {
  const DIAS_SEMANA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
  const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const MESES_CURTOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const MESES_PT = [
    'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
  ];
  const STATUS_LIST = ['A fazer', 'Fazendo', '+/-', 'Feito', 'Não feito', 'Desnecessário'];
  const KANBAN_STATUS_ORDER = ['Não feito', 'Desnecessário', 'A fazer', 'Fazendo', '+/-', 'Feito'];
  const PESO_PRIO = { 'Obrigatório': 3, 'Obrigatória': 3, 'Alta': 2, 'Baixa': 1 };
  const FATOR_ST = { 'Feito': 1, '+/-': 0.5 };

  let getSessionFn = () => null;
  let onUnauthorizedFn = () => {};

  const state = {
    loaded: false,
    loading: false,
    dirty: true,
    activeTab: 'chat',
    hojeData: localIsoDate(new Date()),
    hojeDia: DIAS_SEMANA[new Date().getDay()],
    selectedDay: DIAS_SEMANA[new Date().getDay()], // ou 'TODAS'
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(), // 0-11
    calSelectedDate: localIsoDate(new Date()),
    calMode: 'month', // 'month' | 'list'
    calListFilter: 'todos',
    rotina: [],
    pendencias: [],
    eventos: [],
  };

  function localIsoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatDateBr(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  function weekdayFromIso(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return state.hojeDia;
    const [y, m, d] = iso.split('-').map(Number);
    return DIAS_SEMANA[new Date(y, m - 1, d).getDay()];
  }

  function prioClass(p) {
    if (p === 'Obrigatório' || p === 'Obrigatória') return 'prio-obrigatorio';
    if (p === 'Alta') return 'prio-alta';
    return 'prio-baixa';
  }

  function pesoPrioridade(p) {
    return PESO_PRIO[p] || 1;
  }

  function ordenarPorPrioridade(lista) {
    return lista.slice().sort((a, b) => {
      const diffPrio = pesoPrioridade(b.prioridade) - pesoPrioridade(a.prioridade);
      if (diffPrio !== 0) return diffPrio;
      const ha = a.hora || '99:99';
      const hb = b.hora || '99:99';
      if (ha !== hb) return ha.localeCompare(hb);
      return (a.titulo || '').localeCompare(b.titulo || '', 'pt-BR', { sensitivity: 'base' });
    });
  }

  function statusClass(s) {
    if (s === 'Feito') return 'st-feito';
    if (s === 'Fazendo') return 'st-fazendo';
    if (s === '+/-') return 'st-parcial';
    if (s === 'Não feito') return 'st-nao-feito';
    if (s === 'Desnecessário') return 'st-desnecessario';
    return 'st-a-fazer';
  }

  function isDoneStatus(s) {
    return s === 'Feito' || s === 'Desnecessário';
  }

  // ===== ELEMENTOS =====
  const el = {
    tarefasSubtitle: document.getElementById('tarefas-subtitle'),
    tarefasFeedback: document.getElementById('tarefas-feedback'),
    btnResetRotina: document.getElementById('btn-reset-rotina'),
    btnNovaTarefa: document.getElementById('btn-nova-tarefa'),
    btnNovaPendencia: document.getElementById('btn-nova-pendencia'),
    scorePoints: document.getElementById('score-points'),
    scoreDone: document.getElementById('score-done'),
    scorePct: document.getElementById('score-pct'),
    scoreBarFill: document.getElementById('score-bar-fill'),
    dayPills: document.getElementById('day-pills'),
    rotinaHeading: document.getElementById('rotina-heading'),
    rotinaCount: document.getElementById('rotina-count'),
    rotinaList: document.getElementById('rotina-list'),
    pendenciasList: document.getElementById('pendencias-list'),

    calPrev: document.getElementById('cal-prev'),
    calNext: document.getElementById('cal-next'),
    calToday: document.getElementById('cal-today'),
    calMonthLabel: document.getElementById('cal-month-label'),
    calModeMonth: document.getElementById('cal-mode-month'),
    calModeList: document.getElementById('cal-mode-list'),
    btnNovoEvento: document.getElementById('btn-novo-evento'),
    btnEventoNoDia: document.getElementById('btn-evento-no-dia'),
    calFeedback: document.getElementById('cal-feedback'),
    calMonthView: document.getElementById('cal-month-view'),
    calListView: document.getElementById('cal-list-view'),
    calGrid: document.getElementById('cal-grid'),
    calDayModal: document.getElementById('cal-day-modal'),
    calDayModalClose: document.getElementById('cal-day-modal-close'),
    calDayTitle: document.getElementById('cal-day-title'),
    calDayEvents: document.getElementById('cal-day-events'),
    calAllEvents: document.getElementById('cal-all-events'),

    modal: document.getElementById('agenda-modal'),
    modalTitle: document.getElementById('modal-title'),
    modalClose: document.getElementById('modal-close'),
    modalTypeTabs: document.getElementById('modal-type-tabs'),
    form: document.getElementById('agenda-form'),
    fieldId: document.getElementById('field-id'),
    fieldTipo: document.getElementById('field-tipo'),
    fieldTitulo: document.getElementById('field-titulo'),
    groupDias: document.getElementById('group-dias'),
    fieldDiasGrid: document.getElementById('field-dias-grid'),
    btnDiasTodos: document.getElementById('btn-dias-todos'),
    btnDiasUteis: document.getElementById('btn-dias-uteis'),
    groupEventoMeta: document.getElementById('group-evento-meta'),
    fieldData: document.getElementById('field-data'),
    fieldCategoria: document.getElementById('field-categoria'),
    groupHora: document.getElementById('group-hora'),
    fieldHora: document.getElementById('field-hora'),
    fieldPrioridade: document.getElementById('field-prioridade'),
    fieldStatus: document.getElementById('field-status'),
    fieldObs: document.getElementById('field-obs'),
    modalError: document.getElementById('modal-error'),
    modalDelete: document.getElementById('modal-delete'),
    modalCancel: document.getElementById('modal-cancel'),
    modalSave: document.getElementById('modal-save'),
  };

  let feedbackTimer = null;
  function showFeedback(msg, isError = false) {
    const target = state.activeTab === 'calendario' ? el.calFeedback : el.tarefasFeedback;
    if (!target) return;
    target.textContent = msg;
    target.classList.toggle('error', isError);
    target.classList.remove('hidden');
    clearTimeout(feedbackTimer);
    if (!isError) {
      feedbackTimer = setTimeout(() => target.classList.add('hidden'), 3500);
    }
  }

  function clearFeedback() {
    if (el.tarefasFeedback) el.tarefasFeedback.classList.add('hidden');
    if (el.calFeedback) el.calFeedback.classList.add('hidden');
  }

  // ===== API =====
  async function apiTarefas(body) {
    const sess = getSessionFn();
    if (!sess || !sess.token) return { ok: false, erro: 'Sessão não autenticada.' };

    const resp = await fetch('/api/tarefas', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${sess.token}`,
      },
      body: JSON.stringify(body),
    });

    if (resp.status === 401) {
      onUnauthorizedFn();
      return { ok: false, erro: 'Sessão expirada.' };
    }

    let data = {};
    try {
      data = await resp.json();
    } catch (_) {
      return { ok: false, erro: `Resposta inválida do servidor (${resp.status}).` };
    }
    if (!resp.ok || !data.ok) {
      return { ok: false, erro: data.erro || `Erro no servidor (${resp.status}).` };
    }
    return data;
  }

  let pendingReload = false;
  let pendenciasEpoch = 0;
  let activeReorderRequestId = 0;
  let reorderRequestSeq = 0;
  let draggedItemId = null;
  let draggedPendenciaId = null;
  let lastConfirmedOrder = [];
  let isReordering = false;
  let reorderQueued = false;

  async function fetchAll(force = false) {
    if (state.loading || isReordering) {
      if (force || state.dirty) pendingReload = true;
      return;
    }
    if (!force && state.loaded && !state.dirty) {
      renderCurrent();
      return;
    }
    state.loading = true;
    pendingReload = false;
    const epoch = pendenciasEpoch;
    clearFeedback();
    if (!state.loaded && el.tarefasSubtitle) {
      el.tarefasSubtitle.textContent = 'Carregando dados do Obsidian...';
    }
    try {
      const data = await apiTarefas({ acao: 'listar', tipo: 'todos' });
      if (epoch !== pendenciasEpoch) {
        return;
      }
      if (isReordering) {
        pendingReload = true;
        return;
      }
      if (!data.ok) {
        showFeedback(data.erro || 'Não foi possível carregar as tarefas.', true);
        return;
      }
      if (data.hoje && data.hoje.data) {
        const eraHoje = state.selectedDay === state.hojeDia;
        state.hojeData = data.hoje.data;
        state.hojeDia = data.hoje.dia_semana || weekdayFromIso(data.hoje.data);
        if (!state.loaded || eraHoje) state.selectedDay = state.hojeDia;
        if (!state.loaded && !state.calSelectedDate) {
          state.calSelectedDate = state.hojeData;
          const [y, m] = state.hojeData.split('-').map(Number);
          state.calYear = y;
          state.calMonth = m - 1;
        }
      }
      state.rotina = Array.isArray(data.rotina) ? data.rotina : [];
      state.pendencias = Array.isArray(data.pendencias) ? data.pendencias : [];
      lastConfirmedOrder = state.pendencias.map((p) => p.id);
      pendenciasEpoch++;
      state.eventos = Array.isArray(data.eventos) ? data.eventos : [];
      state.loaded = true;
      if (!pendingReload) state.dirty = false;
      renderCurrent();
    } catch (_) {
      if (epoch !== pendenciasEpoch) {
        return;
      }
      showFeedback('Falha de conexão ao buscar tarefas e calendário.', true);
    } finally {
      state.loading = false;
      if (pendingReload && !isReordering) {
        pendingReload = false;
        state.dirty = true;
        fetchAll(true);
      }
    }
  }

  function renderCurrent() {
    if (state.activeTab === 'tarefas') renderTarefas();
    else if (state.activeTab === 'calendario') renderCalendario();
  }

  function sameIdOrder(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function clearPendenciaDropIndicators() {
    if (!el.pendenciasList) return;
    el.pendenciasList.querySelectorAll('.task-card.is-drop-before, .task-card.is-drop-after').forEach((c) => {
      c.classList.remove('is-drop-before', 'is-drop-after');
    });
  }

  function restorePendenciasOrder() {
    if (!lastConfirmedOrder.length) return;
    const byId = new Map(state.pendencias.map((p) => [p.id, p]));
    const restored = [];
    for (const id of lastConfirmedOrder) {
      if (byId.has(id)) {
        restored.push(byId.get(id));
        byId.delete(id);
      }
    }
    for (const restante of byId.values()) {
      restored.push(restante);
    }
    state.pendencias = restored;
  }

  function restorePendenciaFocus(focusId, focusRole) {
    if (!focusId || !el.pendenciasList) return;
    const card = Array.from(el.pendenciasList.querySelectorAll('.task-card[data-pendencia-id]'))
      .find((c) => c.dataset.pendenciaId === focusId);
    if (!card) return;
    let target = null;
    if (focusRole === 'handle') {
      target = card.querySelector('.drag-handle:not([aria-disabled="true"])');
    } else if (focusRole === 'up') {
      target = card.querySelector('.reorder-btn[data-dir="up"]:not(:disabled)')
        || card.querySelector('.reorder-btn[data-dir="down"]:not(:disabled)')
        || card.querySelector('.drag-handle:not([aria-disabled="true"])');
    } else if (focusRole === 'down') {
      target = card.querySelector('.reorder-btn[data-dir="down"]:not(:disabled)')
        || card.querySelector('.reorder-btn[data-dir="up"]:not(:disabled)')
        || card.querySelector('.drag-handle:not([aria-disabled="true"])');
    }
    if (target) target.focus();
  }

  async function persistPendenciasOrder() {
    if (isReordering) {
      reorderQueued = true;
      return;
    }
    const ids = state.pendencias.map((p) => p.id).filter(Boolean);
    if (!ids.length) return;

    isReordering = true;
    reorderQueued = false;
    const epoch = pendenciasEpoch;
    const requestId = ++reorderRequestSeq;
    activeReorderRequestId = requestId;
    let stale = false;
    try {
      const res = await apiTarefas({ acao: 'reordenar_pendencias', ids });
      if (epoch !== pendenciasEpoch || !state.loaded) {
        stale = true;
        return;
      }
      if (!res.ok) {
        reorderQueued = false;
        restorePendenciasOrder();
        renderCurrent();
        showFeedback(res.erro || 'Erro ao salvar ordem das pendências.', true);
        return;
      }
      const serverPendencias = Array.isArray(res.pendencias) ? res.pendencias : null;
      lastConfirmedOrder = serverPendencias ? serverPendencias.map((p) => p.id) : ids.slice();
      if (!reorderQueued && serverPendencias) {
        const currentIds = state.pendencias.map((p) => p.id);
        if (!sameIdOrder(currentIds, lastConfirmedOrder)) {
          state.pendencias = serverPendencias;
          renderCurrent();
        }
      }
    } catch (_) {
      if (epoch !== pendenciasEpoch || !state.loaded) {
        stale = true;
        return;
      }
      reorderQueued = false;
      restorePendenciasOrder();
      renderCurrent();
      showFeedback('Erro ao salvar ordem das pendências.', true);
    } finally {
      if (activeReorderRequestId === requestId) {
        activeReorderRequestId = 0;
        isReordering = false;
      }
      if (!stale && epoch === pendenciasEpoch && state.loaded) {
        if (reorderQueued) {
          reorderQueued = false;
          const currentIds = state.pendencias.map((p) => p.id);
          if (!sameIdOrder(currentIds, lastConfirmedOrder)) {
            persistPendenciasOrder();
            return;
          }
        }
        if (pendingReload) {
          pendingReload = false;
          state.dirty = true;
          fetchAll(true);
        }
      }
    }
  }

  function movePendenciaByIndex(fromIdx, toIdx, { focusId = null, focusRole = null } = {}) {
    const total = state.pendencias.length;
    if (fromIdx < 0 || fromIdx >= total || toIdx < 0 || toIdx >= total || fromIdx === toIdx) {
      return false;
    }
    const next = state.pendencias.slice();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    state.pendencias = next;
    renderCurrent();
    if (focusId && focusRole) {
      restorePendenciaFocus(focusId, focusRole);
    }
    persistPendenciasOrder();
    return true;
  }

  function movePendenciaById(sourceId, targetId, position) {
    if (!sourceId || !targetId || sourceId === targetId) return false;
    const fromIdx = state.pendencias.findIndex((p) => p.id === sourceId);
    const targetIdx = state.pendencias.findIndex((p) => p.id === targetId);
    if (fromIdx === -1 || targetIdx === -1) return false;
    let insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
    if (fromIdx < insertIdx) insertIdx -= 1;
    return movePendenciaByIndex(fromIdx, insertIdx);
  }

  function createGripSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 12 18');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const coords = [
      [3.5, 4], [8.5, 4],
      [3.5, 9], [8.5, 9],
      [3.5, 14], [8.5, 14],
    ];
    for (const [cx, cy] of coords) {
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', String(cx));
      dot.setAttribute('cy', String(cy));
      dot.setAttribute('r', '1.35');
      svg.appendChild(dot);
    }
    return svg;
  }

  async function updateItemStatus(item, novoStatus) {
    if (!item || item.status === novoStatus) return;
    const statusAnterior = item.status;
    item.status = novoStatus;
    renderCurrent();

    const res = await apiTarefas({ acao: 'editar', id: item.id, status: novoStatus });
    if (!res.ok) {
      item.status = statusAnterior;
      renderCurrent();
      showFeedback(res.erro || 'Erro ao atualizar status.', true);
    }
  }

  // ===== CRIAÇÃO DE CARD REUTILIZÁVEL =====
  function buildItemCard(item, { compact = false, showDays = false, showDate = false, reorderable = false, index = -1, total = 0 } = {}) {
    const card = document.createElement('div');
    const isCalEvent = item.tipo === 'evento';
    const doneFlag = isCalEvent ? '' : (isDoneStatus(item.status) ? ' is-done' : '');
    card.className = `task-card ${statusClass(item.status)}${doneFlag}${reorderable ? ' is-reorderable' : ''}`;

    if (reorderable) {
      const canReorder = total > 1;
      card.dataset.pendenciaId = item.id;
      card.draggable = canReorder;

      let dragPointerTarget = null;
      card.addEventListener('pointerdown', (e) => {
        dragPointerTarget = e.target;
      });
      card.addEventListener('pointerup', () => {
        dragPointerTarget = null;
      });
      card.addEventListener('pointercancel', () => {
        dragPointerTarget = null;
      });

      card.addEventListener('dragstart', (e) => {
        if (!canReorder) {
          e.preventDefault();
          return;
        }
        const origin = dragPointerTarget || e.target;
        const originEl = origin && origin.nodeType === 1 ? origin : origin?.parentElement;
        const interactive = originEl && originEl.closest
          ? originEl.closest('select, input, textarea, a, button')
          : null;
        if (interactive) {
          e.preventDefault();
          return;
        }
        draggedPendenciaId = item.id;
        draggedItemId = null;
        document.body.classList.add('is-pendencia-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-ata-pendencia', item.id);
          e.dataTransfer.setData('text/plain', item.id);
        }
        requestAnimationFrame(() => card.classList.add('is-dragging'));
      });

      card.addEventListener('dragend', () => {
        dragPointerTarget = null;
        draggedPendenciaId = null;
        document.body.classList.remove('is-pendencia-dragging');
        card.classList.remove('is-dragging');
        clearPendenciaDropIndicators();
      });

      card.addEventListener('dragover', (e) => {
        if (!draggedPendenciaId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        if (draggedPendenciaId === item.id) {
          clearPendenciaDropIndicators();
          return;
        }
        const rect = card.getBoundingClientRect();
        const pos = (e.clientY - rect.top) < (rect.height / 2) ? 'before' : 'after';
        clearPendenciaDropIndicators();
        card.classList.add(pos === 'before' ? 'is-drop-before' : 'is-drop-after');
      });

      card.addEventListener('dragleave', (e) => {
        if (!draggedPendenciaId) return;
        if (!card.contains(e.relatedTarget)) {
          card.classList.remove('is-drop-before', 'is-drop-after');
        }
      });

      card.addEventListener('drop', (e) => {
        if (!draggedPendenciaId) return;
        e.preventDefault();
        e.stopPropagation();
        const sourceId = draggedPendenciaId;
        const rect = card.getBoundingClientRect();
        const pos = (e.clientY - rect.top) < (rect.height / 2) ? 'before' : 'after';
        draggedPendenciaId = null;
        document.body.classList.remove('is-pendencia-dragging');
        clearPendenciaDropIndicators();
        if (sourceId && sourceId !== item.id) {
          movePendenciaById(sourceId, item.id, pos);
        }
      });

      const handle = document.createElement('span');
      handle.className = 'drag-handle';
      handle.setAttribute('role', 'button');
      handle.tabIndex = canReorder ? 0 : -1;
      if (!canReorder) handle.setAttribute('aria-disabled', 'true');
      handle.title = canReorder
        ? 'Arrastar para reordenar (ou use Alt+↑ / Alt+↓)'
        : 'Adicione mais pendências para reordenar';
      handle.setAttribute(
        'aria-label',
        `Reordenar ${item.titulo} (posição ${index + 1} de ${total}). Arraste ou use Alt+Seta para cima ou Alt+Seta para baixo`
      );
      handle.appendChild(createGripSvg());
      handle.addEventListener('keydown', (e) => {
        if (!canReorder || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (index > 0) {
            movePendenciaByIndex(index, index - 1, { focusId: item.id, focusRole: 'handle' });
            showFeedback(`"${item.titulo}" movida para a posição ${index} de ${total}.`);
          } else {
            showFeedback(`"${item.titulo}" já está no topo da lista.`);
          }
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (index < total - 1) {
            movePendenciaByIndex(index, index + 1, { focusId: item.id, focusRole: 'handle' });
            showFeedback(`"${item.titulo}" movida para a posição ${index + 2} de ${total}.`);
          } else {
            showFeedback(`"${item.titulo}" já está no final da lista.`);
          }
        }
      });
      card.appendChild(handle);
    }

    const main = document.createElement('div');
    main.className = 'task-main';

    const titleRow = document.createElement('div');
    titleRow.className = 'task-title-row';

    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = item.titulo;
    titleRow.appendChild(title);

    const prioBadge = document.createElement('span');
    prioBadge.className = `badge ${prioClass(item.prioridade)}`;
    prioBadge.textContent = item.prioridade || 'Baixa';
    titleRow.appendChild(prioBadge);

    if (item.hora) {
      const hBadge = document.createElement('span');
      hBadge.className = 'badge time-badge';
      hBadge.textContent = item.hora;
      titleRow.appendChild(hBadge);
    }

    main.appendChild(titleRow);

    const metaParts = [];
    if (showDate && item.data) metaParts.push(`${formatDateBr(item.data)} (${weekdayFromIso(item.data)})`);
    if (showDays && Array.isArray(item.dias_semana) && item.dias_semana.length) {
      metaParts.push(item.dias_semana.length === 7 ? 'Todos os dias' : item.dias_semana.join(', '));
    }
    if (item.tipo === 'evento' && item.categoria) metaParts.push(item.categoria);

    if (metaParts.length) {
      const meta = document.createElement('div');
      meta.className = 'task-meta';
      meta.textContent = metaParts.join(' • ');
      main.appendChild(meta);
    }

    if (item.observacao && !compact) {
      const obs = document.createElement('div');
      obs.className = 'task-obs';
      obs.textContent = item.observacao;
      main.appendChild(obs);
    }

    card.appendChild(main);

    const actions = document.createElement('div');
    actions.className = 'task-actions';

    if (reorderable && total > 1) {
      const reorderBtns = document.createElement('div');
      reorderBtns.className = 'pendencia-reorder-btns';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'mini-btn reorder-btn';
      upBtn.dataset.dir = 'up';
      upBtn.textContent = '↑';
      upBtn.title = 'Mover para cima';
      upBtn.setAttribute('aria-label', `Mover ${item.titulo} para cima`);
      upBtn.disabled = index <= 0;
      upBtn.addEventListener('click', () => {
        movePendenciaByIndex(index, index - 1, { focusId: item.id, focusRole: 'up' });
      });
      reorderBtns.appendChild(upBtn);

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'mini-btn reorder-btn';
      downBtn.dataset.dir = 'down';
      downBtn.textContent = '↓';
      downBtn.title = 'Mover para baixo';
      downBtn.setAttribute('aria-label', `Mover ${item.titulo} para baixo`);
      downBtn.disabled = index >= total - 1;
      downBtn.addEventListener('click', () => {
        movePendenciaByIndex(index, index + 1, { focusId: item.id, focusRole: 'down' });
      });
      reorderBtns.appendChild(downBtn);

      actions.appendChild(reorderBtns);
    }

    const sel = document.createElement('select');
    sel.className = `status-select ${statusClass(item.status)}`;
    sel.setAttribute('aria-label', `Status de ${item.titulo}`);
    for (const st of STATUS_LIST) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = st;
      if (st === item.status) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => {
      updateItemStatus(item, sel.value);
    });
    actions.appendChild(sel);

    if (!compact) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.textContent = 'Editar';
      editBtn.addEventListener('click', () => openModalEdit(item));
      actions.appendChild(editBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn danger';
      delBtn.textContent = 'Excluir';
      delBtn.addEventListener('click', () => confirmDeleteItem(item));
      actions.appendChild(delBtn);
    }

    card.appendChild(actions);
    return card;
  }

  // ===== CARD DO KANBAN (COMPACTO ESTILO NOTION + ARRÁSTAVEL) =====
  function buildKanbanCard(item, { showDays = false } = {}) {
    const card = document.createElement('div');
    card.className = `kanban-card ${prioClass(item.prioridade)}${isDoneStatus(item.status) ? ' is-done' : ''}`;
    card.draggable = true;
    card.tabIndex = 0;
    card.dataset.itemId = item.id;

    card.addEventListener('dragstart', (e) => {
      if (e.target && e.target.closest && e.target.closest('select, button')) {
        e.preventDefault();
        return;
      }
      draggedItemId = item.id;
      draggedPendenciaId = null;
      document.body.classList.add('is-kanban-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', item.id);
      }
      requestAnimationFrame(() => card.classList.add('is-dragging'));
    });

    card.addEventListener('dragend', () => {
      draggedItemId = null;
      document.body.classList.remove('is-kanban-dragging');
      card.classList.remove('is-dragging');
      el.rotinaList.querySelectorAll('.kanban-col.is-drag-over').forEach((c) => c.classList.remove('is-drag-over'));
    });

    card.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('select, button')) return;
      openModalEdit(item);
    });

    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target === card) {
        e.preventDefault();
        openModalEdit(item);
      }
    });

    const head = document.createElement('div');
    head.className = 'kanban-card-head';

    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = item.titulo;
    title.title = item.observacao ? `${item.titulo} — ${item.observacao}` : item.titulo;
    head.appendChild(title);

    const hoverActions = document.createElement('div');
    hoverActions.className = 'kanban-card-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'kanban-icon-btn';
    editBtn.title = 'Editar';
    editBtn.setAttribute('aria-label', `Editar ${item.titulo}`);
    editBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>';
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openModalEdit(item);
    });
    hoverActions.appendChild(editBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'kanban-icon-btn danger';
    delBtn.title = 'Excluir';
    delBtn.setAttribute('aria-label', `Excluir ${item.titulo}`);
    delBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      confirmDeleteItem(item);
    });
    hoverActions.appendChild(delBtn);

    head.appendChild(hoverActions);
    card.appendChild(head);

    const metaRow = document.createElement('div');
    metaRow.className = 'kanban-card-badges';

    const prioBadge = document.createElement('span');
    prioBadge.className = `badge ${prioClass(item.prioridade)}`;
    prioBadge.textContent = item.prioridade || 'Baixa';
    metaRow.appendChild(prioBadge);

    if (item.hora) {
      const hText = document.createElement('span');
      hText.className = 'kanban-time';
      hText.textContent = item.hora;
      metaRow.appendChild(hText);
    }

    if (showDays && Array.isArray(item.dias_semana) && item.dias_semana.length) {
      const daysText = document.createElement('span');
      daysText.className = 'kanban-days';
      daysText.textContent = item.dias_semana.length === 7
        ? 'Diária'
        : item.dias_semana.map((d) => d.slice(0, 3)).join(', ');
      metaRow.appendChild(daysText);
    }

    card.appendChild(metaRow);

    // Seletor compacto visível apenas em telas touch/mobile (no PC usa drag-and-drop ou clique para editar)
    const mobileFooter = document.createElement('div');
    mobileFooter.className = 'kanban-mobile-footer';

    const sel = document.createElement('select');
    sel.className = `status-select kanban-status-select ${statusClass(item.status)}`;
    sel.setAttribute('aria-label', `Status de ${item.titulo}`);
    for (const st of STATUS_LIST) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = st;
      if (st === item.status) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', (e) => {
      e.stopPropagation();
      updateItemStatus(item, sel.value);
    });
    mobileFooter.appendChild(sel);
    card.appendChild(mobileFooter);

    return card;
  }

  // ===== ABA TAREFAS DIÁRIAS =====
  function renderTarefas() {
    el.tarefasSubtitle.textContent = `Hoje: ${state.hojeDia}, ${formatDateBr(state.hojeData)} • Salvo em ATA/Tarefas/rotina.md`;

    // Pills de dia da semana
    el.dayPills.innerHTML = '';
    const opcoes = [...DIAS_SEMANA.map((d, idx) => ({ key: d, label: d === state.hojeDia ? `${DIAS_CURTOS[idx]} (Hoje)` : DIAS_CURTOS[idx] })), { key: 'TODAS', label: 'Todas' }];
    for (const op of opcoes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pill${state.selectedDay === op.key ? ' active' : ''}${op.key === state.hojeDia ? ' is-today' : ''}`;
      btn.textContent = op.label;
      btn.addEventListener('click', () => {
        state.selectedDay = op.key;
        renderTarefas();
      });
      el.dayPills.appendChild(btn);
    }

    // Filtrar e ordenar rotina por prioridade (Obrigatório -> Alta -> Baixa)
    const isTodas = state.selectedDay === 'TODAS';
    const listaRotina = ordenarPorPrioridade(
      isTodas
        ? state.rotina
        : state.rotina.filter((r) => Array.isArray(r.dias_semana) && r.dias_semana.includes(state.selectedDay))
    );

    // Pontos do Dia (para o dia selecionado, ou hoje se em "Todas")
    const baseScore = isTodas
      ? state.rotina.filter((r) => Array.isArray(r.dias_semana) && r.dias_semana.includes(state.hojeDia))
      : listaRotina;
    let ptsObtidos = 0;
    let ptsPossiveis = 0;
    let feitas = 0;
    for (const r of baseScore) {
      const peso = PESO_PRIO[r.prioridade] || 1;
      if (r.status !== 'Desnecessário') ptsPossiveis += peso;
      ptsObtidos += peso * (FATOR_ST[r.status] || 0);
      if (r.status === 'Feito') feitas++;
    }
    const pct = ptsPossiveis > 0 ? Math.round((ptsObtidos / ptsPossiveis) * 100) : 0;
    el.scorePoints.textContent = `${Number(ptsObtidos.toFixed(1))} / ${ptsPossiveis} pts`;
    el.scoreDone.textContent = `${feitas}/${baseScore.length} concluídas (${isTodas ? state.hojeDia : state.selectedDay})`;
    el.scorePct.textContent = `${pct}%`;
    el.scoreBarFill.style.width = `${Math.min(100, pct)}%`;

    el.rotinaHeading.textContent = isTodas ? 'Rotina Semanal — Todas' : `Rotina de ${state.selectedDay}`;
    el.rotinaCount.textContent = String(listaRotina.length);

    el.rotinaList.innerHTML = '';
    if (!listaRotina.length) {
      el.rotinaList.classList.add('is-empty');
      const empty = document.createElement('div');
      empty.className = 'empty-list';
      empty.textContent = isTodas
        ? 'Nenhuma tarefa cadastrada na rotina ainda. Clique em "+ Nova tarefa" para começar.'
        : `Nenhuma tarefa de rotina para ${state.selectedDay}.`;
      el.rotinaList.appendChild(empty);
    } else {
      el.rotinaList.classList.remove('is-empty');
      const porStatus = {};
      for (const st of KANBAN_STATUS_ORDER) porStatus[st] = [];
      for (const r of listaRotina) {
        const st = KANBAN_STATUS_ORDER.includes(r.status) ? r.status : 'A fazer';
        porStatus[st].push(r);
      }

      for (const st of KANBAN_STATUS_ORDER) {
        const col = document.createElement('div');
        col.className = `kanban-col ${statusClass(st)}`;
        col.dataset.status = st;

        col.addEventListener('dragover', (e) => {
          if (!draggedItemId) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          col.classList.add('is-drag-over');
        });
        col.addEventListener('dragenter', (e) => {
          if (!draggedItemId) return;
          e.preventDefault();
          col.classList.add('is-drag-over');
        });
        col.addEventListener('dragleave', (e) => {
          if (!draggedItemId) return;
          if (!col.contains(e.relatedTarget)) {
            col.classList.remove('is-drag-over');
          }
        });
        col.addEventListener('drop', (e) => {
          if (!draggedItemId) return;
          e.preventDefault();
          col.classList.remove('is-drag-over');
          document.body.classList.remove('is-kanban-dragging');
          const id = draggedItemId;
          draggedItemId = null;
          if (!id) return;
          const item = state.rotina.find((x) => x.id === id);
          if (item && item.status !== st) {
            updateItemStatus(item, st);
          }
        });

        const colHead = document.createElement('div');
        colHead.className = 'kanban-col-head';

        const statusPill = document.createElement('span');
        statusPill.className = `kanban-status-pill ${statusClass(st)}`;

        const dot = document.createElement('span');
        dot.className = `kanban-dot ${statusClass(st)}`;
        statusPill.appendChild(dot);

        const colTitle = document.createElement('span');
        colTitle.className = 'kanban-col-title';
        colTitle.textContent = st;
        statusPill.appendChild(colTitle);

        colHead.appendChild(statusPill);

        const colCount = document.createElement('span');
        colCount.className = 'kanban-col-count';
        colCount.textContent = String(porStatus[st].length);
        colHead.appendChild(colCount);

        col.appendChild(colHead);

        const colBody = document.createElement('div');
        colBody.className = 'kanban-col-body';

        for (const r of porStatus[st]) {
          colBody.appendChild(buildKanbanCard(r, { showDays: isTodas }));
        }

        col.appendChild(colBody);

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'kanban-add-btn';
        addBtn.textContent = '+ Nova tarefa';
        addBtn.addEventListener('click', () => openModalCreate('rotina', { status: st }));
        col.appendChild(addBtn);

        el.rotinaList.appendChild(col);
      }
    }

    // Pendências (STAND-BY) na ordem exata definida pelo usuário (sem ordenação automática)
    const listaPen = state.pendencias;

    el.pendenciasList.innerHTML = '';
    if (!listaPen.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-list';
      empty.textContent = 'Nenhuma pendência cadastrada.';
      el.pendenciasList.appendChild(empty);
    } else {
      listaPen.forEach((p, idx) => {
        el.pendenciasList.appendChild(
          buildItemCard(p, { reorderable: true, index: idx, total: listaPen.length })
        );
      });
    }
  }

  // ===== ABA CALENDÁRIO =====
  function renderCalendario() {
    el.calMonthLabel.textContent = `${MESES_PT[state.calMonth]} ${state.calYear}`;
    el.calModeMonth.classList.toggle('active', state.calMode === 'month');
    el.calModeList.classList.toggle('active', state.calMode === 'list');
    el.calMonthView.classList.toggle('hidden', state.calMode !== 'month');
    el.calListView.classList.toggle('hidden', state.calMode !== 'list');

    if (state.calMode === 'month') {
      renderCalendarGrid();
      if (el.calDayModal && !el.calDayModal.classList.contains('hidden')) {
        renderCalendarDayModal();
      }
    } else {
      renderCalendarList();
    }
  }

  function renderCalendarGrid() {
    el.calGrid.innerHTML = '';
    const firstOfMonth = new Date(state.calYear, state.calMonth, 1);
    const startOffset = firstOfMonth.getDay(); // 0=Dom
    const startDate = new Date(state.calYear, state.calMonth, 1 - startOffset);
    const maxChips = window.innerWidth <= 640 ? 2 : 3;

    const eventosPorDia = {};
    for (const ev of state.eventos) {
      if (!ev.data) continue;
      if (!eventosPorDia[ev.data]) eventosPorDia[ev.data] = [];
      eventosPorDia[ev.data].push(ev);
    }

    for (let i = 0; i < 42; i++) {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
      const iso = localIsoDate(d);
      const inMonth = d.getMonth() === state.calMonth;
      const dayEvs = eventosPorDia[iso] || [];

      const cell = document.createElement('div');
      cell.setAttribute('role', 'button');
      cell.tabIndex = 0;
      cell.className = `cal-cell${inMonth ? '' : ' other-month'}${iso === state.hojeData ? ' is-today' : ''}${iso === state.calSelectedDate ? ' selected' : ''}`;
      cell.setAttribute('aria-label', `${weekdayFromIso(iso)}, ${formatDateBr(iso)}${dayEvs.length ? ` (${dayEvs.length} evento${dayEvs.length > 1 ? 's' : ''})` : ''}`);

      const handleCellActivate = () => {
        state.calSelectedDate = iso;
        if (!inMonth) {
          state.calYear = d.getFullYear();
          state.calMonth = d.getMonth();
        }
        renderCalendario();
        if (dayEvs.length > 0) {
          openDayModal(iso);
        } else {
          openModalCreate('evento', { data: iso });
        }
      };

      cell.addEventListener('click', handleCellActivate);
      cell.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleCellActivate();
        }
      });

      const cellHead = document.createElement('div');
      cellHead.className = 'cal-cell-head';

      const quickAdd = document.createElement('button');
      quickAdd.type = 'button';
      quickAdd.className = 'cal-add-btn';
      quickAdd.textContent = '+';
      quickAdd.title = `Novo evento em ${formatDateBr(iso)}`;
      quickAdd.setAttribute('aria-label', `Novo evento em ${formatDateBr(iso)}`);
      quickAdd.addEventListener('click', (e) => {
        e.stopPropagation();
        state.calSelectedDate = iso;
        openModalCreate('evento', { data: iso });
      });
      cellHead.appendChild(quickAdd);

      const num = document.createElement('span');
      num.className = 'cal-day-num';
      const isToday = iso === state.hojeData;
      num.textContent = (!isToday && d.getDate() === 1)
        ? `${MESES_CURTOS[d.getMonth()]} 1`
        : String(d.getDate());
      cellHead.appendChild(num);

      cell.appendChild(cellHead);

      if (dayEvs.length) {
        const list = document.createElement('div');
        list.className = 'cal-cell-events';
        const sortedEvs = ordenarPorPrioridade(dayEvs);
        for (const ev of sortedEvs.slice(0, maxChips)) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `cal-event-card ${prioClass(ev.prioridade)} ${statusClass(ev.status)}`;
          const fullTitle = ev.hora ? `${ev.hora} — ${ev.titulo}` : ev.titulo;
          chip.title = fullTitle;

          const topRow = document.createElement('div');
          topRow.className = 'cal-ev-top';

          const evTitle = document.createElement('span');
          evTitle.className = 'cal-ev-title';
          evTitle.textContent = ev.titulo;
          topRow.appendChild(evTitle);

          if (ev.hora) {
            const evTime = document.createElement('span');
            evTime.className = 'cal-ev-time';
            evTime.textContent = ev.hora;
            topRow.appendChild(evTime);
          }
          chip.appendChild(topRow);

          const tagsRow = document.createElement('div');
          tagsRow.className = 'cal-ev-tags';

          const pBadge = document.createElement('span');
          pBadge.className = `badge ${prioClass(ev.prioridade)}`;
          pBadge.textContent = ev.prioridade || 'Baixa';
          tagsRow.appendChild(pBadge);

          const stBadge = document.createElement('span');
          stBadge.className = `cal-ev-status ${statusClass(ev.status)}`;
          const stDot = document.createElement('span');
          stDot.className = `kanban-dot ${statusClass(ev.status)}`;
          stBadge.appendChild(stDot);
          const stLabel = document.createElement('span');
          stLabel.textContent = ev.status || 'A fazer';
          stBadge.appendChild(stLabel);
          tagsRow.appendChild(stBadge);

          chip.appendChild(tagsRow);

          chip.addEventListener('click', (e) => {
            e.stopPropagation();
            state.calSelectedDate = iso;
            openModalEdit(ev);
          });
          list.appendChild(chip);
        }
        if (dayEvs.length > maxChips) {
          const more = document.createElement('div');
          more.className = 'cal-more';
          more.textContent = `+${dayEvs.length - maxChips} mais`;
          list.appendChild(more);
        }
        cell.appendChild(list);
      }

      el.calGrid.appendChild(cell);
    }
  }

  function renderCalendarDayModal() {
    const iso = state.calSelectedDate;
    const diaSem = weekdayFromIso(iso);
    el.calDayTitle.textContent = `${diaSem}, ${formatDateBr(iso)}`;

    const evs = state.eventos.filter((e) => e.data === iso);
    el.calDayEvents.innerHTML = '';
    if (!evs.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-list';
      empty.textContent = 'Nenhum evento agendado para esta data.';
      el.calDayEvents.appendChild(empty);
    } else {
      for (const ev of evs) {
        el.calDayEvents.appendChild(buildItemCard(ev));
      }
    }
  }

  function openDayModal(iso) {
    state.calSelectedDate = iso;
    renderCalendarDayModal();
    el.calDayModal.classList.remove('hidden');
  }

  function closeDayModal() {
    if (el.calDayModal) el.calDayModal.classList.add('hidden');
  }

  function renderCalendarList() {
    const monthPrefix = `${state.calYear}-${String(state.calMonth + 1).padStart(2, '0')}-`;
    let lista = state.eventos.filter((e) => typeof e.data === 'string' && e.data.startsWith(monthPrefix));
    if (state.calListFilter === 'pendentes') {
      lista = lista.filter((e) => e.status === 'A fazer');
    } else if (state.calListFilter === 'Obrigatório') {
      lista = lista.filter((e) => e.prioridade === 'Obrigatório' || e.prioridade === 'Obrigatória');
    } else if (['Alta', 'Baixa'].includes(state.calListFilter)) {
      lista = lista.filter((e) => e.prioridade === state.calListFilter);
    }

    el.calAllEvents.innerHTML = '';
    if (!lista.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-list';
      empty.textContent = 'Nenhum evento encontrado neste mês para este filtro.';
      el.calAllEvents.appendChild(empty);
      return;
    }
    for (const ev of lista) {
      el.calAllEvents.appendChild(buildItemCard(ev, { showDate: true }));
    }
  }

  // ===== MODAL CRIAR / EDITAR =====
  let modalDaysSelection = new Set();

  function renderDaysToggleGrid() {
    el.fieldDiasGrid.innerHTML = '';
    DIAS_SEMANA.forEach((dia, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `day-toggle${modalDaysSelection.has(dia) ? ' active' : ''}`;
      btn.textContent = DIAS_CURTOS[idx];
      btn.title = dia;
      btn.addEventListener('click', () => {
        if (modalDaysSelection.has(dia)) modalDaysSelection.delete(dia);
        else modalDaysSelection.add(dia);
        renderDaysToggleGrid();
      });
      el.fieldDiasGrid.appendChild(btn);
    });
  }

  function setModalType(tipo) {
    el.fieldTipo.value = tipo;
    el.modalTypeTabs.querySelectorAll('[data-modal-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.modalType === tipo);
    });
    el.groupDias.classList.toggle('hidden', tipo !== 'rotina');
    el.groupEventoMeta.classList.toggle('hidden', tipo !== 'evento');
    el.groupHora.classList.toggle('hidden', tipo === 'pendencia');
    el.fieldData.required = tipo === 'evento';
  }

  function openModalCreate(defaultType = 'rotina', defaults = {}) {
    el.modalError.classList.add('hidden');
    el.fieldId.value = '';
    el.modalTitle.textContent = defaultType === 'evento'
      ? 'Novo evento'
      : (defaultType === 'pendencia' ? 'Nova pendência' : 'Nova tarefa na rotina');
    el.modalTypeTabs.classList.remove('hidden');
    el.modalDelete.classList.add('hidden');

    el.fieldTitulo.value = '';
    el.fieldData.value = defaults.data || state.calSelectedDate || state.hojeData;
    el.fieldHora.value = '';
    el.fieldCategoria.value = '';
    el.fieldPrioridade.value = defaults.prioridade || 'Baixa';
    el.fieldStatus.value = defaults.status || 'A fazer';
    el.fieldObs.value = '';

    modalDaysSelection = new Set(
      defaults.dias_semana || [state.selectedDay !== 'TODAS' ? state.selectedDay : state.hojeDia]
    );
    renderDaysToggleGrid();
    setModalType(defaultType);
    el.modal.classList.remove('hidden');
    el.fieldTitulo.focus();
  }

  function openModalEdit(item) {
    el.modalError.classList.add('hidden');
    el.fieldId.value = item.id;
    el.modalTitle.textContent = item.tipo === 'evento'
      ? 'Editar evento'
      : (item.tipo === 'pendencia' ? 'Editar pendência' : 'Editar tarefa da rotina');
    el.modalTypeTabs.classList.add('hidden');
    el.modalDelete.classList.remove('hidden');

    el.fieldTitulo.value = item.titulo || '';
    el.fieldData.value = item.data || '';
    el.fieldHora.value = item.hora || '';
    el.fieldCategoria.value = item.categoria || '';
    el.fieldPrioridade.value = item.prioridade || 'Baixa';
    el.fieldStatus.value = item.status || 'A fazer';
    el.fieldObs.value = item.observacao || '';

    modalDaysSelection = new Set(Array.isArray(item.dias_semana) ? item.dias_semana : []);
    renderDaysToggleGrid();
    setModalType(item.tipo || 'rotina');
    el.modal.classList.remove('hidden');
    el.fieldTitulo.focus();
  }

  function closeModal() {
    el.modal.classList.add('hidden');
  }

  async function confirmDeleteItem(item) {
    if (!window.confirm(`Excluir "${item.titulo}"? Essa ação remove o item do Obsidian (fica registrado no Histórico).`)) {
      return false;
    }
    const res = await apiTarefas({ acao: 'apagar', id: item.id });
    if (!res.ok) {
      showFeedback(res.erro || 'Não foi possível excluir o item.', true);
      return false;
    }
    state.dirty = true;
    await fetchAll(true);
    showFeedback(`"${item.titulo}" excluído.`);
    return true;
  }

  // ===== EVENTOS DE UI =====
  function bindEvents() {
    el.btnNovaTarefa.addEventListener('click', () => openModalCreate('rotina'));
    el.btnNovaPendencia.addEventListener('click', () => openModalCreate('pendencia'));
    el.btnNovoEvento.addEventListener('click', () => openModalCreate('evento', { data: state.calSelectedDate }));
    el.btnEventoNoDia.addEventListener('click', () => openModalCreate('evento', { data: state.calSelectedDate }));

    if (el.pendenciasList) {
      el.pendenciasList.addEventListener('dragover', (e) => {
        if (!draggedPendenciaId || e.target !== el.pendenciasList) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const cards = el.pendenciasList.querySelectorAll('.task-card[data-pendencia-id]');
        if (!cards.length) return;
        const firstCard = cards[0];
        const lastCard = cards[cards.length - 1];
        const firstRect = firstCard.getBoundingClientRect();
        clearPendenciaDropIndicators();
        if (e.clientY <= firstRect.top) {
          if (firstCard.dataset.pendenciaId !== draggedPendenciaId) {
            firstCard.classList.add('is-drop-before');
          }
        } else if (lastCard.dataset.pendenciaId !== draggedPendenciaId) {
          lastCard.classList.add('is-drop-after');
        }
      });

      el.pendenciasList.addEventListener('drop', (e) => {
        if (!draggedPendenciaId || e.target !== el.pendenciasList) return;
        e.preventDefault();
        const sourceId = draggedPendenciaId;
        draggedPendenciaId = null;
        document.body.classList.remove('is-pendencia-dragging');
        clearPendenciaDropIndicators();
        if (!state.pendencias.length) return;
        const cards = el.pendenciasList.querySelectorAll('.task-card[data-pendencia-id]');
        if (!cards.length) return;
        const firstRect = cards[0].getBoundingClientRect();
        if (e.clientY <= firstRect.top) {
          movePendenciaById(sourceId, state.pendencias[0].id, 'before');
        } else {
          movePendenciaById(sourceId, state.pendencias[state.pendencias.length - 1].id, 'after');
        }
      });
    }

    el.btnResetRotina.addEventListener('click', async () => {
      const isTodas = state.selectedDay === 'TODAS';
      const msg = isTodas
        ? 'Colocar TODAS as tarefas da rotina semanal para "A fazer"?'
        : `Colocar todas as tarefas da rotina de ${state.selectedDay} para "A fazer"?`;
      if (!window.confirm(msg)) return;

      el.btnResetRotina.disabled = true;
      const body = isTodas ? { acao: 'resetar_dia' } : { acao: 'resetar_dia', dia_semana: [state.selectedDay] };
      const res = await apiTarefas(body);
      el.btnResetRotina.disabled = false;
      if (!res.ok) {
        showFeedback(res.erro || 'Erro ao resetar tarefas.', true);
        return;
      }
      state.dirty = true;
      await fetchAll(true);
      showFeedback(`${res.alteradas || 0} tarefa(s) redefinida(s) para "A fazer".`);
    });

    el.calPrev.addEventListener('click', () => {
      state.calMonth--;
      if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
      renderCalendario();
    });
    el.calNext.addEventListener('click', () => {
      state.calMonth++;
      if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
      renderCalendario();
    });
    el.calToday.addEventListener('click', () => {
      const [y, m] = state.hojeData.split('-').map(Number);
      state.calYear = y;
      state.calMonth = m - 1;
      state.calSelectedDate = state.hojeData;
      renderCalendario();
    });
    el.calModeMonth.addEventListener('click', () => {
      state.calMode = 'month';
      renderCalendario();
    });
    el.calModeList.addEventListener('click', () => {
      state.calMode = 'list';
      renderCalendario();
    });
    el.calListView.querySelectorAll('[data-cal-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.calListFilter = btn.dataset.calFilter;
        el.calListView.querySelectorAll('[data-cal-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderCalendarList();
      });
    });

    el.modalTypeTabs.querySelectorAll('[data-modal-type]').forEach((btn) => {
      btn.addEventListener('click', () => setModalType(btn.dataset.modalType));
    });
    el.btnDiasTodos.addEventListener('click', () => {
      modalDaysSelection = new Set(DIAS_SEMANA);
      renderDaysToggleGrid();
    });
    el.btnDiasUteis.addEventListener('click', () => {
      modalDaysSelection = new Set(['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta']);
      renderDaysToggleGrid();
    });

    el.modalClose.addEventListener('click', closeModal);
    el.modalCancel.addEventListener('click', closeModal);
    el.modal.addEventListener('click', (e) => {
      if (e.target === el.modal) closeModal();
    });
    if (el.calDayModalClose) {
      el.calDayModalClose.addEventListener('click', closeDayModal);
    }
    if (el.calDayModal) {
      el.calDayModal.addEventListener('click', (e) => {
        if (e.target === el.calDayModal) closeDayModal();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!el.modal.classList.contains('hidden')) closeModal();
      else if (el.calDayModal && !el.calDayModal.classList.contains('hidden')) closeDayModal();
    });
    if (window.matchMedia) {
      const mq = window.matchMedia('(max-width: 640px)');
      const onMqChange = () => {
        if (state.activeTab === 'calendario' && state.calMode === 'month') renderCalendarGrid();
      };
      if (mq.addEventListener) mq.addEventListener('change', onMqChange);
    }

    el.modalDelete.addEventListener('click', async () => {
      const id = el.fieldId.value;
      const all = [...state.rotina, ...state.pendencias, ...state.eventos];
      const item = all.find((x) => x.id === id);
      if (!item) return;
      const ok = await confirmDeleteItem(item);
      if (ok) closeModal();
    });

    el.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      el.modalError.classList.add('hidden');
      const id = el.fieldId.value.trim();
      const tipo = el.fieldTipo.value;
      const titulo = el.fieldTitulo.value.trim();

      if (!titulo) {
        el.modalError.textContent = 'Informe o título.';
        el.modalError.classList.remove('hidden');
        return;
      }
      if (tipo === 'rotina' && modalDaysSelection.size === 0) {
        el.modalError.textContent = 'Selecione pelo menos um dia da semana.';
        el.modalError.classList.remove('hidden');
        return;
      }
      if (tipo === 'evento' && !el.fieldData.value) {
        el.modalError.textContent = 'Informe a data do evento.';
        el.modalError.classList.remove('hidden');
        return;
      }

      const payload = {
        acao: id ? 'editar' : 'criar',
        tipo,
        titulo,
        prioridade: el.fieldPrioridade.value,
        status: el.fieldStatus.value,
        observacao: el.fieldObs.value.trim(),
      };
      if (id) payload.id = id;
      if (tipo === 'rotina') {
        payload.dias_semana = DIAS_SEMANA.filter((d) => modalDaysSelection.has(d));
        payload.hora = el.fieldHora.value || '';
      } else if (tipo === 'pendencia') {
        payload.secao = 'STAND-BY';
      } else if (tipo === 'evento') {
        payload.data = el.fieldData.value;
        payload.hora = el.fieldHora.value || '';
        payload.categoria = el.fieldCategoria.value.trim();
      }

      el.modalSave.disabled = true;
      el.modalSave.textContent = 'Salvando...';
      const res = await apiTarefas(payload);
      el.modalSave.disabled = false;
      el.modalSave.textContent = 'Salvar';

      if (!res.ok) {
        el.modalError.textContent = res.erro || 'Erro ao salvar.';
        el.modalError.classList.remove('hidden');
        return;
      }

      closeModal();
      if (tipo === 'evento' && payload.data) {
        state.calSelectedDate = payload.data;
        const [y, m] = payload.data.split('-').map(Number);
        state.calYear = y;
        state.calMonth = m - 1;
      }
      state.dirty = true;
      await fetchAll(true);
      showFeedback(id ? 'Item atualizado no Obsidian.' : 'Item criado no Obsidian.');
    });
  }

  window.AtaAgenda = {
    init({ getSession, onUnauthorized }) {
      getSessionFn = getSession;
      onUnauthorizedFn = onUnauthorized;
      bindEvents();
    },
    onTabActivated(tab) {
      state.activeTab = tab;
      if (tab === 'tarefas' || tab === 'calendario') {
        fetchAll(false);
      }
    },
    invalidate(opts = {}) {
      state.dirty = true;
      const focusDate = opts && typeof opts.focusDate === 'string' ? opts.focusDate : '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(focusDate)) {
        state.calSelectedDate = focusDate;
        const [y, m] = focusDate.split('-').map(Number);
        state.calYear = y;
        state.calMonth = m - 1;
      }
      if (state.loaded || state.activeTab === 'tarefas' || state.activeTab === 'calendario') {
        fetchAll(true);
      }
    },
    reset() {
      pendenciasEpoch++;
      activeReorderRequestId = 0;
      pendingReload = false;
      draggedItemId = null;
      draggedPendenciaId = null;
      lastConfirmedOrder = [];
      isReordering = false;
      reorderQueued = false;
      state.loaded = false;
      state.dirty = true;
      state.rotina = [];
      state.pendencias = [];
      state.eventos = [];
      state.activeTab = 'chat';
      closeModal();
      closeDayModal();
    },
  };
})();
