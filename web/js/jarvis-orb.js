(() => {
  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;

  // Paleta aprovada pelo PO: Prata / Platina (identidade ATA) + 3 estados reativos
  const MODES = {
    idle: {
      speed: 0.46,
      energy: 0.28,
      glow: 0.36,
      c1: [246, 248, 255], // Platina luminoso
      c2: [196, 206, 224], // Prata / titânio metálico
      c3: [112, 124, 148], // Aço / grafite azulado
    },
    busy: {
      speed: 1.62,
      energy: 0.84,
      glow: 0.58,
      c1: [254, 243, 199], // Âmbar claro
      c2: [251, 191, 36],  // Âmbar energia
      c3: [180, 102, 12],  // Âmbar profundo
    },
    recording: {
      speed: 1.24,
      energy: 0.92,
      glow: 0.6,
      c1: [254, 215, 215], // Vermelho claro
      c2: [248, 113, 113], // Vermelho pulso
      c3: [185, 28, 28],   // Vermelho profundo
    },
    speaking: {
      speed: 1.18,
      energy: 0.9,
      glow: 0.56,
      c1: [255, 255, 255], // Branco / platina vibrante
      c2: [226, 236, 252], // Platina intenso
      c3: [148, 166, 196], // Aço luminoso
    },
  };

  // --- PRNG DETERMINÍSTICO (Mulberry32) PARA GEOMETRIA ÚNICA NO BOOT ---
  function createRng(seed) {
    let a = seed >>> 0;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Direções discretas (ortogonais + 45°) para trilhas de circuito esférico
  const DIR_DLAT = new Float32Array([1, 0.7071, 0, -0.7071, -1, -0.7071, 0, 0.7071]);
  const DIR_DLON = new Float32Array([0, 0.7071, 1, 0.7071, 0, -0.7071, -1, -0.7071]);

  // Arcos e segmentos estáticos pré-alocados (zero alocação por frame)
  const HUD_OUTER_STARTS = new Float32Array([0.14, 2.26, 4.38]);
  const HUD_OUTER_SPANS = new Float32Array([0.92, 0.72, 1.06]);
  const RING1_TRACE_STARTS = new Float32Array([0.08, 1.18, 2.42, 3.64, 4.96]);
  const RING1_TRACE_SPANS = new Float32Array([0.58, 0.74, 0.52, 0.78, 0.62]);
  const RING2_TRACE_STARTS = new Float32Array([0.24, 2.28, 4.32]);
  const RING2_TRACE_SPANS = new Float32Array([1.08, 0.92, 1.16]);

  // Gera geometria pré-alocada de uma Esfera Neural 3D em TypedArrays
  function buildNeuralSphere(opts) {
    const rng = createRng(opts.seed);
    const tmpX = [];
    const tmpY = [];
    const tmpZ = [];
    const starts = [];
    const lens = [];
    const shells = [];
    const brights = [];
    const widths = [];
    const phases = [];
    const synIdx = [];
    const synRad = [];
    const synPh = [];
    const synSh = [];

    function pushPoint(lat, lon, r) {
      const cosL = Math.cos(lat);
      tmpX.push(r * cosL * Math.cos(lon));
      tmpY.push(r * Math.sin(lat));
      tmpZ.push(r * cosL * Math.sin(lon));
    }

    function addCircuitFilament(startLat, startLon, baseR, minR, maxR, steps, stepLen, shellId, bright, width, synChance) {
      const firstIdx = tmpX.length;
      let lat = startLat;
      let lon = startLon;
      let r = baseR;
      let dir = Math.floor(rng() * 8);

      pushPoint(lat, lon, r);
      if (rng() < synChance) {
        synIdx.push(firstIdx);
        synRad.push(1.15 + rng() * 1.1);
        synPh.push(rng() * TAU);
        synSh.push(shellId);
      }

      for (let s = 0; s < steps; s++) {
        // Mudança ortogonal ou 45° para estética nítida de circuito neural
        if (s > 0 && rng() < 0.72) {
          const turnRoll = rng();
          const delta = turnRoll < 0.42 ? 1 : (turnRoll < 0.84 ? -1 : (turnRoll < 0.92 ? 2 : -2));
          dir = (dir + delta + 8) & 7;
        }

        const segLen = stepLen * (0.68 + rng() * 0.64);
        const cosClamp = Math.max(0.32, Math.cos(lat));
        const dLat = DIR_DLAT[dir] * segLen;
        const dLon = (DIR_DLON[dir] * segLen) / cosClamp;

        let nextLat = lat + dLat;
        if (nextLat > 1.38 || nextLat < -1.38) {
          dir = (dir + 4) & 7;
          nextLat = Math.max(-1.36, Math.min(1.36, lat - dLat * 0.6));
        }
        const nextLon = lon + dLon;

        // Micro-degrau radial ocasional dá volume real entre camadas do circuito
        let nextR = r;
        if (s > 0 && rng() < 0.24) {
          nextR = Math.max(minR, Math.min(maxR, r + (rng() < 0.5 ? -0.028 : 0.028)));
        }

        // Subdivisão intermediária para abraçar a curvatura esférica sem cortar corda
        if (segLen > 0.22) {
          pushPoint((lat + nextLat) * 0.5, (lon + nextLon) * 0.5, (r + nextR) * 0.5);
        }

        lat = nextLat;
        lon = nextLon;
        r = nextR;
        const vIdx = tmpX.length;
        pushPoint(lat, lon, r);

        if ((s === steps - 1 || (s > 0 && rng() < 0.16)) && rng() < synChance) {
          synIdx.push(vIdx);
          synRad.push(1.05 + rng() * 1.15);
          synPh.push(rng() * TAU);
          synSh.push(shellId);
        }
      }

      const count = tmpX.length - firstIdx;
      if (count >= 2) {
        starts.push(firstIdx);
        lens.push(count);
        shells.push(shellId);
        brights.push(bright);
        widths.push(width);
        phases.push(rng() * TAU);
      }
    }

    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    // Sub-casca 0: Núcleo interno denso (r = 0.30..0.44)
    for (let i = 0; i < opts.innerCount; i++) {
      const u = (i + 0.5) / opts.innerCount;
      const lat = Math.asin(1 - 2 * u) * 0.92 + (rng() - 0.5) * 0.14;
      const lon = i * goldenAngle + (rng() - 0.5) * 0.24;
      const r = 0.30 + rng() * 0.14;
      const steps = 4 + Math.floor(rng() * 4);
      addCircuitFilament(
        lat, lon, r, 0.29, 0.44, steps,
        0.22, 0,
        0.64 + rng() * 0.36,
        0.72 + rng() * 0.42,
        opts.synChance * 0.6
      );
    }

    // Sub-casca 1: Casca neural principal em clusters com respiros orgânicos (r = 0.62..0.78)
    const clusterCount = opts.clusterCount;
    const perCluster = Math.max(1, Math.floor(opts.mainCount / clusterCount));
    let mainCreated = 0;
    for (let c = 0; c < clusterCount; c++) {
      const u = (c + 0.5) / clusterCount;
      const cLat = Math.asin(1 - 2 * u) * 0.88;
      const cLon = c * goldenAngle;
      const clusterR = 0.64 + rng() * 0.11;
      const members = c === clusterCount - 1 ? (opts.mainCount - mainCreated) : perCluster;

      for (let m = 0; m < members; m++) {
        const lat = Math.max(-1.3, Math.min(1.3, cLat + (rng() - 0.5) * 0.34));
        const lon = cLon + (rng() - 0.5) * 0.44;
        const r = Math.max(0.62, Math.min(0.78, clusterR + (rng() - 0.5) * 0.065));
        const steps = 5 + Math.floor(rng() * 5);
        addCircuitFilament(
          lat, lon, r, 0.62, 0.78, steps,
          0.19, 1,
          0.52 + rng() * 0.48,
          0.78 + rng() * 0.56,
          opts.synChance
        );
        mainCreated++;
      }
    }

    // Sub-casca 2: Faixas externas fragmentadas / calotas polares (r = 0.84..0.93)
    for (let i = 0; i < opts.outerCount; i++) {
      const isPolar = i % 3 !== 0;
      const sign = i % 2 === 0 ? 1 : -1;
      const lat = isPolar
        ? sign * (0.64 + rng() * 0.62)
        : (rng() - 0.5) * 0.78;
      const lon = i * goldenAngle * 1.37 + rng() * 0.4;
      const r = 0.84 + rng() * 0.09;
      const steps = 3 + Math.floor(rng() * 4);
      addCircuitFilament(
        lat, lon, r, 0.84, 0.93, steps,
        0.17, 2,
        0.44 + rng() * 0.48,
        0.65 + rng() * 0.45,
        opts.synChance * 0.85
      );
    }

    const totalVerts = tmpX.length;
    const filCount = starts.length;
    const synCount = synIdx.length;

    // Seleciona filamentos mais longos para carregar faíscas / pulsos de energia
    const sparkCandidates = [];
    for (let i = 0; i < filCount; i++) {
      if (lens[i] >= 5) sparkCandidates.push(i);
    }
    const sparkCount = Math.min(opts.sparkCount, sparkCandidates.length);
    const sparkFilIdx = new Int32Array(sparkCount);
    const sparkSpeed = new Float32Array(sparkCount);
    const sparkOffset = new Float32Array(sparkCount);
    const sparkDir = new Int8Array(sparkCount);

    for (let i = 0; i < sparkCount; i++) {
      const pick = Math.floor((i * sparkCandidates.length) / sparkCount);
      sparkFilIdx[i] = sparkCandidates[pick];
      sparkSpeed[i] = 0.24 + rng() * 0.34;
      sparkOffset[i] = rng();
      sparkDir[i] = rng() < 0.5 ? 1 : -1;
    }

    return {
      totalVerts,
      filCount,
      synCount,
      sparkCount,
      baseX: new Float32Array(tmpX),
      baseY: new Float32Array(tmpY),
      baseZ: new Float32Array(tmpZ),
      filStart: new Int32Array(starts),
      filLen: new Uint16Array(lens),
      filShell: new Uint8Array(shells),
      filBright: new Float32Array(brights),
      filWidth: new Float32Array(widths),
      filPhase: new Float32Array(phases),
      synVertIdx: new Int32Array(synIdx),
      synRadius: new Float32Array(synRad),
      synPhase: new Float32Array(synPh),
      synShell: new Uint8Array(synSh),
      sparkFilIdx,
      sparkSpeed,
      sparkOffset,
      sparkDir,
      // Buffers de projeção pré-alocados (reutilizados todo frame — zero GC)
      projWX: new Float32Array(totalVerts),
      projWY: new Float32Array(totalVerts),
      projWZ: new Float32Array(totalVerts),
      projSX: new Float32Array(totalVerts),
      projSY: new Float32Array(totalVerts),
      projSC: new Float32Array(totalVerts),
    };
  }

  // Esfera 3D completa (desktop #jarvis-core): ~154 filamentos em 3 sub-cascas
  const SPHERE_3D = buildNeuralSphere({
    seed: 0x41544133,
    innerCount: 46,
    mainCount: 76,
    clusterCount: 16,
    outerCount: 32,
    sparkCount: 22,
    synChance: 0.42,
  });

  // Esfera 2D leve (mobile #jarvis-mobile): ~44 filamentos para máxima fluidez
  const SPHERE_MOBILE = buildNeuralSphere({
    seed: 0x4154414d,
    innerCount: 14,
    mainCount: 22,
    clusterCount: 7,
    outerCount: 8,
    sparkCount: 8,
    synChance: 0.34,
  });

  // Geometria circular pré-alocada para os 2 anéis orbitais 3D
  const RING_STEPS = 96;
  const RING_PTS = RING_STEPS + 1;
  const ringCos = new Float32Array(RING_PTS);
  const ringSin = new Float32Array(RING_PTS);
  for (let i = 0; i < RING_PTS; i++) {
    const a = (i * TAU) / RING_STEPS;
    ringCos[i] = Math.cos(a);
    ringSin[i] = Math.sin(a);
  }

  // Buffers reutilizáveis dos anéis orbitais (zero alocação em runtime)
  const ringWX = new Float32Array(RING_PTS);
  const ringWY = new Float32Array(RING_PTS);
  const ringWZ = new Float32Array(RING_PTS);
  const ringSX = new Float32Array(RING_PTS);
  const ringSY = new Float32Array(RING_PTS);
  const ringSC = new Float32Array(RING_PTS);

  // Matrizes 3x3 pré-alocadas para as 3 sub-cascas + 2 anéis + 3 sub-cascas mobile
  const shellMats = [new Float32Array(9), new Float32Array(9), new Float32Array(9)];
  const ringMats = [new Float32Array(9), new Float32Array(9)];
  const mobileMats = [new Float32Array(9), new Float32Array(9), new Float32Array(9)];
  const tmpPt = new Float32Array(3);

  // Estado animado contínuo
  let targetMode = 'idle';
  const cur = {
    speed: MODES.idle.speed,
    energy: MODES.idle.energy,
    glow: MODES.idle.glow,
    c1: new Float32Array(MODES.idle.c1),
    c2: new Float32Array(MODES.idle.c2),
    c3: new Float32Array(MODES.idle.c3),
    busyWeight: 0,
    recWeight: 0,
    speakWeight: 0,
  };

  // Prefixos RGB pré-montados uma única vez por frame
  let c1Rgb = 'rgba(246,248,255,';
  let c2Rgb = 'rgba(196,206,224,';
  let c3Rgb = 'rgba(112,124,148,';

  const mouse = {
    targetYaw: 0,
    targetPitch: 0,
    yaw: 0,
    pitch: 0,
    targetLookX: 0,
    targetLookY: 0,
    lookX: 0,
    lookY: 0,
    lastMoveTs: 0,
    centerX: 0,
    centerY: 0,
    hasCore: false,
  };

  const instances = [];
  const reducedMotionQuery = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  let reducedMotion = !!(reducedMotionQuery && reducedMotionQuery.matches);
  let phase = 0;
  let realTime = 0;
  let lastRenderTs = 0;
  let rafId = null;
  let resizeRafId = null;
  let stageResizeObserver = null;

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
  }

  function lerpRgb(out, target, t) {
    out[0] = lerp(out[0], target[0], t);
    out[1] = lerp(out[1], target[1], t);
    out[2] = lerp(out[2], target[2], t);
  }

  function refreshColorPrefixes() {
    c1Rgb = `rgba(${Math.round(cur.c1[0])},${Math.round(cur.c1[1])},${Math.round(cur.c1[2])},`;
    c2Rgb = `rgba(${Math.round(cur.c2[0])},${Math.round(cur.c2[1])},${Math.round(cur.c2[2])},`;
    c3Rgb = `rgba(${Math.round(cur.c3[0])},${Math.round(cur.c3[1])},${Math.round(cur.c3[2])},`;
  }

  function col(prefix, alpha) {
    const a = alpha <= 0 ? 0 : (alpha >= 1 ? 1 : alpha);
    return `${prefix}${a.toFixed(3)})`;
  }

  // Preenche matriz ortonormal 3x3: M = Rz(rz) * Ry(ry) * Rx(rx)
  function setRotMat3(out, rx, ry, rz) {
    const cx = Math.cos(rx);
    const sx = Math.sin(rx);
    const cy = Math.cos(ry);
    const sy = Math.sin(ry);
    const cz = Math.cos(rz);
    const sz = Math.sin(rz);

    out[0] = cz * cy;
    out[1] = cz * sy * sx - sz * cx;
    out[2] = cz * sy * cx + sz * sx;

    out[3] = sz * cy;
    out[4] = sz * sy * sx + cz * cx;
    out[5] = sz * sy * cx - cz * sx;

    out[6] = -sy;
    out[7] = cy * sx;
    out[8] = cy * cx;
  }

  // --- DIMENSIONAMENTO RESPONSIVO + IDEMPOTÊNCIA HiDPI (CA-10) ---

  function getBaseSize(canvas) {
    if (!canvas.dataset.jarvisBaseSize) {
      const initial = Number(canvas.getAttribute('width')) || canvas.clientWidth || 34;
      canvas.dataset.jarvisBaseSize = String(initial);
    }
    return Number(canvas.dataset.jarvisBaseSize) || 34;
  }

  function computeCore3DSize(canvas) {
    const baseSize = getBaseSize(canvas);
    if (window.innerWidth < 960) return baseSize;

    const stagePanel = canvas.closest('#stage-panel') || document.getElementById('stage-panel');
    if (!stagePanel || stagePanel.clientWidth <= 0 || stagePanel.clientHeight <= 0) {
      return baseSize;
    }

    const cs = window.getComputedStyle ? window.getComputedStyle(stagePanel) : null;
    const padX = cs ? (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) : 48;
    const padY = cs ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) : 76;
    const stageDefault = document.getElementById('stage-default');
    const brandEl = stageDefault ? stageDefault.querySelector('.stage-brand') : null;
    const brandReserve = brandEl && brandEl.offsetHeight > 0 ? (brandEl.offsetHeight + 16) : 32;
    const pillEl = document.getElementById('stage-pill');
    const pillReserve = pillEl && pillEl.offsetHeight > 0 ? (pillEl.offsetHeight + 18) : 46;

    const availW = Math.max(0, stagePanel.clientWidth - padX);
    const availH = Math.max(0, stagePanel.clientHeight - padY - brandReserve - pillReserve);
    const usefulMin = Math.min(availW, availH);
    if (usefulMin <= 0) return baseSize;

    // Ocupa ~72% (faixa 60–80%) do menor lado útil sem clipping nem overflow
    const target = Math.round(usefulMin * 0.72);
    const upperBound = Math.min(Math.floor(usefulMin * 0.8), 760);
    const lowerBound = Math.min(220, upperBound);
    return clamp(target, Math.max(140, lowerBound), Math.max(140, upperBound));
  }

  function applyCanvasSize(inst, cssSize) {
    const canvas = inst.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = Math.round(cssSize * dpr);

    if (inst.size !== cssSize || inst.dpr !== dpr || canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
      canvas.style.width = `${cssSize}px`;
      canvas.style.height = `${cssSize}px`;
      inst.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      inst.size = cssSize;
      inst.dpr = dpr;
      return true;
    }
    return false;
  }

  function setupCanvas(canvas) {
    const baseSize = getBaseSize(canvas);
    const modeAttr = canvas.dataset.jarvisMode;
    const renderer = modeAttr === '3d' ? '3d' : (baseSize < 90 ? 'mini' : '2d');
    const cssSize = renderer === '3d' ? computeCore3DSize(canvas) : baseSize;
    const ctx = canvas.getContext('2d');
    const inst = { canvas, ctx, size: 0, dpr: 0, renderer };
    applyCanvasSize(inst, cssSize);
    return inst;
  }

  function getCore3DInstance() {
    for (let i = 0; i < instances.length; i++) {
      if (instances[i].renderer === '3d') return instances[i];
    }
    return null;
  }

  function updateCoreCenter() {
    const core = getCore3DInstance();
    if (!core || window.innerWidth < 960) {
      mouse.hasCore = false;
      return;
    }
    const rect = core.canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      mouse.centerX = rect.left + rect.width * 0.5;
      mouse.centerY = rect.top + rect.height * 0.5;
      mouse.hasCore = true;
    } else {
      mouse.hasCore = false;
    }
  }

  function syncCore3DSize() {
    const core = getCore3DInstance();
    if (!core) return false;
    const nextSize = computeCore3DSize(core.canvas);
    const changed = applyCanvasSize(core, nextSize);
    updateCoreCenter();
    if (changed && reducedMotion) {
      renderStaticFrame();
    }
    return changed;
  }

  function scheduleResizeSync() {
    if (resizeRafId) return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = null;
      if (window.innerWidth < 960) {
        resetMouse();
        mouse.yaw = 0;
        mouse.pitch = 0;
        mouse.lookX = 0;
        mouse.lookY = 0;
      }
      // Garante HiDPI nítido também se janela trocar de monitor
      for (let i = 0; i < instances.length; i++) {
        const inst = instances[i];
        const targetSize = inst.renderer === '3d'
          ? computeCore3DSize(inst.canvas)
          : getBaseSize(inst.canvas);
        applyCanvasSize(inst, targetSize);
      }
      updateCoreCenter();
      if (reducedMotion) renderStaticFrame();
    });
  }

  function bindStageResizeObserver() {
    if (stageResizeObserver) {
      stageResizeObserver.disconnect();
      stageResizeObserver = null;
    }
    if (typeof ResizeObserver === 'undefined') return;
    const stagePanel = document.getElementById('stage-panel');
    if (!stagePanel) return;
    stageResizeObserver = new ResizeObserver(scheduleResizeSync);
    stageResizeObserver.observe(stagePanel);
  }

  function resetMouse() {
    mouse.targetYaw = 0;
    mouse.targetPitch = 0;
    mouse.targetLookX = 0;
    mouse.targetLookY = 0;
  }

  function onMouseMove(e) {
    if (reducedMotion || window.innerWidth < 960 || !mouse.hasCore) return;
    const halfW = Math.max(1, window.innerWidth * 0.5);
    const halfH = Math.max(1, window.innerHeight * 0.5);
    const nx = clamp((e.clientX - mouse.centerX) / halfW, -1, 1);
    const ny = clamp((e.clientY - mouse.centerY) / halfH, -1, 1);
    mouse.targetYaw = nx * 0.62;
    mouse.targetPitch = -ny * 0.48;
    mouse.targetLookX = nx;
    mouse.targetLookY = ny;
    mouse.lastMoveTs = performance.now();
  }

  // --- PROJEÇÃO 3D E RENDERIZAÇÃO DA ESFERA NEURAL (ZERO ALOCAÇÃO) ---

  function depthAlpha(wz, R, isBack) {
    const nz = clamp(wz / R, -1, 1);
    if (isBack) {
      return lerp(0.46, 0.16, Math.max(0, nz));
    }
    return lerp(0.76, 1.18, Math.max(0, -nz));
  }

  function projectSphere(geom, mats, cx, cy, R, F) {
    const bx = geom.baseX;
    const by = geom.baseY;
    const bz = geom.baseZ;
    const wxOut = geom.projWX;
    const wyOut = geom.projWY;
    const wzOut = geom.projWZ;
    const sxOut = geom.projSX;
    const syOut = geom.projSY;
    const scOut = geom.projSC;
    const filStart = geom.filStart;
    const filLen = geom.filLen;
    const filShell = geom.filShell;
    const filCount = geom.filCount;

    for (let f = 0; f < filCount; f++) {
      const m = mats[filShell[f]];
      const m0 = m[0]; const m1 = m[1]; const m2 = m[2];
      const m3 = m[3]; const m4 = m[4]; const m5 = m[5];
      const m6 = m[6]; const m7 = m[7]; const m8 = m[8];
      const start = filStart[f];
      const end = start + filLen[f];

      for (let i = start; i < end; i++) {
        const x = bx[i] * R;
        const y = by[i] * R;
        const z = bz[i] * R;
        const wx = m0 * x + m1 * y + m2 * z;
        const wy = m3 * x + m4 * y + m5 * z;
        const wz = m6 * x + m7 * y + m8 * z;
        const sc = F / (F + wz);
        wxOut[i] = wx;
        wyOut[i] = wy;
        wzOut[i] = wz;
        sxOut[i] = cx + wx * sc;
        syOut[i] = cy + wy * sc;
        scOut[i] = sc;
      }
    }
  }

  function drawSphereFilamentsPass(ctx, geom, isBack, cx, cy, R, F, s, rt, energyBoost) {
    const wx = geom.projWX;
    const wy = geom.projWY;
    const wz = geom.projWZ;
    const sx = geom.projSX;
    const sy = geom.projSY;
    const sc = geom.projSC;
    const filStart = geom.filStart;
    const filLen = geom.filLen;
    const filShell = geom.filShell;
    const filBright = geom.filBright;
    const filWidth = geom.filWidth;
    const filPhase = geom.filPhase;
    const filCount = geom.filCount;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const prevComp = ctx.globalCompositeOperation;
    if (!isBack) {
      ctx.globalCompositeOperation = 'lighter';
    }

    for (let f = 0; f < filCount; f++) {
      const start = filStart[f];
      const len = filLen[f];
      const end = start + len - 1;
      const shell = filShell[f];

      let zSum = 0;
      let zCnt = 0;
      let hasDraw = false;
      let penDown = false;

      ctx.beginPath();
      for (let i = start; i < end; i++) {
        const z0 = wz[i];
        const z1 = wz[i + 1];
        const in0 = isBack ? z0 > 0 : z0 <= 0;
        const in1 = isBack ? z1 > 0 : z1 <= 0;

        if (!in0 && !in1) {
          penDown = false;
          continue;
        }

        let xA = sx[i];
        let yA = sy[i];
        let zA = z0;
        let xB = sx[i + 1];
        let yB = sy[i + 1];
        let zB = z1;

        if (in0 !== in1) {
          const denom = z0 - z1;
          const u = denom !== 0 ? z0 / denom : 0.5;
          const mx = cx + wx[i] + (wx[i + 1] - wx[i]) * u;
          const my = cy + wy[i] + (wy[i + 1] - wy[i]) * u;
          if (in0) {
            xB = mx;
            yB = my;
            zB = 0;
          } else {
            xA = mx;
            yA = my;
            zA = 0;
            penDown = false;
          }
        }

        if (!penDown) {
          ctx.moveTo(xA, yA);
        }
        ctx.lineTo(xB, yB);
        penDown = in1;
        hasDraw = true;
        zSum += (zA + zB) * 0.5;
        zCnt++;
      }

      if (!hasDraw) continue;

      const avgZ = zSum / zCnt;
      const avgSc = F / (F + avgZ);
      const shimmer = 0.84 + 0.16 * Math.sin(rt * (1.8 + cur.energy * 3.4) + filPhase[f]);
      const shellAlpha = shell === 0 ? 0.66 : (shell === 1 ? 0.56 : 0.44);
      const alpha = clamp(
        shellAlpha * filBright[f] * shimmer * depthAlpha(avgZ, R, isBack) * (1 + energyBoost * 0.32),
        0.04,
        isBack ? 0.44 : 0.92
      );
      const lineW = Math.max(0.55, filWidth[f] * s * avgSc);

      // Brilho holográfico suave nos filamentos mais próximos da frente (traço aditivo leve)
      if (!isBack && avgZ < -R * 0.25 && filBright[f] > 0.72) {
        ctx.strokeStyle = col(c2Rgb, alpha * 0.22);
        ctx.lineWidth = lineW * 2.6;
        ctx.stroke();
      }

      const rgbPrefix = shell === 0
        ? (isBack ? c2Rgb : c1Rgb)
        : (shell === 1 ? (isBack ? c3Rgb : c2Rgb) : c3Rgb);
      ctx.strokeStyle = col(rgbPrefix, alpha);
      ctx.lineWidth = lineW;
      ctx.stroke();
    }

    // Pontos sinápticos sutis nos vértices-chave da passagem atual
    const synIdx = geom.synVertIdx;
    const synRad = geom.synRadius;
    const synPh = geom.synPhase;
    const synSh = geom.synShell;
    const synCount = geom.synCount;

    for (let i = 0; i < synCount; i++) {
      const vi = synIdx[i];
      const z = wz[vi];
      if (isBack !== (z > 0)) continue;

      const pulse = 0.55 + 0.45 * Math.sin(rt * (2.2 + cur.energy * 4.0) + synPh[i]);
      const dA = depthAlpha(z, R, isBack);
      const pr = Math.max(0.7, synRad[i] * s * sc[vi] * (0.85 + pulse * 0.3));
      const px = sx[vi];
      const py = sy[vi];

      if (!isBack && pulse > 0.65) {
        ctx.beginPath();
        ctx.arc(px, py, pr * 2.5, 0, TAU);
        ctx.fillStyle = col(c2Rgb, clamp(0.18 * pulse * dA, 0, 0.35));
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(px, py, pr, 0, TAU);
      ctx.fillStyle = col(synSh[i] === 0 ? c1Rgb : c2Rgb, clamp((0.36 + pulse * 0.48) * dA, 0, 0.94));
      ctx.fill();
    }

    // Faíscas / pulsos de energia viajando ao longo dos filamentos selecionados
    const spFil = geom.sparkFilIdx;
    const spSpd = geom.sparkSpeed;
    const spOff = geom.sparkOffset;
    const spDir = geom.sparkDir;
    const spCount = geom.sparkCount;
    const sparkSpeedScale = 0.65 + cur.energy * 1.45 + cur.busyWeight * 1.1;

    for (let i = 0; i < spCount; i++) {
      const f = spFil[i];
      const start = filStart[f];
      const len = filLen[f];
      if (len < 2) continue;

      let u = (rt * spSpd[i] * sparkSpeedScale + spOff[i]) % 1;
      if (spDir[i] < 0) u = 1 - u;

      const pos = u * (len - 1);
      const seg = Math.min(len - 2, Math.floor(pos));
      const frac = pos - seg;
      const i0 = start + seg;
      const i1 = i0 + 1;

      const z = wz[i0] + (wz[i1] - wz[i0]) * frac;
      if (isBack !== (z > 0)) continue;

      const px = sx[i0] + (sx[i1] - sx[i0]) * frac;
      const py = sy[i0] + (sy[i1] - sy[i0]) * frac;
      const scale = sc[i0] + (sc[i1] - sc[i0]) * frac;
      const dA = depthAlpha(z, R, isBack);

      // Cauda luminosa curta ao longo do segmento
      const tailFrac = clamp(frac - spDir[i] * 0.28, 0, 1);
      const tx = sx[i0] + (sx[i1] - sx[i0]) * tailFrac;
      const ty = sy[i0] + (sy[i1] - sy[i0]) * tailFrac;

      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(px, py);
      ctx.strokeStyle = col(c1Rgb, clamp((0.46 + cur.energy * 0.36) * dA, 0, 0.92));
      ctx.lineWidth = Math.max(1.0, (1.6 + cur.busyWeight * 0.7) * s * scale);
      ctx.stroke();

      const pr = Math.max(1.0, (1.55 + cur.energy * 0.65) * s * scale);
      ctx.beginPath();
      ctx.arc(px, py, pr * 2.8, 0, TAU);
      ctx.fillStyle = col(c1Rgb, clamp((0.2 + cur.energy * 0.16) * dA, 0, 0.44));
      ctx.fill();

      ctx.beginPath();
      ctx.arc(px, py, pr, 0, TAU);
      ctx.fillStyle = col(c1Rgb, clamp(0.95 * dA, 0, 1));
      ctx.fill();
    }

    ctx.globalCompositeOperation = prevComp;
  }

  // --- CAMADA 2: 2 ANÉIS ORBITAIS LUMINOSOS ATRAVESSANDO A ESFERA ---

  function projectRingToBuffer(radius, mat, cx, cy, F) {
    // Plano XZ rotacionado: U = col 0 (m0,m3,m6), W = col 2 (m2,m5,m8)
    const ux = mat[0] * radius;
    const uy = mat[3] * radius;
    const uz = mat[6] * radius;
    const wxB = mat[2] * radius;
    const wyB = mat[5] * radius;
    const wzB = mat[8] * radius;

    for (let i = 0; i < RING_PTS; i++) {
      const ca = ringCos[i];
      const sa = ringSin[i];
      const x = ca * ux + sa * wxB;
      const y = ca * uy + sa * wyB;
      const z = ca * uz + sa * wzB;
      const sc = F / (F + z);
      ringWX[i] = x;
      ringWY[i] = y;
      ringWZ[i] = z;
      ringSX[i] = cx + x * sc;
      ringSY[i] = cy + y * sc;
      ringSC[i] = sc;
    }
  }

  function strokeClippedRingBuffer(ctx, isBack, cx, cy, R, F, rgbPrefix, baseAlpha, baseWidth, glowWidth, glowAlpha, startIdx, endIdx) {
    let zSum = 0;
    let zCnt = 0;
    let hasDraw = false;
    let penDown = false;

    ctx.beginPath();
    for (let i = startIdx; i < endIdx; i++) {
      const i0 = i % RING_STEPS;
      const i1 = (i + 1) % RING_STEPS;
      const z0 = ringWZ[i0];
      const z1 = ringWZ[i1];
      const in0 = isBack ? z0 > 0 : z0 <= 0;
      const in1 = isBack ? z1 > 0 : z1 <= 0;

      if (!in0 && !in1) {
        penDown = false;
        continue;
      }

      let xA = ringSX[i0];
      let yA = ringSY[i0];
      let zA = z0;
      let xB = ringSX[i1];
      let yB = ringSY[i1];
      let zB = z1;

      if (in0 !== in1) {
        const denom = z0 - z1;
        const u = denom !== 0 ? z0 / denom : 0.5;
        const mx = cx + ringWX[i0] + (ringWX[i1] - ringWX[i0]) * u;
        const my = cy + ringWY[i0] + (ringWY[i1] - ringWY[i0]) * u;
        if (in0) {
          xB = mx;
          yB = my;
          zB = 0;
        } else {
          xA = mx;
          yA = my;
          zA = 0;
          penDown = false;
        }
      }

      if (!penDown) {
        ctx.moveTo(xA, yA);
      }
      ctx.lineTo(xB, yB);
      penDown = in1;
      hasDraw = true;
      zSum += (zA + zB) * 0.5;
      zCnt++;
    }

    if (!hasDraw) return;

    const avgZ = zSum / zCnt;
    const avgSc = F / (F + avgZ);
    const dA = depthAlpha(avgZ, R, isBack);
    const alpha = clamp(baseAlpha * dA, 0, 1);

    if (glowWidth > 0 && glowAlpha > 0) {
      ctx.strokeStyle = col(rgbPrefix, clamp(glowAlpha * dA, 0, 0.72));
      ctx.lineWidth = Math.max(1.0, glowWidth * avgSc);
      ctx.stroke();
    }

    ctx.strokeStyle = col(rgbPrefix, alpha);
    ctx.lineWidth = Math.max(0.55, baseWidth * avgSc);
    ctx.stroke();
  }

  function evalRingPoint(angle, radius, mat, out) {
    const ca = Math.cos(angle) * radius;
    const sa = Math.sin(angle) * radius;
    out[0] = ca * mat[0] + sa * mat[2];
    out[1] = ca * mat[3] + sa * mat[5];
    out[2] = ca * mat[6] + sa * mat[8];
  }

  function drawRingPulses(ctx, isBack, radius, mat, cx, cy, R, F, s, baseRot, count, tailLen, rgbPrefix, brightness) {
    for (let i = 0; i < count; i++) {
      const a = baseRot + (i * TAU) / count;
      evalRingPoint(a, radius, mat, tmpPt);
      const z = tmpPt[2];
      if (isBack !== (z > 0)) continue;

      const sc = F / (F + z);
      const px = cx + tmpPt[0] * sc;
      const py = cy + tmpPt[1] * sc;
      const dA = depthAlpha(z, R, isBack);

      // Cauda curva curta ao longo da órbita
      evalRingPoint(a - tailLen, radius, mat, tmpPt);
      const tz = tmpPt[2];
      const tsc = F / (F + tz);
      const tx = cx + tmpPt[0] * tsc;
      const ty = cy + tmpPt[1] * tsc;

      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(px, py);
      ctx.strokeStyle = col(rgbPrefix, clamp(0.62 * brightness * dA, 0, 0.96));
      ctx.lineWidth = Math.max(1.2, 2.2 * s * sc);
      ctx.stroke();

      const pr = Math.max(1.1, 2.0 * s * sc);
      ctx.beginPath();
      ctx.arc(px, py, pr * 3.1, 0, TAU);
      ctx.fillStyle = col(rgbPrefix, clamp(0.24 * brightness * dA, 0, 0.55));
      ctx.fill();

      ctx.beginPath();
      ctx.arc(px, py, pr, 0, TAU);
      ctx.fillStyle = col(c1Rgb, clamp(0.96 * brightness * dA, 0, 1));
      ctx.fill();
    }
  }

  function drawOrbitalRingsPass(ctx, isBack, cx, cy, R, F, s, t, rt) {
    const prevComp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    const stateBoost = 1 + cur.busyWeight * 0.34 + cur.speakWeight * 0.42 + cur.recWeight * 0.25;

    // ANEL 1 — Equatorial largo luminoso (~14° inclinação) + micro-trilhas de circuito
    const r1 = R * 0.985;
    projectRingToBuffer(r1, ringMats[0], cx, cy, F);
    // Faixa difusa larga + núcleo luminoso
    strokeClippedRingBuffer(
      ctx, isBack, cx, cy, R, F,
      c2Rgb, 0.14 * stateBoost, 7.2 * s, 0, 0, 0, RING_STEPS
    );
    strokeClippedRingBuffer(
      ctx, isBack, cx, cy, R, F,
      c1Rgb, 0.72 * stateBoost, 1.85 * s, 4.4 * s, 0.24 * stateBoost, 0, RING_STEPS
    );

    // Trilha paralela interna com micro-arcos de circuito em rotação
    projectRingToBuffer(r1 * 0.962, ringMats[0], cx, cy, F);
    const traceShift = Math.floor(((t * 0.16) % 1 + 1) % 1 * RING_STEPS);
    for (let i = 0; i < RING1_TRACE_STARTS.length; i++) {
      const idx0 = (traceShift + Math.floor((RING1_TRACE_STARTS[i] / TAU) * RING_STEPS)) % RING_STEPS;
      const span = Math.max(2, Math.floor((RING1_TRACE_SPANS[i] / TAU) * RING_STEPS));
      strokeClippedRingBuffer(
        ctx, isBack, cx, cy, R, F,
        c2Rgb, 0.46 * stateBoost, 1.05 * s, 0, 0, idx0, idx0 + span
      );
    }

    // Trilha externa sutil do equador
    projectRingToBuffer(r1 * 1.028, ringMats[0], cx, cy, F);
    strokeClippedRingBuffer(
      ctx, isBack, cx, cy, R, F,
      c3Rgb, 0.34 * stateBoost, 0.8 * s, 0, 0, 0, RING_STEPS
    );

    // 4 pulsos viajando pelo Anel Equatorial
    drawRingPulses(
      ctx, isBack, r1, ringMats[0], cx, cy, R, F, s,
      t * (0.72 + cur.busyWeight * 0.95) + 0.4,
      4, 0.16, c1Rgb, stateBoost
    );

    // ANEL 2 — Feixe orbital diagonal fino e incisivo (~68° inclinação)
    const r2 = R * 1.022;
    projectRingToBuffer(r2, ringMats[1], cx, cy, F);
    strokeClippedRingBuffer(
      ctx, isBack, cx, cy, R, F,
      c1Rgb, 0.84 * stateBoost, 1.45 * s, 5.2 * s, 0.28 * stateBoost, 0, RING_STEPS
    );

    // Trilha secundária quebrada acompanhando o feixe diagonal
    projectRingToBuffer(r2 * 1.032, ringMats[1], cx, cy, F);
    const traceShift2 = Math.floor((((-t * 0.22) % 1) + 1) % 1 * RING_STEPS);
    for (let i = 0; i < RING2_TRACE_STARTS.length; i++) {
      const idx0 = (traceShift2 + Math.floor((RING2_TRACE_STARTS[i] / TAU) * RING_STEPS)) % RING_STEPS;
      const span = Math.max(2, Math.floor((RING2_TRACE_SPANS[i] / TAU) * RING_STEPS));
      strokeClippedRingBuffer(
        ctx, isBack, cx, cy, R, F,
        c2Rgb, 0.38 * stateBoost, 0.85 * s, 0, 0, idx0, idx0 + span
      );
    }

    // 3 faíscas rápidas no feixe diagonal (tailLen negativo acompanha rotação anti-horária)
    drawRingPulses(
      ctx, isBack, r2, ringMats[1], cx, cy, R, F, s,
      -t * (0.98 + cur.busyWeight * 1.15) + rt * 0.12,
      3, -0.22, c1Rgb, stateBoost * 1.06
    );

    ctx.globalCompositeOperation = prevComp;
  }

  // --- NÚCLEO LUMINOSO VOLUMÉTRICO LIMPO COM FOCO DIRECIONAL (LOOK-AT) ---

  function drawNeuralCore(ctx, cx, cy, R, rt, useLookAt) {
    // Pulso orgânico de voz (speaking) + respiração suave (idle)
    const speakPulse = cur.speakWeight * (
      0.08 * Math.sin(rt * 7.4) +
      0.05 * Math.cos(rt * 11.8) +
      0.04 * Math.sin(rt * 4.3)
    );
    const breath = 1 + Math.sin(rt * 1.55) * 0.03 + speakPulse;

    const lookOffsetX = useLookAt ? mouse.lookX * R * 0.085 : 0;
    const lookOffsetY = useLookAt ? mouse.lookY * R * 0.085 : 0;
    const coreX = cx + lookOffsetX;
    const coreY = cy + lookOffsetY;

    // 1. Brilho volumétrico puro do coração da esfera
    const prevComp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    const coreGlowR = R * 0.52 * breath;
    const coreGlow = ctx.createRadialGradient(coreX, coreY, 0, cx, cy, coreGlowR);
    coreGlow.addColorStop(0, col(c1Rgb, 0.36 + cur.glow * 0.28 + cur.speakWeight * 0.18));
    coreGlow.addColorStop(0.36, col(c2Rgb, 0.18 + cur.glow * 0.16));
    coreGlow.addColorStop(0.72, col(c3Rgb, 0.06 + cur.glow * 0.06));
    coreGlow.addColorStop(1, col(c3Rgb, 0));
    ctx.fillStyle = coreGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, coreGlowR, 0, TAU);
    ctx.fill();

    // 2. Micro-brilho direcional interno acompanhando o cursor (zero clipping)
    const focusR = R * 0.2 * breath;
    const focusGlow = ctx.createRadialGradient(coreX, coreY, 0, coreX, coreY, focusR);
    focusGlow.addColorStop(0, col(c1Rgb, 0.42 + cur.glow * 0.22 + cur.speakWeight * 0.16));
    focusGlow.addColorStop(0.45, col(c2Rgb, 0.14 + cur.glow * 0.1));
    focusGlow.addColorStop(1, col(c2Rgb, 0));
    ctx.fillStyle = focusGlow;
    ctx.beginPath();
    ctx.arc(coreX, coreY, focusR, 0, TAU);
    ctx.fill();

    ctx.globalCompositeOperation = prevComp;
  }

  // --- ONDAS CONCÊNTRICAS DE GRAVAÇÃO (ESTADO recording) ---

  function drawRecordingWaves(ctx, cx, cy, R, s, rt) {
    if (cur.recWeight < 0.01) return;
    const prevComp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < 3; i++) {
      const prog = (rt * 0.72 + i / 3) % 1;
      const rad = lerp(R * 0.22, R * 1.12, prog);
      const fade = Math.sin(prog * Math.PI);
      const alpha = fade * (1 - prog * 0.55) * 0.44 * cur.recWeight;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, TAU);
      ctx.strokeStyle = col(c1Rgb, alpha);
      ctx.lineWidth = Math.max(0.8, (2.1 - prog * 1.1) * s);
      ctx.stroke();
    }

    ctx.globalCompositeOperation = prevComp;
  }

  // --- CAMADA 3: MOLDURA HUD PLANA MINIMALISTA (2D EXTERNA FIXA) ---

  function drawMinimalHudFrame2D(ctx, cx, cy, R, s, t, rt) {
    const rOuter = R * 1.072;
    const rInner = R * 1.012;
    const recPulse = cur.recWeight > 0.01 ? (0.08 + 0.08 * Math.sin(rt * 5.2)) * cur.recWeight : 0;

    // 1. Anel externo fino (rotação horária lenta)
    const rotOuter = t * 0.085;
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter, 0, TAU);
    ctx.strokeStyle = col(c2Rgb, 0.16 + recPulse);
    ctx.lineWidth = Math.max(0.65, 0.85 * s);
    ctx.stroke();

    // 3 segmentos mais espessos em baixa opacidade
    ctx.lineCap = 'butt';
    ctx.strokeStyle = col(c1Rgb, 0.34 + cur.energy * 0.08 + recPulse);
    ctx.lineWidth = Math.max(1.2, 2.0 * s);
    for (let i = 0; i < HUD_OUTER_STARTS.length; i++) {
      const a0 = rotOuter + HUD_OUTER_STARTS[i];
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, a0, a0 + HUD_OUTER_SPANS[i]);
      ctx.stroke();
    }

    // 4 marcadores sutis de mira / canto
    const markIn = rOuter - 2.6 * s;
    const markOut = rOuter + 4.2 * s;
    ctx.strokeStyle = col(c1Rgb, 0.32 + recPulse);
    ctx.lineWidth = Math.max(0.75, 1.0 * s);
    for (let i = 0; i < 4; i++) {
      const a = rotOuter * 0.5 + i * (Math.PI * 0.5) + Math.PI * 0.25;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(cx + ca * markIn, cy + sa * markIn);
      ctx.lineTo(cx + ca * markOut, cy + sa * markOut);
      ctx.stroke();
    }

    // 2. Trilha interna delicada com micro-ticks espaçados (contra-rotação lenta)
    const rotInner = -t * 0.068;
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, TAU);
    ctx.strokeStyle = col(c3Rgb, 0.18 + recPulse * 0.6);
    ctx.lineWidth = Math.max(0.55, 0.72 * s);
    ctx.stroke();

    const tickCount = 36;
    for (let i = 0; i < tickCount; i++) {
      const a = rotInner + (i * TAU) / tickCount;
      const isQuad = i % 9 === 0;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const r0 = rInner - (isQuad ? 3.4 : 1.8) * s;
      const r1 = rInner + (isQuad ? 1.8 : 0.8) * s;
      ctx.beginPath();
      ctx.moveTo(cx + ca * r0, cy + sa * r0);
      ctx.lineTo(cx + ca * r1, cy + sa * r1);
      ctx.strokeStyle = col(isQuad ? c1Rgb : c2Rgb, isQuad ? 0.34 : 0.16);
      ctx.lineWidth = Math.max(0.55, (isQuad ? 0.95 : 0.65) * s);
      ctx.stroke();
    }

    // 2 ponteiros triangulares sutis em contra-rotação lenta (opostos 180°)
    const triTip = rInner - 5.4 * s;
    const triBase = rInner - 1.2 * s;
    const triHalf = 2.6 * s;
    ctx.fillStyle = col(c1Rgb, 0.38 + recPulse);
    for (let i = 0; i < 2; i++) {
      const a = rotInner + i * Math.PI + 0.42;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const tx = -sa;
      const ty = ca;
      ctx.beginPath();
      ctx.moveTo(cx + ca * triTip, cy + sa * triTip);
      ctx.lineTo(cx + ca * triBase + tx * triHalf, cy + sa * triBase + ty * triHalf);
      ctx.lineTo(cx + ca * triBase - tx * triHalf, cy + sa * triBase - ty * triHalf);
      ctx.closePath();
      ctx.fill();
    }
  }

  // --- PIPELINE PRINCIPAL 3D (PALCO DESKTOP #jarvis-core) ---

  function renderHud3D(inst, t, rt) {
    const ctx = inst.ctx;
    const size = inst.size;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const R = size * 0.415;
    const F = size * 2.05;
    const s = size / 420;

    ctx.clearRect(0, 0, size, size);

    // 0. Atmosfera radial externa contida em size * 0.495 (zero clipping)
    const bgR = size * 0.495;
    const bgGlow = ctx.createRadialGradient(cx, cy, R * 0.16, cx, cy, bgR);
    bgGlow.addColorStop(0, col(c2Rgb, cur.glow * 0.22));
    bgGlow.addColorStop(0.56, col(c3Rgb, cur.glow * 0.11));
    bgGlow.addColorStop(1, col(c3Rgb, 0));
    ctx.fillStyle = bgGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, bgR, 0, TAU);
    ctx.fill();

    // Respiração suave da esfera + pulso sutil em speaking
    const breathe = 1 + Math.sin(rt * 1.45) * 0.015 + cur.speakWeight * Math.sin(rt * 7.0) * 0.014;
    const R_eff = R * breathe;

    // Atualiza matrizes das 3 sub-cascas volumétricas (face frontal z<0 vira em direção ao cursor)
    setRotMat3(
      shellMats[0],
      t * 0.14 + 0.22 - mouse.pitch * 0.85,
      t * 0.34 - mouse.yaw * 0.85,
      0.14 * Math.sin(rt * 0.26)
    );
    setRotMat3(
      shellMats[1],
      0.16 * Math.sin(rt * 0.24) + 0.14 - mouse.pitch * 1.05,
      t * 0.22 - mouse.yaw * 1.05,
      0.18
    );
    setRotMat3(
      shellMats[2],
      -0.12 * Math.cos(rt * 0.2) - 0.08 - mouse.pitch * 1.22,
      t * 0.15 - 0.35 - mouse.yaw * 1.22,
      -0.14
    );

    // Atualiza matrizes dos 2 anéis orbitais (Equatorial ~14° e Diagonal ~68°)
    const prec1 = Math.sin(rt * 0.32) * (2.4 * DEG);
    const prec2 = Math.cos(rt * 0.28 + 1.1) * (2.8 * DEG);
    setRotMat3(
      ringMats[0],
      14 * DEG + prec1 - mouse.pitch * 1.15,
      -mouse.yaw * 0.95,
      -7 * DEG + Math.sin(rt * 0.21) * (2.0 * DEG)
    );
    setRotMat3(
      ringMats[1],
      17 * DEG + prec2 - mouse.pitch * 1.2,
      14 * DEG - mouse.yaw * 1.18,
      -68 * DEG + Math.cos(rt * 0.19) * (2.4 * DEG)
    );

    // Projeta todos os vértices da esfera 1x por frame (zero alocação)
    projectSphere(SPHERE_3D, shellMats, cx, cy, R_eff, F);

    const energyBoost = cur.busyWeight * 0.8 + cur.speakWeight * 0.9 + cur.recWeight * 0.5;

    // 1ª Passagem — BACK (wz > 0): Anéis traseiros → Esfera traseira
    drawOrbitalRingsPass(ctx, true, cx, cy, R_eff, F, s, t, rt);
    drawSphereFilamentsPass(ctx, SPHERE_3D, true, cx, cy, R_eff, F, s, rt, energyBoost);

    // 2ª Passagem — Núcleo luminoso volumétrico limpo com foco direcional (wz = 0)
    drawNeuralCore(ctx, cx, cy, R_eff, rt, true);

    // 3ª Passagem — FRONT (wz <= 0): Esfera frontal brilhante → Anéis frontais cruzando a esfera
    drawSphereFilamentsPass(ctx, SPHERE_3D, false, cx, cy, R_eff, F, s, rt, energyBoost);
    drawOrbitalRingsPass(ctx, false, cx, cy, R_eff, F, s, t, rt);

    // 4ª Passagem — Ondas concêntricas em recording + Moldura HUD plana minimalista 2D
    drawRecordingWaves(ctx, cx, cy, R, s, rt);
    drawMinimalHudFrame2D(ctx, cx, cy, R, s, t, rt);
  }

  // --- RENDERIZADORES 2D LEVES (MOBILE #jarvis-mobile 180x180 E TOPBAR #status-orb 34x34) ---

  function drawMobileEllipticalRingPass(ctx, isBack, cx, cy, rx, ry, rotZ, s, rgbPrefix, alpha, lineWidth, glowW) {
    const startA = isBack ? Math.PI : 0;
    const endA = isBack ? TAU : Math.PI;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotZ);

    if (glowW > 0) {
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, startA, endA);
      ctx.strokeStyle = col(rgbPrefix, alpha * 0.3);
      ctx.lineWidth = glowW * s;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, startA, endA);
    ctx.strokeStyle = col(rgbPrefix, alpha);
    ctx.lineWidth = lineWidth * s;
    ctx.stroke();
    ctx.restore();
  }

  // Mobile (#jarvis-mobile, 180x180): Esfera Neural leve + 2 anéis orbitais + moldura HUD minimalista
  function renderFullHud2D(inst, t, rt) {
    const ctx = inst.ctx;
    const size = inst.size;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const R = size * 0.41;
    const F = size * 2.15;
    const s = size / 240;

    ctx.clearRect(0, 0, size, size);

    const bgR = size * 0.495;
    const bgGlow = ctx.createRadialGradient(cx, cy, R * 0.16, cx, cy, bgR);
    bgGlow.addColorStop(0, col(c2Rgb, cur.glow * 0.24));
    bgGlow.addColorStop(0.58, col(c3Rgb, cur.glow * 0.11));
    bgGlow.addColorStop(1, col(c3Rgb, 0));
    ctx.fillStyle = bgGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, bgR, 0, TAU);
    ctx.fill();

    // Rotação suave das sub-cascas leves (sem paralaxe de mouse no mobile)
    setRotMat3(mobileMats[0], 0.22, t * 0.34, 0.08);
    setRotMat3(mobileMats[1], 0.14, t * 0.22, 0.16);
    setRotMat3(mobileMats[2], -0.1, t * 0.15, -0.12);
    projectSphere(SPHERE_MOBILE, mobileMats, cx, cy, R, F);

    const energyBoost = cur.busyWeight * 0.7 + cur.speakWeight * 0.8 + cur.recWeight * 0.45;
    const ringBoost = 1 + cur.busyWeight * 0.3 + cur.speakWeight * 0.35;

    // BACK: 2 anéis elípticos traseiros + esfera traseira
    const prevComp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    drawMobileEllipticalRingPass(ctx, true, cx, cy, R * 0.98, R * 0.26, -7 * DEG, s, c1Rgb, 0.34 * ringBoost, 1.4, 3.4);
    drawMobileEllipticalRingPass(ctx, true, cx, cy, R * 1.02, R * 0.3, -68 * DEG, s, c1Rgb, 0.38 * ringBoost, 1.2, 3.6);
    ctx.globalCompositeOperation = prevComp;

    drawSphereFilamentsPass(ctx, SPHERE_MOBILE, true, cx, cy, R, F, s, rt, energyBoost);

    // CENTRO: Núcleo luminoso volumétrico limpo
    drawNeuralCore(ctx, cx, cy, R, rt, false);

    // FRONT: Esfera frontal + 2 anéis elípticos frontais
    drawSphereFilamentsPass(ctx, SPHERE_MOBILE, false, cx, cy, R, F, s, rt, energyBoost);

    ctx.globalCompositeOperation = 'lighter';
    drawMobileEllipticalRingPass(ctx, false, cx, cy, R * 0.98, R * 0.26, -7 * DEG, s, c1Rgb, 0.78 * ringBoost, 1.7, 4.2);
    drawMobileEllipticalRingPass(ctx, false, cx, cy, R * 1.02, R * 0.3, -68 * DEG, s, c1Rgb, 0.86 * ringBoost, 1.45, 4.6);
    ctx.globalCompositeOperation = prevComp;

    drawRecordingWaves(ctx, cx, cy, R, s, rt);
    drawMinimalHudFrame2D(ctx, cx, cy, R, s, t, rt);
  }

  // Topbar (#status-orb, 34x34): Mini Esfera Neural + 2 anéis orbitais cruzados + moldura minimalista
  function renderMiniHud(inst, t) {
    const ctx = inst.ctx;
    const size = inst.size;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const R = size * 0.43;

    ctx.clearRect(0, 0, size, size);

    // Halo central suave
    const halo = ctx.createRadialGradient(cx, cy, R * 0.08, cx, cy, size * 0.49);
    halo.addColorStop(0, col(c1Rgb, 0.45 + cur.glow * 0.35));
    halo.addColorStop(0.45, col(c2Rgb, cur.glow * 0.3));
    halo.addColorStop(1, col(c3Rgb, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.49, 0, TAU);
    ctx.fill();

    // Moldura HUD minimalista externa (1 anel fino + 3 segmentos)
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.98, 0, TAU);
    ctx.strokeStyle = col(c2Rgb, 0.24);
    ctx.lineWidth = 0.75;
    ctx.stroke();

    const outerRot = t * 0.35;
    ctx.strokeStyle = col(c1Rgb, 0.76);
    ctx.lineWidth = 1.3;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const a0 = outerRot + (i * TAU) / 3;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.98, a0, a0 + 0.68);
      ctx.stroke();
    }

    // 2 anéis orbitais elípticos cruzados (equatorial + diagonal)
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-8 * DEG + Math.sin(t * 0.5) * 0.14);
    ctx.beginPath();
    ctx.ellipse(0, 0, R * 0.78, R * 0.28, 0, 0, TAU);
    ctx.strokeStyle = col(c2Rgb, 0.74);
    ctx.lineWidth = 1.05;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-66 * DEG + Math.cos(t * 0.44) * 0.16);
    ctx.beginPath();
    ctx.ellipse(0, 0, R * 0.82, R * 0.26, 0, 0, TAU);
    ctx.strokeStyle = col(c1Rgb, 0.86);
    ctx.lineWidth = 1.0;
    ctx.stroke();
    ctx.restore();

    // Núcleo neural pulsante central
    const coreR = R * (0.24 + Math.sin(t * 2.4) * 0.035);
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, TAU);
    ctx.fillStyle = col(c1Rgb, 0.96);
    ctx.fill();
  }

  function renderInstance(inst, t, rt) {
    if (inst.renderer === '3d') {
      renderHud3D(inst, t, rt);
    } else if (inst.renderer === 'mini') {
      renderMiniHud(inst, t);
    } else {
      renderFullHud2D(inst, t, rt);
    }
  }

  function renderStaticFrame() {
    const cfg = MODES[targetMode] || MODES.idle;
    cur.speed = cfg.speed;
    cur.energy = cfg.energy;
    cur.glow = cfg.glow;
    cur.c1[0] = cfg.c1[0]; cur.c1[1] = cfg.c1[1]; cur.c1[2] = cfg.c1[2];
    cur.c2[0] = cfg.c2[0]; cur.c2[1] = cfg.c2[1]; cur.c2[2] = cfg.c2[2];
    cur.c3[0] = cfg.c3[0]; cur.c3[1] = cfg.c3[1]; cur.c3[2] = cfg.c3[2];
    cur.busyWeight = targetMode === 'busy' ? 1 : 0;
    cur.recWeight = targetMode === 'recording' ? 1 : 0;
    cur.speakWeight = targetMode === 'speaking' ? 1 : 0;
    refreshColorPrefixes();

    mouse.targetYaw = 0;
    mouse.targetPitch = 0;
    mouse.yaw = 0;
    mouse.pitch = 0;
    mouse.targetLookX = 0;
    mouse.targetLookY = 0;
    mouse.lookX = 0;
    mouse.lookY = 0;

    for (let i = 0; i < instances.length; i++) {
      renderInstance(instances[i], 0.85, 0.85);
    }
  }

  function tick(ts) {
    rafId = null;
    if (document.hidden || reducedMotion) return;

    const core = getCore3DInstance();
    const core3dVisible = !!(core && core.canvas.offsetWidth > 0 && core.canvas.offsetHeight > 0);
    if (core3dVisible && !mouse.hasCore && window.innerWidth >= 960) {
      syncCore3DSize();
    }

    // Throttle adaptativo de FPS (60 ativo/mouse, 30 idle na /home, 20 idle em outras abas, 0 oculto)
    let minFrameMs = 48;
    const recentMouse = core3dVisible && mouse.lastMoveTs > 0 && (ts - mouse.lastMoveTs) < 2500;
    if (targetMode !== 'idle' || recentMouse) {
      minFrameMs = 0;
    } else if (core3dVisible) {
      minFrameMs = 32;
    } else {
      for (let i = 0; i < instances.length; i++) {
        if (instances[i].renderer === '2d' && instances[i].canvas.offsetWidth > 0) {
          minFrameMs = 32;
          break;
        }
      }
    }

    if (lastRenderTs && minFrameMs > 0 && (ts - lastRenderTs) < minFrameMs) {
      rafId = requestAnimationFrame(tick);
      return;
    }

    const dt = lastRenderTs ? Math.min((ts - lastRenderTs) / 1000, 0.06) : 0.016;
    lastRenderTs = ts;

    const cfg = MODES[targetMode] || MODES.idle;
    const ease = Math.min(1, dt * 4.5);
    cur.speed = lerp(cur.speed, cfg.speed, ease);
    cur.energy = lerp(cur.energy, cfg.energy, ease);
    cur.glow = lerp(cur.glow, cfg.glow, ease);
    lerpRgb(cur.c1, cfg.c1, ease);
    lerpRgb(cur.c2, cfg.c2, ease);
    lerpRgb(cur.c3, cfg.c3, ease);
    cur.busyWeight = lerp(cur.busyWeight, targetMode === 'busy' ? 1 : 0, ease);
    cur.recWeight = lerp(cur.recWeight, targetMode === 'recording' ? 1 : 0, ease);
    cur.speakWeight = lerp(cur.speakWeight, targetMode === 'speaking' ? 1 : 0, ease);
    refreshColorPrefixes();

    const mouseEase = Math.min(1, dt * 7.5);
    mouse.yaw = lerp(mouse.yaw, mouse.targetYaw, mouseEase);
    mouse.pitch = lerp(mouse.pitch, mouse.targetPitch, mouseEase);
    mouse.lookX = lerp(mouse.lookX, mouse.targetLookX, mouseEase);
    mouse.lookY = lerp(mouse.lookY, mouse.targetLookY, mouseEase);

    phase += dt * cur.speed;
    realTime += dt;

    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i];
      if (inst.canvas.offsetWidth > 0 && inst.canvas.offsetHeight > 0) {
        renderInstance(inst, phase, realTime);
      }
    }

    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (rafId || !instances.length || reducedMotion || document.hidden) return;
    lastRenderTs = 0;
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function onReducedMotionChange(e) {
    reducedMotion = !!e.matches;
    if (reducedMotion) {
      stopLoop();
      renderStaticFrame();
    } else {
      syncCore3DSize();
      startLoop();
    }
  }

  function init() {
    instances.length = 0;
    document.querySelectorAll('canvas[data-jarvis-orb]').forEach((c) => {
      instances.push(setupCanvas(c));
    });
    bindStageResizeObserver();
    syncCore3DSize();
    if (!instances.length) return;
    if (reducedMotion) {
      stopLoop();
      renderStaticFrame();
    } else {
      startLoop();
    }
  }

  window.addEventListener('mousemove', onMouseMove, { passive: true });
  window.addEventListener('resize', scheduleResizeSync, { passive: true });
  window.addEventListener('blur', resetMouse);
  document.documentElement.addEventListener('mouseleave', resetMouse, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopLoop();
    } else if (!reducedMotion) {
      startLoop();
    }
  });

  if (reducedMotionQuery) {
    if (reducedMotionQuery.addEventListener) {
      reducedMotionQuery.addEventListener('change', onReducedMotionChange);
    } else if (reducedMotionQuery.addListener) {
      reducedMotionQuery.addListener(onReducedMotionChange);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.AtaJarvisOrb = {
    setMode(mode) {
      targetMode = MODES[mode] ? mode : 'idle';
      if (reducedMotion) {
        renderStaticFrame();
      } else {
        startLoop();
      }
    },
    refresh: init,
  };
})();
