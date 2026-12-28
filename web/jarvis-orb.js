(() => {
  const TAU = Math.PI * 2;

  const MODES = {
    idle: {
      speed: 0.48,
      energy: 0.28,
      glow: 0.34,
      c1: [246, 248, 252], // Platina / branco frio
      c2: [194, 204, 220], // Titânio / prata metálico
      c3: [110, 122, 142], // Grafite azulado / aço
    },
    busy: {
      speed: 1.55,
      energy: 0.78,
      glow: 0.56,
      c1: [254, 243, 199],
      c2: [251, 191, 36],
      c3: [180, 102, 12],
    },
    recording: {
      speed: 1.25,
      energy: 0.92,
      glow: 0.58,
      c1: [254, 215, 215],
      c2: [248, 113, 113],
      c3: [185, 28, 28],
    },
    speaking: {
      speed: 1.15,
      energy: 0.88,
      glow: 0.54,
      c1: [255, 255, 255],
      c2: [222, 232, 248],
      c3: [142, 158, 186],
    },
  };

  let targetMode = 'idle';
  const cur = {
    speed: MODES.idle.speed,
    energy: MODES.idle.energy,
    glow: MODES.idle.glow,
    c1: [...MODES.idle.c1],
    c2: [...MODES.idle.c2],
    c3: [...MODES.idle.c3],
  };

  const instances = [];
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let phase = 0;
  let realTime = 0;
  let lastTs = 0;
  let rafId = null;

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerpRgb(out, target, t) {
    out[0] = lerp(out[0], target[0], t);
    out[1] = lerp(out[1], target[1], t);
    out[2] = lerp(out[2], target[2], t);
  }

  function rgba(rgb, alpha) {
    const a = Math.max(0, Math.min(1, alpha));
    return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${a.toFixed(3)})`;
  }

  function setupCanvas(canvas) {
    const cssSize = Number(canvas.getAttribute('width')) || canvas.clientWidth || 34;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = Math.round(cssSize * dpr);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    canvas.style.width = `${cssSize}px`;
    canvas.style.height = `${cssSize}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { canvas, ctx, size: cssSize };
  }

  // Coroa de engrenagem tecnológica (dentes trapezoidais precisos)
  function drawGearRing(ctx, cx, cy, rInner, rOuter, teeth, rot, strokeStyle, fillStyle, lineWidth) {
    const step = TAU / teeth;
    const valleyHalf = step * 0.24;
    const baseHalf = step * 0.22;
    const tipHalf = step * 0.14;

    ctx.beginPath();
    for (let i = 0; i < teeth; i++) {
      const centerA = rot + i * step;
      const a0 = centerA - baseHalf - valleyHalf;
      const a1 = centerA - baseHalf;
      const a2 = centerA - tipHalf;
      const a3 = centerA + tipHalf;
      const a4 = centerA + baseHalf;

      if (i === 0) {
        ctx.moveTo(cx + Math.cos(a0) * rInner, cy + Math.sin(a0) * rInner);
      }
      ctx.arc(cx, cy, rInner, a0, a1);
      ctx.lineTo(cx + Math.cos(a2) * rOuter, cy + Math.sin(a2) * rOuter);
      ctx.arc(cx, cy, rOuter, a2, a3);
      ctx.lineTo(cx + Math.cos(a4) * rInner, cy + Math.sin(a4) * rInner);
    }
    ctx.closePath();

    if (fillStyle) {
      ctx.fillStyle = fillStyle;
      ctx.fill();
    }
    if (strokeStyle && lineWidth > 0) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  // Trilhas de conexão estilo circuito entre faixas concêntricas com nós e pulsos de dados
  function drawCircuitConnections(ctx, cx, cy, R, s, t) {
    const count = 6;
    const rOuter = R * 0.818;
    const rMid = R * 0.778;
    const rInner = R * 0.738;
    const rot = t * 0.13;
    const bend = 0.3;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < count; i++) {
      const aStart = rot + (i * TAU) / count + (i % 2 === 0 ? 0.08 : -0.08);
      const dir = i % 2 === 0 ? 1 : -1;
      const aEnd = aStart + bend * dir;

      const x1 = cx + Math.cos(aStart) * rOuter;
      const y1 = cy + Math.sin(aStart) * rOuter;
      const x2 = cx + Math.cos(aStart) * rMid;
      const y2 = cy + Math.sin(aStart) * rMid;
      const x3 = cx + Math.cos(aEnd) * rMid;
      const y3 = cy + Math.sin(aEnd) * rMid;
      const x4 = cx + Math.cos(aEnd) * rInner;
      const y4 = cy + Math.sin(aEnd) * rInner;

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.arc(cx, cy, rMid, aStart, aEnd, dir < 0);
      ctx.lineTo(x4, y4);
      ctx.strokeStyle = rgba(cur.c2, 0.36);
      ctx.lineWidth = 1.05 * s;
      ctx.stroke();

      // Nós de conexão nas junções
      for (const [nx, ny] of [[x1, y1], [x4, y4]]) {
        ctx.beginPath();
        ctx.arc(nx, ny, 2.0 * s, 0, TAU);
        ctx.fillStyle = '#121214';
        ctx.fill();
        ctx.strokeStyle = rgba(cur.c1, 0.68);
        ctx.lineWidth = 0.95 * s;
        ctx.stroke();
      }

      // Pulso de energia percorrendo a conexão
      const prog = (t * (0.52 + cur.energy * 0.48) + i / count) % 1;
      let px;
      let py;
      if (prog < 0.28) {
        const u = prog / 0.28;
        px = lerp(x1, x2, u);
        py = lerp(y1, y2, u);
      } else if (prog < 0.72) {
        const u = (prog - 0.28) / 0.44;
        const ang = lerp(aStart, aEnd, u);
        px = cx + Math.cos(ang) * rMid;
        py = cy + Math.sin(ang) * rMid;
      } else {
        const u = (prog - 0.72) / 0.28;
        px = lerp(x3, x4, u);
        py = lerp(y3, y4, u);
      }

      ctx.beginPath();
      ctx.arc(px, py, 1.7 * s, 0, TAU);
      ctx.fillStyle = rgba(cur.c1, 0.94);
      ctx.shadowColor = rgba(cur.c1, 0.85);
      ctx.shadowBlur = 6 * s;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    ctx.restore();
  }

  // Sequência curva de cápsulas estilo HUD J.A.R.V.I.S. (0000000)
  function drawCapsuleArc(ctx, cx, cy, radius, startAngle, count, stepAngle, s, wavePhase) {
    const w = 3.0 * s;
    const h = 5.8 * s;
    const rx = w * 0.48;

    for (let i = 0; i < count; i++) {
      const a = startAngle + i * stepAngle;
      const highlight = 0.26 + 0.44 * (0.5 + 0.5 * Math.sin(wavePhase - i * 0.45));
      ctx.save();
      ctx.translate(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      ctx.rotate(a + Math.PI / 2);

      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(-w / 2, -h / 2, w, h, rx);
      } else {
        ctx.rect(-w / 2, -h / 2, w, h);
      }
      ctx.strokeStyle = rgba(cur.c1, highlight);
      ctx.lineWidth = 0.95 * s;
      ctx.stroke();
      ctx.restore();
    }
  }

  // Texto central "ATA" com espaçamento tecnológico uniforme
  function drawCenteredTrackedText(ctx, text, cx, cy, fontSize, tracking) {
    ctx.font = `600 ${fontSize.toFixed(1)}px "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    const chars = Array.from(text);
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    const totalW = widths.reduce((acc, w) => acc + w, 0) + tracking * (chars.length - 1);

    let x = cx - totalW / 2;
    for (let i = 0; i < chars.length; i++) {
      ctx.fillText(chars[i], x, cy);
      x += widths[i] + tracking;
    }
  }

  // Mini-HUD nítido para o ícone 34x34 da topbar
  function renderMiniHud(inst, t) {
    const { ctx, size } = inst;
    const cx = size / 2;
    const cy = size / 2;
    const R = size * 0.44;

    ctx.clearRect(0, 0, size, size);

    const halo = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, size * 0.5);
    halo.addColorStop(0, rgba(cur.c2, cur.glow * 0.45));
    halo.addColorStop(1, rgba(cur.c3, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.5, 0, TAU);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.96, 0, TAU);
    ctx.strokeStyle = rgba(cur.c2, 0.25);
    ctx.lineWidth = 0.9;
    ctx.stroke();

    const outerRot = t * 0.55;
    ctx.strokeStyle = rgba(cur.c1, 0.9);
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const a0 = outerRot + (i * TAU) / 3;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.96, a0, a0 + 0.85);
      ctx.stroke();
    }

    drawGearRing(
      ctx,
      cx,
      cy,
      R * 0.62,
      R * 0.74,
      14,
      -t * 0.42,
      rgba(cur.c2, 0.65),
      null,
      0.9
    );

    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.42, 0, TAU);
    ctx.strokeStyle = rgba(cur.c1, 0.88);
    ctx.lineWidth = 1.3;
    ctx.stroke();

    const coreR = R * (0.17 + Math.sin(t * 2.4) * 0.025);
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, TAU);
    ctx.fillStyle = rgba(cur.c1, 0.95);
    ctx.fill();
  }

  // Renderizador completo do Núcleo HUD Tecnológico J.A.R.V.I.S. / ATA (faixas radiais sem colisão)
  function renderFullHud(inst, t, rt) {
    const { ctx, size } = inst;
    const cx = size / 2;
    const cy = size / 2;
    const R = size * 0.452;
    const s = size / 320;

    ctx.clearRect(0, 0, size, size);

    // 0. Atmosfera radial externa
    const bgGlow = ctx.createRadialGradient(cx, cy, R * 0.18, cx, cy, R * 1.08);
    bgGlow.addColorStop(0, rgba(cur.c2, cur.glow * 0.25));
    bgGlow.addColorStop(0.55, rgba(cur.c3, cur.glow * 0.13));
    bgGlow.addColorStop(1, rgba(cur.c3, 0));
    ctx.fillStyle = bgGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.08, 0, TAU);
    ctx.fill();

    // 1. ANEL EXTERNO DE PRECISÃO (r = 0.948..0.975, horário)
    const rotOuter = t * 0.24;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.972, 0, TAU);
    ctx.strokeStyle = rgba(cur.c2, 0.24);
    ctx.lineWidth = 1 * s;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.942, 0, TAU);
    ctx.strokeStyle = rgba(cur.c3, 0.18);
    ctx.lineWidth = 0.85 * s;
    ctx.stroke();

    ctx.save();
    ctx.shadowColor = rgba(cur.c1, 0.75);
    ctx.shadowBlur = 10 * s;
    ctx.strokeStyle = rgba(cur.c1, 0.92);
    ctx.lineWidth = 3.1 * s;
    ctx.lineCap = 'butt';
    for (const [a0, a1] of [[0.05, 1.12], [2.18, 2.76], [3.65, 4.92]]) {
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.972, rotOuter + a0, rotOuter + a1);
      ctx.stroke();
    }
    ctx.restore();

    // Blocos quadrados de telemetria e micro pontos (r = 0.914)
    const sqCount = 10;
    const sqBaseA = -rotOuter * 0.55 + 0.32;
    for (let i = 0; i < sqCount; i++) {
      const a = sqBaseA + i * 0.086;
      const alpha = 0.15 + (i / sqCount) * 0.65;
      const bx = cx + Math.cos(a) * (R * 0.914);
      const by = cy + Math.sin(a) * (R * 0.914);
      const bSize = 3.1 * s;
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(a);
      ctx.fillStyle = rgba(cur.c1, alpha);
      ctx.fillRect(-bSize / 2, -bSize / 2, bSize, bSize);
      ctx.restore();
    }

    for (let i = 0; i < 14; i++) {
      const a = -rotOuter * 0.55 + Math.PI + 0.25 + i * 0.068;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * (R * 0.914), cy + Math.sin(a) * (R * 0.914), 1.05 * s, 0, TAU);
      ctx.fillStyle = rgba(cur.c2, 0.48);
      ctx.fill();
    }

    // 2. COROA DE ENGRENAGEM EXTERNA (r = 0.842..0.884, anti-horário)
    drawGearRing(
      ctx,
      cx,
      cy,
      R * 0.842,
      R * 0.884,
      48,
      -t * 0.19,
      rgba(cur.c2, 0.46),
      rgba(cur.c2, 0.045),
      1.0 * s
    );

    // 3. CONEXÕES DE CIRCUITO COM PULSOS DE DADOS (r = 0.738..0.818)
    drawCircuitConnections(ctx, cx, cy, R, s, t);

    // 4. QUADRO HUD ESTABILIZADO (r = 0.654..0.714): Equalizador à esquerda + Colchete à direita
    const gimbal = Math.sin(rt * 0.6) * 0.06;

    // 4a. Colchete HUD superior-direito com pontos de telemetria
    const bracketCenter = -Math.PI / 3 + gimbal;
    const bSpan = 0.76;
    ctx.save();
    ctx.strokeStyle = rgba(cur.c1, 0.62);
    ctx.lineWidth = 1.2 * s;
    ctx.beginPath();
    const bA0 = bracketCenter - bSpan;
    const bA1 = bracketCenter + bSpan;
    ctx.moveTo(cx + Math.cos(bA0 - 0.07) * (R * 0.668), cy + Math.sin(bA0 - 0.07) * (R * 0.668));
    ctx.lineTo(cx + Math.cos(bA0) * (R * 0.708), cy + Math.sin(bA0) * (R * 0.708));
    ctx.arc(cx, cy, R * 0.708, bA0, bA1);
    ctx.lineTo(cx + Math.cos(bA1 + 0.07) * (R * 0.668), cy + Math.sin(bA1 + 0.07) * (R * 0.668));
    ctx.stroke();

    for (let i = -7; i <= 7; i++) {
      const da = bracketCenter + i * 0.084;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(da) * (R * 0.68), cy + Math.sin(da) * (R * 0.68), 1.15 * s, 0, TAU);
      ctx.fillStyle = rgba(cur.c1, 0.55);
      ctx.fill();
    }
    ctx.restore();

    // 4b. Equalizador curvo segmentado à esquerda (15 barras reativas)
    const eqCount = 15;
    const eqStart = Math.PI - 0.58 + gimbal;
    const eqStep = 1.16 / eqCount;
    const eqGap = 0.022;
    const eqR = R * 0.675;

    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.712, eqStart - 0.04, eqStart + eqCount * eqStep + 0.02);
    ctx.strokeStyle = rgba(cur.c2, 0.42);
    ctx.lineWidth = 1.0 * s;
    ctx.stroke();

    ctx.save();
    ctx.lineWidth = 6.4 * s;
    ctx.lineCap = 'butt';
    for (let i = 0; i < eqCount; i++) {
      const a0 = eqStart + i * eqStep;
      const a1 = a0 + eqStep - eqGap;
      const wave =
        0.5 +
        0.32 * Math.sin(rt * (2.4 + cur.energy * 4.5) - i * 0.48) +
        0.18 * Math.cos(rt * (3.7 + cur.energy * 5.2) + i * 0.75);
      const alpha = 0.22 + Math.max(0, Math.min(1, wave)) * (0.45 + cur.energy * 0.38);
      ctx.beginPath();
      ctx.arc(cx, cy, eqR, a0, a1);
      ctx.strokeStyle = rgba(cur.c1, alpha);
      if (alpha > 0.62) {
        ctx.shadowColor = rgba(cur.c1, 0.7);
        ctx.shadowBlur = 7 * s;
      } else {
        ctx.shadowBlur = 0;
      }
      ctx.stroke();
    }
    ctx.restore();

    // 5. TRILHA DE CÁPSULAS OVAIS 0000000 (r = 0.605, horário)
    const capRot = t * 0.16;
    drawCapsuleArc(ctx, cx, cy, R * 0.605, capRot - 1.18, 15, 0.108, s, rt * 2.8);
    drawCapsuleArc(ctx, cx, cy, R * 0.605, capRot + 1.82, 12, 0.108, s, rt * 2.8 + 2.0);

    // 6. RÉGUA DE CALIBRAÇÃO DE 72 TICKS (r = 0.520..0.558, anti-horário)
    const tickRot = -t * 0.26;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.52, 0, TAU);
    ctx.strokeStyle = rgba(cur.c2, 0.36);
    ctx.lineWidth = 0.95 * s;
    ctx.stroke();

    for (let i = 0; i < 72; i++) {
      const a = tickRot + (i * TAU) / 72;
      const isMajor = i % 6 === 0;
      const r0 = R * 0.52;
      const r1 = R * (isMajor ? 0.558 : 0.54);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = rgba(isMajor ? cur.c1 : cur.c2, isMajor ? 0.72 : 0.38);
      ctx.lineWidth = (isMajor ? 1.2 : 0.8) * s;
      ctx.stroke();
    }

    // 7. ENGRENAGEM INTERNA SINCRONIZADA (r = 0.455..0.486, horário)
    drawGearRing(
      ctx,
      cx,
      cy,
      R * 0.455,
      R * 0.486,
      32,
      t * 0.32,
      rgba(cur.c2, 0.52),
      rgba(cur.c2, 0.04),
      0.95 * s
    );

    // 8. NÚCLEO CENTRAL LUMINOSO + EMBLEMA "ATA" (r <= 0.418)
    const coreDisc = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.398);
    coreDisc.addColorStop(0, 'rgba(18, 18, 22, 0.95)');
    coreDisc.addColorStop(0.76, 'rgba(18, 18, 22, 0.88)');
    coreDisc.addColorStop(1, rgba(cur.c2, 0.14));
    ctx.fillStyle = coreDisc;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.398, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.shadowColor = rgba(cur.c1, 0.85);
    ctx.shadowBlur = 12 * s;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.398, 0, TAU);
    ctx.strokeStyle = rgba(cur.c1, 0.92);
    ctx.lineWidth = 2.1 * s;
    ctx.stroke();

    const coreRot = -t * 0.42;
    ctx.lineWidth = 3.6 * s;
    for (let i = 0; i < 3; i++) {
      const ca = coreRot + (i * TAU) / 3;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.416, ca, ca + 0.78);
      ctx.strokeStyle = rgba(cur.c1, 0.96);
      ctx.stroke();
    }
    ctx.restore();

    // Anel fino interno com 4 miras cardeais
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.352, 0, TAU);
    ctx.strokeStyle = rgba(cur.c2, 0.3);
    ctx.lineWidth = 0.85 * s;
    ctx.stroke();

    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (R * 0.328), cy + Math.sin(a) * (R * 0.328));
      ctx.lineTo(cx + Math.cos(a) * (R * 0.352), cy + Math.sin(a) * (R * 0.352));
      ctx.strokeStyle = rgba(cur.c1, 0.55);
      ctx.lineWidth = 1.1 * s;
      ctx.stroke();
    }

    // Texto central "ATA" fixo e nítido
    ctx.save();
    const fontSize = Math.max(13, R * 0.195);
    const tracking = fontSize * 0.24;

    const lineHalfW = R * 0.165;
    const lineOffsetY = fontSize * 0.74;
    ctx.strokeStyle = rgba(cur.c2, 0.28);
    ctx.lineWidth = 0.85 * s;
    for (const dirY of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx - lineHalfW, cy + dirY * lineOffsetY);
      ctx.lineTo(cx + lineHalfW, cy + dirY * lineOffsetY);
      ctx.stroke();
    }

    ctx.fillStyle = rgba(cur.c1, 0.98);
    ctx.shadowColor = rgba(cur.c1, 0.75);
    ctx.shadowBlur = 9 * s;
    drawCenteredTrackedText(ctx, 'ATA', cx, cy + 0.5 * s, fontSize, tracking);
    ctx.restore();
  }

  function renderInstance(inst, t, rt) {
    if (inst.size < 90) {
      renderMiniHud(inst, t);
    } else {
      renderFullHud(inst, t, rt);
    }
  }

  function tick(ts) {
    rafId = null;
    if (document.hidden) return;

    const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 0.016;
    lastTs = ts;

    const cfg = MODES[targetMode] || MODES.idle;
    const ease = Math.min(1, dt * 4.5);
    cur.speed = lerp(cur.speed, cfg.speed, ease);
    cur.energy = lerp(cur.energy, cfg.energy, ease);
    cur.glow = lerp(cur.glow, cfg.glow, ease);
    lerpRgb(cur.c1, cfg.c1, ease);
    lerpRgb(cur.c2, cfg.c2, ease);
    lerpRgb(cur.c3, cfg.c3, ease);

    phase += dt * cur.speed;
    realTime += dt;

    for (const inst of instances) {
      if (inst.canvas.offsetWidth > 0 && inst.canvas.offsetHeight > 0) {
        renderInstance(inst, phase, realTime);
      }
    }

    if (!reducedMotion) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function startLoop() {
    if (rafId || !instances.length) return;
    lastTs = 0;
    rafId = requestAnimationFrame(tick);
  }

  function init() {
    instances.length = 0;
    document.querySelectorAll('canvas[data-jarvis-orb]').forEach((c) => {
      instances.push(setupCanvas(c));
    });
    if (!instances.length) return;
    if (reducedMotion) {
      for (const inst of instances) renderInstance(inst, 0.6, 0.6);
    } else {
      startLoop();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !reducedMotion) startLoop();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.AtaJarvisOrb = {
    setMode(mode) {
      targetMode = MODES[mode] ? mode : 'idle';
      if (reducedMotion) {
        const cfg = MODES[targetMode];
        cur.speed = cfg.speed;
        cur.energy = cfg.energy;
        cur.glow = cfg.glow;
        cur.c1 = [...cfg.c1];
        cur.c2 = [...cfg.c2];
        cur.c3 = [...cfg.c3];
        for (const inst of instances) renderInstance(inst, 0.6, 0.6);
      } else {
        startLoop();
      }
    },
    refresh: init,
  };
})();
