(() => {
  const SESSION_KEY = 'ata_session_v1';
  const PREFS_KEY = 'ata_ui_prefs_v1';
  const HISTORY_KEY = 'ata_chat_history_v1';
  const CONTEXT_KEY = 'ata_chat_context_v1';
  const MAX_HISTORY_ITEMS = 8;
  const ROUTE_TO_TAB = {
    '/home': 'chat',
    '/tasks': 'tarefas',
    '/calendar': 'calendario',
  };
  const TAB_TO_ROUTE = {
    chat: '/home',
    tarefas: '/tasks',
    calendario: '/calendar',
  };
  const TAB_TITLES = {
    chat: 'ATA — Chat',
    tarefas: 'ATA — Tarefas Diárias',
    calendario: 'ATA — Calendário',
  };

  function tabFromPath(pathname) {
    const clean = String(pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
    return ROUTE_TO_TAB[clean] || 'chat';
  }

  const loginView = document.getElementById('login-view');
  const chatView = document.getElementById('chat-view');
  const loginForm = document.getElementById('login-form');
  const loginUser = document.getElementById('login-user');
  const loginPass = document.getElementById('login-pass');
  const loginBtn = document.getElementById('login-btn');
  const loginError = document.getElementById('login-error');

  const statusOrb = document.getElementById('status-orb');
  const userBadge = document.getElementById('user-badge');
  const ttsToggle = document.getElementById('tts-toggle');
  const stopVoiceBtn = document.getElementById('stop-voice-btn');
  const briefingBtn = document.getElementById('briefing-btn');
  const clearBtn = document.getElementById('clear-btn');
  const logoutBtn = document.getElementById('logout-btn');

  const homeWorkspace = document.getElementById('home-workspace');
  const stagePanel = document.getElementById('stage-panel');
  const stageDefault = document.getElementById('stage-default');
  const stageContent = document.getElementById('stage-content');
  const stagePill = document.getElementById('stage-pill');
  const stageStatus = document.getElementById('stage-status');
  const jarvisCore = document.getElementById('jarvis-core');

  const messagesEl = document.getElementById('messages');
  const emptyState = document.getElementById('empty-state');
  const chatInput = document.getElementById('chat-input');
  const sendBtn = document.getElementById('send-btn');
  const micBtn = document.getElementById('mic-btn');

  const panelTarefas = document.getElementById('panel-tarefas');
  const panelCalendario = document.getElementById('panel-calendario');
  const navTabs = Array.from(document.querySelectorAll('.nav-tab[data-tab]'));

  const recordingBar = document.getElementById('recording-bar');
  const composerBar = document.getElementById('composer-bar');
  const recTimer = document.getElementById('rec-timer');
  const recCancel = document.getElementById('rec-cancel');
  const recSend = document.getElementById('rec-send');

  // Se o HTML e o JS estiverem em versões diferentes (cache), avisa em vez de deixar a tela vazia
  const requiredEls = {
    loginView, chatView, loginForm, loginUser, loginPass, loginBtn, loginError,
    statusOrb, userBadge, ttsToggle, stopVoiceBtn, briefingBtn, clearBtn, logoutBtn,
    messagesEl, homeWorkspace, panelTarefas, panelCalendario,
    chatInput, sendBtn, micBtn, recordingBar, composerBar, recTimer, recCancel, recSend,
  };
  const missingEls = Object.keys(requiredEls).filter((k) => !requiredEls[k]);
  if (missingEls.length) {
    console.error('[ATA] Elementos ausentes no HTML (versões misturadas em cache?):', missingEls.join(', '));
    const notice = document.createElement('div');
    notice.style.cssText = 'padding:2rem;color:#e1e1e6;font-family:sans-serif;text-align:center';
    notice.textContent = 'O ATA foi atualizado, mas parte dos arquivos antigos ficou em cache. Recarregue a página (Ctrl + Shift + R) ou limpe os dados do site.';
    document.body.prepend(notice);
    return;
  }

  let session = loadSession();
  let prefs = loadPrefs();
  let chatHistory = loadHistory();
  let chatContext = loadContext();
  let activeTab = 'chat';
  let busy = false;
  let currentAudio = null;
  let currentAudioUrl = null;
  let currentSpeakBtn = null;

  let mediaRecorder = null;
  let mediaStream = null;
  let audioChunks = [];
  let discardRecording = false;
  let recInterval = null;
  let recSeconds = 0;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  function loadSession() {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (s && s.token && s.usuario && (!s.usuario.exp || s.usuario.exp * 1000 > Date.now())) {
        return s;
      }
    } catch (_) {}
    return null;
  }

  function saveSession(s) {
    session = s;
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  }

  // Só existe a voz do Gemini: a preferência antiga "voiceMode" é descartada na primeira carga
  function loadPrefs() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
    } catch (_) {}
    const p = { autoTts: saved.autoTts !== false };
    if ('voiceMode' in saved) localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    return p;
  }

  function savePrefs() {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }

  function loadHistory() {
    try {
      const h = JSON.parse(sessionStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(h) ? h.slice(-MAX_HISTORY_ITEMS) : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistory() {
    chatHistory = chatHistory.slice(-MAX_HISTORY_ITEMS);
    sessionStorage.setItem(HISTORY_KEY, JSON.stringify(chatHistory));
  }

  // Contexto estruturado da conversa: última pessoa citada + pendência da última ação incompleta
  function emptyContext() {
    return { ultima_pessoa: '', pendencia: null };
  }

  function loadContext() {
    try {
      const c = JSON.parse(sessionStorage.getItem(CONTEXT_KEY) || 'null');
      if (c && typeof c === 'object') {
        return {
          ultima_pessoa: typeof c.ultima_pessoa === 'string' ? c.ultima_pessoa : '',
          pendencia: c.pendencia && typeof c.pendencia === 'object' ? c.pendencia : null,
        };
      }
    } catch (_) {}
    return emptyContext();
  }

  function saveContext() {
    sessionStorage.setItem(CONTEXT_KEY, JSON.stringify(chatContext));
  }

  // Remove marcações de markdown (**, __, crases) do texto exibido
  function stripMarkdown(text) {
    return String(text || '')
      .replace(/\*\*|__/g, '')
      .replace(/`+/g, '');
  }

  function clearConversationUiAndMemory() {
    stopSpeaking();
    chatHistory = [];
    chatContext = emptyContext();
    sessionStorage.removeItem(HISTORY_KEY);
    sessionStorage.removeItem(CONTEXT_KEY);
    messagesEl.querySelectorAll('.msg').forEach((el) => el.remove());
    if (emptyState) emptyState.classList.remove('hidden');
  }

  function expireSession() {
    if (window.AtaAgenda) window.AtaAgenda.reset();
    if (window.AtaTelemetry) window.AtaTelemetry.stop();
    saveSession(null);
    syncUiState();
    loginError.textContent = 'Sua sessão expirou. Entre novamente.';
    loginError.classList.remove('hidden');
  }

  function syncUiState() {
    ttsToggle.classList.toggle('active', prefs.autoTts);
    ttsToggle.textContent = prefs.autoTts ? 'Auto-voz' : 'Mudo';

    if (session) {
      loginView.classList.add('hidden');
      chatView.classList.remove('hidden');
      userBadge.textContent = `${session.usuario.nome} • ${session.usuario.perfil}`;
    } else {
      chatView.classList.add('hidden');
      loginView.classList.remove('hidden');
    }
  }

  const PRESENCE_LABELS = {
    idle: 'Pronto',
    recording: 'Ouvindo',
    busy: 'Processando',
    speaking: 'Falando',
  };

  function syncPresenceState() {
    const isRec = Boolean(mediaRecorder && mediaRecorder.state === 'recording');
    const isSpeaking = Boolean(currentAudio && !currentAudio.paused);
    const mode = isRec ? 'recording' : (busy ? 'busy' : (isSpeaking ? 'speaking' : 'idle'));

    for (const target of [statusOrb, jarvisCore, stagePill]) {
      if (!target) continue;
      target.classList.toggle('busy', mode === 'busy');
      target.classList.toggle('is-busy', mode === 'busy');
      target.classList.toggle('is-recording', mode === 'recording');
      target.classList.toggle('is-speaking', mode === 'speaking');
    }
    if (stageStatus) stageStatus.textContent = PRESENCE_LABELS[mode] || PRESENCE_LABELS.idle;
    if (window.AtaJarvisOrb) window.AtaJarvisOrb.setMode(mode);
  }

  function setBusy(state) {
    busy = state;
    sendBtn.disabled = state;
    micBtn.disabled = state;
    briefingBtn.disabled = state;
    syncPresenceState();
  }

  // Volta os botões de voz ao estado parado e libera o áudio atual
  function resetSpeakingUi() {
    if (currentSpeakBtn) {
      currentSpeakBtn.textContent = 'Ouvir';
      currentSpeakBtn.classList.remove('playing');
      currentSpeakBtn = null;
    }
    if (currentAudioUrl && currentAudioUrl.startsWith('blob:')) URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
    currentAudio = null;
    stopVoiceBtn.classList.add('hidden');
    syncPresenceState();
  }

  function stopSpeaking() {
    const audio = currentAudio;
    resetSpeakingUi();
    if (audio) audio.pause();
  }

  // Converte PCM 16-bit mono (audio/L16;rate=24000 retornado pelo Gemini TTS) em WAV reproduzível no navegador
  function pcmBase64ToWavUrl(base64Pcm, sampleRate = 24000) {
    const bin = atob(base64Pcm);
    const pcmLen = bin.length;
    const buffer = new ArrayBuffer(44 + pcmLen);
    const view = new DataView(buffer);

    function writeStr(offset, str) {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + pcmLen, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, pcmLen, true);

    const bytes = new Uint8Array(buffer, 44);
    for (let i = 0; i < pcmLen; i++) bytes[i] = bin.charCodeAt(i);

    const blob = new Blob([buffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  // Toca somente o áudio do Gemini TTS (sem voz nativa do aparelho)
  function speakText(audioB64, audioMime, speakBtn) {
    stopSpeaking();
    if (!audioB64) return;

    try {
      const rateMatch = String(audioMime || '').match(/rate=(\d+)/);
      const rate = rateMatch ? Number(rateMatch[1]) : 24000;
      const url = String(audioMime || '').includes('L16')
        ? pcmBase64ToWavUrl(audioB64, rate)
        : `data:${audioMime || 'audio/wav'};base64,${audioB64}`;
      const audio = new Audio(url);
      audio.playbackRate = 1.25;
      audio.preservesPitch = true;

      currentAudio = audio;
      currentAudioUrl = url;
      currentSpeakBtn = speakBtn || null;
      if (currentSpeakBtn) {
        currentSpeakBtn.textContent = 'Parar';
        currentSpeakBtn.classList.add('playing');
      }
      stopVoiceBtn.classList.remove('hidden');

      const finish = () => {
        if (currentAudio === audio) resetSpeakingUi();
      };
      audio.addEventListener('play', syncPresenceState);
      audio.addEventListener('ended', finish);
      audio.addEventListener('pause', finish);
      audio.addEventListener('error', finish);
      audio.play().then(syncPresenceState).catch(finish);
    } catch (_) {
      resetSpeakingUi();
    }
  }

  function appendMessage({ role, text, metaLabel, isError, audioB64, audioMime, hint, audioMissing, isInstant, latencyMs }) {
    if (emptyState) emptyState.classList.add('hidden');
    if (role === 'assistant') text = stripMarkdown(text);

    const el = document.createElement('div');
    el.className = `msg ${role}${isError ? ' error' : ''}`;
    if (hint) el.title = hint;

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const metaLeft = document.createElement('span');
    metaLeft.className = 'msg-meta-left';

    const labelSpan = document.createElement('span');
    labelSpan.textContent = metaLabel || (role === 'user' ? 'Você' : 'ATA');
    metaLeft.appendChild(labelSpan);

    if (role === 'assistant' && isInstant && !isError) {
      const badge = document.createElement('span');
      badge.className = 'instant-badge';
      badge.textContent = '⚡';
      badge.title = latencyMs
        ? `Comando instantâneo executado sem IA (${latencyMs} ms)`
        : 'Comando instantâneo executado sem chamar IA';
      metaLeft.appendChild(badge);
    }

    meta.appendChild(metaLeft);

    let speakBtn = null;
    if (role === 'assistant' && !isError && text && audioB64) {
      speakBtn = document.createElement('button');
      speakBtn.type = 'button';
      speakBtn.className = 'speak-again-btn';
      speakBtn.textContent = 'Ouvir';
      speakBtn.addEventListener('click', () => {
        if (currentSpeakBtn === speakBtn) stopSpeaking();
        else speakText(audioB64, audioMime, speakBtn);
      });
      meta.appendChild(speakBtn);
    } else if (role === 'assistant' && !isError && text && audioMissing) {
      const missing = document.createElement('span');
      missing.className = 'audio-missing';
      missing.textContent = 'sem áudio';
      missing.title = 'A voz do Gemini não foi gerada para esta resposta.';
      meta.appendChild(missing);
    }

    const body = document.createElement('div');
    body.textContent = text;

    el.appendChild(meta);
    el.appendChild(body);
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    body.speakBtn = speakBtn;
    return body;
  }

  async function sendToAssistant({ texto = '', audioBase64 = '', audioMime = '' }) {
    if (busy || !session) return;
    setBusy(true);
    stopSpeaking();

    let userBodyEl = null;
    if (audioBase64) {
      userBodyEl = appendMessage({ role: 'user', text: 'Transcrevendo áudio...', metaLabel: 'Áudio' });
    } else {
      appendMessage({ role: 'user', text: texto, metaLabel: 'Você' });
    }

    const thinkingBody = appendMessage({ role: 'assistant', text: 'Pensando...', metaLabel: 'ATA' });

    try {
      const resp = await fetch('/api/assistente', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          texto,
          audio_base64: audioBase64,
          audio_mime: audioMime,
          voz_ia: prefs.autoTts,
          historico_conversa: chatHistory.slice(-MAX_HISTORY_ITEMS),
          contexto_conversa: chatContext,
        }),
      });

      if (resp.status === 401) {
        expireSession();
        return;
      }

      const data = await resp.json();
      thinkingBody.parentElement.remove();

      if (!data.ok) {
        // Erro do servidor: descarta a pendência para não reaproveitá-la por engano (mantém a última pessoa)
        chatContext.pendencia = null;
        saveContext();
        if (userBodyEl) userBodyEl.textContent = '(Áudio não processado)';
        appendMessage({ role: 'assistant', text: data.erro || 'Erro ao processar comando.', metaLabel: 'ATA • Erro', isError: true });
        return;
      }

      const textoUsuarioFinal = data.transcricao || texto;
      if (userBodyEl && data.transcricao) {
        userBodyEl.textContent = data.transcricao;
      }

      const domLabel = data.dominio ? `ATA • ${data.dominio.toUpperCase()}` : 'ATA';
      const isInstant = data.modo_execucao === 'instantaneo';
      const mem = data.memoria;
      const modoHint = data.modo_execucao ? ` • modo: ${data.modo_execucao}${data.latencia_ms ? ` (${data.latencia_ms}ms)` : ''}` : '';
      const memHint = mem
        ? `Memória: ${mem.mensagens_recebidas} msgs, pendência: ${mem.pendencia_recebida ? 'sim' : 'não'}${mem.completou_pendencia ? ' (completada)' : ''}, última pessoa: ${mem.usou_ultima_pessoa ? 'usada' : (mem.ultima_pessoa_recebida ? 'sim' : 'não')}${modoHint}`
        : 'Memória: o servidor não informou (workflow antigo publicado?)';
      if (window.console && console.debug) console.debug('[ATA]', memHint);
      const vozPedida = prefs.autoTts;
      const respostaBody = appendMessage({
        role: 'assistant',
        text: data.resposta,
        metaLabel: domLabel,
        audioB64: data.audio_resposta_base64,
        audioMime: data.audio_resposta_mime,
        hint: memHint,
        audioMissing: vozPedida && !data.audio_resposta_base64,
        isInstant,
        latencyMs: data.latencia_ms || null,
      });

      // O servidor devolve o contexto atualizado: pendência some quando a ação é concluída
      if (data.contexto_conversa && typeof data.contexto_conversa === 'object') {
        chatContext = {
          ultima_pessoa: String(data.contexto_conversa.ultima_pessoa || ''),
          pendencia: data.contexto_conversa.pendencia || null,
        };
        saveContext();
      }

      if (textoUsuarioFinal) {
        chatHistory.push({ role: 'user', text: textoUsuarioFinal });
      }
      if (data.resposta) {
        chatHistory.push({
          role: 'assistant',
          text: stripMarkdown(data.resposta),
          dominio: data.dominio || '',
          modo: data.modo_execucao || '',
        });
      }
      saveHistory();

      if (prefs.autoTts && data.audio_resposta_base64) {
        speakText(data.audio_resposta_base64, data.audio_resposta_mime, respostaBody.speakBtn);
      }

      // Se o chat alterou tarefas/calendário, força recarga nas abas visuais
      const tocouTarefas = data.dominio === 'tarefas'
        || data.dominio === 'multiplo'
        || (Array.isArray(data.acoes) && data.acoes.some((a) => a && a.dominio === 'tarefas'));
      if (window.AtaAgenda && tocouTarefas) {
        const evtData = (data.dados && data.dados.item && data.dados.item.tipo === 'evento' && data.dados.item.data)
          ? data.dados.item.data
          : '';
        window.AtaAgenda.invalidate({ focusDate: evtData });
      }
    } catch (err) {
      thinkingBody.parentElement.remove();
      appendMessage({
        role: 'assistant',
        text: 'Falha de conexão com o servidor do ATA.',
        metaLabel: 'ATA • Rede',
        isError: true,
      });
    } finally {
      setBusy(false);
    }
  }

  // LOGIN SUBMIT
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.classList.add('hidden');
    loginBtn.disabled = true;
    loginBtn.textContent = 'Autenticando...';

    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          usuario: loginUser.value.trim(),
          senha: loginPass.value,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        loginError.textContent = data.erro || 'Falha na autenticação.';
        loginError.classList.remove('hidden');
        return;
      }
      loginPass.value = '';
      saveSession({ token: data.token, usuario: data.usuario });
      syncUiState();
      if (window.AtaAgenda) window.AtaAgenda.onTabActivated(activeTab);
      if (window.AtaTelemetry) {
        window.AtaTelemetry.setActiveTab(activeTab);
        window.AtaTelemetry.start();
      }
    } catch (_) {
      loginError.textContent = 'Não foi possível conectar ao gateway do ATA.';
      loginError.classList.remove('hidden');
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = 'Entrar';
    }
  });

  briefingBtn.addEventListener('click', () => {
    if (busy || !session) return;
    if (activeTab !== 'chat') setActiveTab('chat', { historyMode: 'push' });
    const h = new Date().getHours();
    const saudacao = h >= 5 && h < 12 ? 'Bom dia ATA' : (h >= 12 && h < 18 ? 'Boa tarde ATA' : 'Boa noite ATA');
    sendToAssistant({ texto: saudacao });
  });

  clearBtn.addEventListener('click', () => {
    if (busy) return;
    clearConversationUiAndMemory();
  });

  logoutBtn.addEventListener('click', () => {
    clearConversationUiAndMemory();
    if (window.AtaAgenda) window.AtaAgenda.reset();
    if (window.AtaTelemetry) window.AtaTelemetry.stop();
    setActiveTab('chat', { historyMode: 'replace' });
    saveSession(null);
    syncUiState();
  });

  ttsToggle.addEventListener('click', () => {
    prefs.autoTts = !prefs.autoTts;
    if (!prefs.autoTts) stopSpeaking();
    savePrefs();
    syncUiState();
  });

  stopVoiceBtn.addEventListener('click', stopSpeaking);

  // ENVIO DE TEXTO
  function triggerSendText() {
    const val = chatInput.value.trim();
    if (!val || busy) return;
    chatInput.value = '';
    chatInput.style.height = 'auto';
    sendToAssistant({ texto: val });
  }

  sendBtn.addEventListener('click', triggerSendText);

  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      triggerSendText();
    }
  });

  chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = `${Math.min(chatInput.scrollHeight, 130)}px`;
  });

  // GRAVAÇÃO DE ÁUDIO (Android Chrome + iOS Safari + Desktop)
  function pickSupportedAudioMime() {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) return c;
    }
    return '';
  }

  function formatSec(s) {
    const m = String(Math.floor(s / 60)).padStart(2, '0');
    const sec = String(s % 60).padStart(2, '0');
    return `${m}:${sec}`;
  }

  function cleanupRecordingUi() {
    clearInterval(recInterval);
    recInterval = null;
    recordingBar.classList.add('hidden');
    composerBar.classList.remove('hidden');
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    syncPresenceState();
  }

  micBtn.addEventListener('click', async () => {
    if (busy) return;
    stopSpeaking();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      appendMessage({
        role: 'assistant',
        text: 'O navegador bloqueou o microfone porque a página não está em HTTPS. Acesse via https://SEU_IP:8443 ou pela URL HTTPS do Tailscale Funnel.',
        metaLabel: 'ATA • Microfone',
        isError: true,
      });
      return;
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chosenMime = pickSupportedAudioMime();
      mediaRecorder = chosenMime ? new MediaRecorder(mediaStream, { mimeType: chosenMime }) : new MediaRecorder(mediaStream);
      audioChunks = [];
      discardRecording = false;

      mediaRecorder.addEventListener('dataavailable', (ev) => {
        if (ev.data && ev.data.size > 0) audioChunks.push(ev.data);
      });

      mediaRecorder.addEventListener('stop', () => {
        const mimeUsed = mediaRecorder.mimeType || chosenMime || 'audio/webm';
        cleanupRecordingUi();
        if (discardRecording || audioChunks.length === 0) return;

        const blob = new Blob(audioChunks, { type: mimeUsed });
        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = String(reader.result || '');
          const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          if (b64) sendToAssistant({ audioBase64: b64, audioMime: mimeUsed });
        };
        reader.readAsDataURL(blob);
      });

      mediaRecorder.start();
      recSeconds = 0;
      recTimer.textContent = '00:00';
      composerBar.classList.add('hidden');
      recordingBar.classList.remove('hidden');
      syncPresenceState();
      recInterval = setInterval(() => {
        recSeconds += 1;
        recTimer.textContent = formatSec(recSeconds);
      }, 1000);
    } catch (_) {
      cleanupRecordingUi();
      appendMessage({
        role: 'assistant',
        text: 'Permissão de microfone negada no navegador.',
        metaLabel: 'ATA • Microfone',
        isError: true,
      });
    }
  });

  recCancel.addEventListener('click', () => {
    discardRecording = true;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    else cleanupRecordingUi();
  });

  recSend.addEventListener('click', () => {
    discardRecording = false;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  });

  function setActiveTab(tab, { historyMode = 'push' } = {}) {
    const resolvedTab = TAB_TO_ROUTE[tab] ? tab : 'chat';
    activeTab = resolvedTab;
    navTabs.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === resolvedTab));
    const isChat = resolvedTab === 'chat';
    homeWorkspace.classList.toggle('hidden', !isChat);
    panelTarefas.classList.toggle('hidden', resolvedTab !== 'tarefas');
    panelCalendario.classList.toggle('hidden', resolvedTab !== 'calendario');
    clearBtn.classList.toggle('hidden', !isChat);

    if (!isChat) {
      composerBar.classList.add('hidden');
      recordingBar.classList.add('hidden');
    } else {
      const recording = Boolean(mediaRecorder && mediaRecorder.state === 'recording');
      composerBar.classList.toggle('hidden', recording);
      recordingBar.classList.toggle('hidden', !recording);
    }

    const targetPath = TAB_TO_ROUTE[resolvedTab] || '/home';
    if (historyMode !== 'none' && window.history && window.location.pathname !== targetPath) {
      if (historyMode === 'replace') window.history.replaceState({ tab: resolvedTab }, '', targetPath);
      else window.history.pushState({ tab: resolvedTab }, '', targetPath);
    }
    document.title = TAB_TITLES[resolvedTab] || 'ATA — Assistente Autônomo';

    if (session && window.AtaAgenda) window.AtaAgenda.onTabActivated(resolvedTab);
    if (window.AtaTelemetry) window.AtaTelemetry.setActiveTab(resolvedTab);
  }

  navTabs.forEach((btn) => {
    btn.addEventListener('click', () => setActiveTab(btn.dataset.tab, { historyMode: 'push' }));
  });

  document.querySelectorAll('[data-quick-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (busy || !session) return;
      const texto = btn.dataset.quickPrompt;
      if (texto) sendToAssistant({ texto });
    });
  });

  window.addEventListener('popstate', () => {
    setActiveTab(tabFromPath(window.location.pathname), { historyMode: 'none' });
  });

  if (window.AtaAgenda) {
    window.AtaAgenda.init({
      getSession: () => session,
      onUnauthorized: expireSession,
    });
  }

  if (window.AtaTelemetry) {
    window.AtaTelemetry.init({
      getSession: () => session,
      onUnauthorized: expireSession,
    });
  }

  // Restaurar mensagens da aba atual caso existam no sessionStorage
  if (session && chatHistory.length > 0) {
    for (const item of chatHistory) {
      const domLabel = item.role === 'assistant' && item.dominio ? `ATA • ${String(item.dominio).toUpperCase()}` : undefined;
      appendMessage({
        role: item.role,
        text: item.text,
        metaLabel: domLabel,
        isInstant: item.role === 'assistant' && item.modo === 'instantaneo',
      });
    }
  }

  // Gancho pronto para exibir conteúdos ricos (imagens, projetos, cards) nos 60% à esquerda no desktop
  window.AtaStage = {
    show(content) {
      if (!stageContent || !stageDefault) return;
      stageContent.innerHTML = '';
      if (content instanceof Node) stageContent.appendChild(content);
      else stageContent.textContent = String(content || '');
      stageDefault.classList.add('hidden');
      stageContent.classList.remove('hidden');
      if (stagePanel) stagePanel.classList.add('has-stage-content');
      if (window.AtaTelemetry) window.AtaTelemetry.setStageContentVisible(true);
    },
    clear() {
      if (!stageContent || !stageDefault) return;
      stageContent.innerHTML = '';
      stageContent.classList.add('hidden');
      stageDefault.classList.remove('hidden');
      if (stagePanel) stagePanel.classList.remove('has-stage-content');
      if (window.AtaTelemetry) window.AtaTelemetry.setStageContentVisible(false);
    },
  };

  setActiveTab(tabFromPath(window.location.pathname), { historyMode: 'replace' });
  syncUiState();
  syncPresenceState();
  if (window.AtaTelemetry) {
    if (session) window.AtaTelemetry.start();
    else window.AtaTelemetry.stop();
  }
})();
