(() => {
  const SESSION_KEY = 'ata_session_v1';
  const PREFS_KEY = 'ata_ui_prefs_v1';
  const HISTORY_KEY = 'ata_chat_history_v1';
  const CONTEXT_KEY = 'ata_chat_context_v1';
  const MAX_HISTORY_ITEMS = 8;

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
  const voiceMode = document.getElementById('voice-mode');
  const clearBtn = document.getElementById('clear-btn');
  const logoutBtn = document.getElementById('logout-btn');

  const messagesEl = document.getElementById('messages');
  const emptyState = document.getElementById('empty-state');
  const chatInput = document.getElementById('chat-input');
  const sendBtn = document.getElementById('send-btn');
  const micBtn = document.getElementById('mic-btn');

  const recordingBar = document.getElementById('recording-bar');
  const composerBar = document.getElementById('composer-bar');
  const recTimer = document.getElementById('rec-timer');
  const recCancel = document.getElementById('rec-cancel');
  const recSend = document.getElementById('rec-send');

  let session = loadSession();
  let prefs = loadPrefs();
  let chatHistory = loadHistory();
  let chatContext = loadContext();
  let busy = false;
  let currentAudio = null;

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

  function loadPrefs() {
    try {
      return Object.assign({ autoTts: true, voiceMode: 'nativa' }, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'));
    } catch (_) {
      return { autoTts: true, voiceMode: 'nativa' };
    }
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

  function syncUiState() {
    ttsToggle.classList.toggle('active', prefs.autoTts);
    ttsToggle.textContent = prefs.autoTts ? 'Auto-voz' : 'Mudo';
    voiceMode.value = prefs.voiceMode;

    if (session) {
      loginView.classList.add('hidden');
      chatView.classList.remove('hidden');
      userBadge.textContent = `${session.usuario.nome} • ${session.usuario.perfil}`;
    } else {
      chatView.classList.add('hidden');
      loginView.classList.remove('hidden');
    }
  }

  function setBusy(state) {
    busy = state;
    statusOrb.classList.toggle('busy', state);
    sendBtn.disabled = state;
    micBtn.disabled = state;
  }

  function stopSpeaking() {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (currentAudio) {
      currentAudio.pause();
      currentAudio = null;
    }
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

  function speakText(text, audioB64, audioMime) {
    stopSpeaking();
    if (!text) return;

    if (audioB64) {
      try {
        const rateMatch = String(audioMime || '').match(/rate=(\d+)/);
        const rate = rateMatch ? Number(rateMatch[1]) : 24000;
        const wavUrl = String(audioMime || '').includes('L16')
          ? pcmBase64ToWavUrl(audioB64, rate)
          : `data:${audioMime || 'audio/wav'};base64,${audioB64}`;
        currentAudio = new Audio(wavUrl);
        currentAudio.playbackRate = 1.25;
        currentAudio.preservesPitch = true;
        currentAudio.play().catch(() => speakBrowserNative(text));
        return;
      } catch (_) {}
    }
    speakBrowserNative(text);
  }

  function speakBrowserNative(text) {
    if (!('speechSynthesis' in window)) return;
    const clean = String(text).replace(/[*_`#]/g, '');
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'pt-BR';
    utter.rate = 1.05;
    const voices = window.speechSynthesis.getVoices();
    const ptVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('pt-br'))
      || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('pt'));
    if (ptVoice) utter.voice = ptVoice;
    window.speechSynthesis.speak(utter);
  }

  function appendMessage({ role, text, metaLabel, isError, audioB64, audioMime, hint }) {
    if (emptyState) emptyState.classList.add('hidden');
    if (role === 'assistant') text = stripMarkdown(text);

    const el = document.createElement('div');
    el.className = `msg ${role}${isError ? ' error' : ''}`;
    if (hint) el.title = hint;

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const labelSpan = document.createElement('span');
    labelSpan.textContent = metaLabel || (role === 'user' ? 'Você' : 'ATA');
    meta.appendChild(labelSpan);

    if (role === 'assistant' && !isError && text) {
      const speakBtn = document.createElement('button');
      speakBtn.type = 'button';
      speakBtn.className = 'speak-again-btn';
      speakBtn.textContent = 'Ouvir';
      speakBtn.addEventListener('click', () => speakText(text, audioB64, audioMime));
      meta.appendChild(speakBtn);
    }

    const body = document.createElement('div');
    body.textContent = text;

    el.appendChild(meta);
    el.appendChild(body);
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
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
          voz_ia: prefs.autoTts && prefs.voiceMode === 'ia',
          historico_conversa: chatHistory.slice(-MAX_HISTORY_ITEMS),
          contexto_conversa: chatContext,
        }),
      });

      if (resp.status === 401) {
        saveSession(null);
        syncUiState();
        loginError.textContent = 'Sua sessão expirou. Entre novamente.';
        loginError.classList.remove('hidden');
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
      const mem = data.memoria;
      const memHint = mem
        ? `Memória: ${mem.mensagens_recebidas} msgs, pendência: ${mem.pendencia_recebida ? 'sim' : 'não'}${mem.completou_pendencia ? ' (completada)' : ''}, última pessoa: ${mem.usou_ultima_pessoa ? 'usada' : (mem.ultima_pessoa_recebida ? 'sim' : 'não')}`
        : 'Memória: o servidor não informou (workflow antigo publicado?)';
      if (window.console && console.debug) console.debug('[ATA]', memHint);
      appendMessage({
        role: 'assistant',
        text: data.resposta,
        metaLabel: domLabel,
        audioB64: data.audio_resposta_base64,
        audioMime: data.audio_resposta_mime,
        hint: memHint,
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
        chatHistory.push({ role: 'assistant', text: stripMarkdown(data.resposta), dominio: data.dominio || '' });
      }
      saveHistory();

      if (prefs.autoTts) {
        speakText(data.resposta, data.audio_resposta_base64, data.audio_resposta_mime);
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
    } catch (_) {
      loginError.textContent = 'Não foi possível conectar ao gateway do ATA.';
      loginError.classList.remove('hidden');
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = 'Entrar';
    }
  });

  clearBtn.addEventListener('click', () => {
    if (busy) return;
    clearConversationUiAndMemory();
  });

  logoutBtn.addEventListener('click', () => {
    clearConversationUiAndMemory();
    saveSession(null);
    syncUiState();
  });

  ttsToggle.addEventListener('click', () => {
    prefs.autoTts = !prefs.autoTts;
    if (!prefs.autoTts) stopSpeaking();
    savePrefs();
    syncUiState();
  });

  voiceMode.addEventListener('change', () => {
    prefs.voiceMode = voiceMode.value;
    savePrefs();
  });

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

  // Restaurar mensagens da aba atual caso existam no sessionStorage
  if (session && chatHistory.length > 0) {
    for (const item of chatHistory) {
      const domLabel = item.role === 'assistant' && item.dominio ? `ATA • ${String(item.dominio).toUpperCase()}` : undefined;
      appendMessage({ role: item.role, text: item.text, metaLabel: domLabel });
    }
  }

  syncUiState();
})();
