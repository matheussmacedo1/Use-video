'use strict';

// ===== CONSTANTS =====
const POSITION_LABELS = ['GK', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MC', 'VOL', 'MEI', 'CA', 'PD'];
const PLAYER_RADIUS = 17;
const GK_COLOR   = '#c47b00';
const FIELD_COLOR = '#1352a0';

// Field canvas internal size
const FW = 400, FH = 600;
// Recording canvas size
const RW = 1280, RH = 720;

// Field inner drawing area (with padding for goals)
const FI = { x: 24, y: 24, w: FW - 48, h: FH - 48 };

// ===== DOM =====
const webcamVideo        = document.getElementById('webcam');
const fieldCanvas        = document.getElementById('fieldCanvas');
const recordCanvas       = document.getElementById('recordCanvas');
const benchDiv           = document.getElementById('benchPlayers');
const cameraPlaceholder  = document.getElementById('cameraPlaceholder');
const startCameraBtn     = document.getElementById('startCamera');
const recordBtn          = document.getElementById('recordBtn');
const stopBtn            = document.getElementById('stopBtn');
const recIndicator       = document.getElementById('recIndicator');
const recTimerSpan       = document.getElementById('recTimer');
const formationInput     = document.getElementById('formationName');
const resetBtn           = document.getElementById('resetBtn');

fieldCanvas.width  = FW;
fieldCanvas.height = FH;
recordCanvas.width  = RW;
recordCanvas.height = RH;

const fCtx = fieldCanvas.getContext('2d');
const rCtx = recordCanvas.getContext('2d');

// ===== STATE =====
const state = {
  players: Array.from({ length: 11 }, (_, i) => ({
    id: i + 1,
    number: i + 1,
    label: POSITION_LABELS[i],
    onField: false,
    x: 0,
    y: 0,
  })),
  drag: null,           // { source:'field', playerId, cx, cy }
  dragFromBench: null,  // player object being dragged from bench
  webcamStream: null,
  mediaRecorder: null,
  recording: false,
  chunks: [],
  recStartTime: 0,
  timerInterval: null,
};

// ===== FIELD DRAWING =====

function drawField() {
  const { x, y, w, h } = FI;
  const cx = x + w / 2;
  const cy = y + h / 2;

  // Background
  fCtx.fillStyle = '#1a6b3a';
  fCtx.fillRect(0, 0, FW, FH);

  // Alternating grass stripes
  const stripeCount = 10;
  const sh = h / stripeCount;
  for (let i = 0; i < stripeCount; i += 2) {
    fCtx.fillStyle = '#1e7a41';
    fCtx.fillRect(x, y + i * sh, w, sh);
  }

  fCtx.strokeStyle = 'rgba(255,255,255,0.88)';
  fCtx.lineWidth = 2;
  fCtx.lineJoin = 'round';

  // Touchline
  fCtx.strokeRect(x, y, w, h);

  // Halfway line
  fCtx.beginPath();
  fCtx.moveTo(x, cy);
  fCtx.lineTo(x + w, cy);
  fCtx.stroke();

  // Center circle
  const cr = (9.15 / 68) * w;
  fCtx.beginPath();
  fCtx.arc(cx, cy, cr, 0, Math.PI * 2);
  fCtx.stroke();

  // Center spot
  fCtx.beginPath();
  fCtx.arc(cx, cy, 3, 0, Math.PI * 2);
  fCtx.fillStyle = 'rgba(255,255,255,0.88)';
  fCtx.fill();

  // Penalty and goal areas (scaled from real dimensions)
  const paW = (40.32 / 68) * w;
  const paH = (16.5  / 105) * h;
  const gaW = (18.32 / 68) * w;
  const gaH = (5.5   / 105) * h;
  const penDist = (11 / 105) * h;

  // Top penalty area
  fCtx.strokeRect(cx - paW / 2, y, paW, paH);
  fCtx.strokeRect(cx - gaW / 2, y, gaW, gaH);
  // Bottom penalty area
  fCtx.strokeRect(cx - paW / 2, y + h - paH, paW, paH);
  fCtx.strokeRect(cx - gaW / 2, y + h - gaH, gaW, gaH);

  // Penalty spots
  fCtx.fillStyle = 'rgba(255,255,255,0.88)';
  [[cx, y + penDist], [cx, y + h - penDist]].forEach(([px, py]) => {
    fCtx.beginPath();
    fCtx.arc(px, py, 3, 0, Math.PI * 2);
    fCtx.fill();
  });

  // D arcs (clipped to show only the part outside the penalty area)
  // Top D
  fCtx.save();
  fCtx.beginPath();
  fCtx.rect(x - 2, y + paH, w + 4, h);
  fCtx.clip();
  fCtx.beginPath();
  fCtx.arc(cx, y + penDist, cr, 0, Math.PI * 2);
  fCtx.stroke();
  fCtx.restore();

  // Bottom D
  fCtx.save();
  fCtx.beginPath();
  fCtx.rect(x - 2, y, w + 4, h - paH);
  fCtx.clip();
  fCtx.beginPath();
  fCtx.arc(cx, y + h - penDist, cr, 0, Math.PI * 2);
  fCtx.stroke();
  fCtx.restore();

  // Corner arcs
  const cornerR = 9;
  [
    [x,     y,     0,           Math.PI / 2],
    [x + w, y,     Math.PI / 2, Math.PI],
    [x,     y + h, -Math.PI / 2, 0],
    [x + w, y + h, Math.PI,     3 * Math.PI / 2],
  ].forEach(([cx2, cy2, s, e]) => {
    fCtx.beginPath();
    fCtx.arc(cx2, cy2, cornerR, s, e);
    fCtx.stroke();
  });

  // Goals
  const gw = (7.32 / 68) * w;
  const gd = 10;
  fCtx.strokeRect(cx - gw / 2, y - gd, gw, gd);
  fCtx.strokeRect(cx - gw / 2, y + h, gw, gd);

  // Formation name label
  const name = formationInput.value.trim();
  if (name) {
    fCtx.fillStyle = 'rgba(255,255,255,0.55)';
    fCtx.font = 'bold 18px "Segoe UI", sans-serif';
    fCtx.textAlign = 'center';
    fCtx.textBaseline = 'middle';
    fCtx.fillText(name, cx, cy);
  }
}

function drawPlayers() {
  for (const p of state.players) {
    if (!p.onField) continue;
    // Skip currently-dragged player (draw it on top later)
    if (state.drag?.source === 'field' && state.drag.playerId === p.id) continue;
    renderToken(fCtx, p.x, p.y, p.number, p.label, 1);
  }

  // Dragging player rendered on top
  if (state.drag?.source === 'field') {
    const p = state.players.find(pl => pl.id === state.drag.playerId);
    if (p) renderToken(fCtx, state.drag.cx, state.drag.cy, p.number, p.label, 0.75);
  }
}

function renderToken(ctx, x, y, num, label, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;

  // Shadow
  ctx.beginPath();
  ctx.arc(x, y + 2, PLAYER_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.38)';
  ctx.fill();

  // Jersey circle
  ctx.beginPath();
  ctx.arc(x, y, PLAYER_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = num === 1 ? GK_COLOR : FIELD_COLOR;
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Number
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 13px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(num), x, y);

  // Position label below token
  ctx.font = '9px "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText(label, x, y + PLAYER_RADIUS + 9);

  ctx.restore();
}

// ===== BENCH =====

function rebuildBench() {
  benchDiv.innerHTML = '';
  state.players
    .filter(p => !p.onField)
    .forEach(p => {
      const div = document.createElement('div');
      div.className = 'bench-token' + (p.number === 1 ? ' gk' : '');
      div.draggable = true;
      div.dataset.id = p.id;
      div.innerHTML = `<div class="token-circle">${p.number}</div><span class="token-pos">${p.label}</span>`;

      div.addEventListener('dragstart', e => {
        state.dragFromBench = p;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(p.id));
      });

      benchDiv.appendChild(div);
    });
}

// ===== CANVAS COORDINATE HELPER =====

function canvasPos(e) {
  const r = fieldCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) * (FW / r.width),
    y: (e.clientY - r.top)  * (FH / r.height),
  };
}

function hitPlayer(x, y) {
  return state.players.find(p =>
    p.onField && Math.hypot(p.x - x, p.y - y) <= PLAYER_RADIUS + 5
  );
}

// ===== DRAG: bench → field =====

fieldCanvas.addEventListener('dragover', e => e.preventDefault());

fieldCanvas.addEventListener('drop', e => {
  e.preventDefault();
  if (!state.dragFromBench) return;
  const pos = canvasPos(e);
  const p = state.players.find(pl => pl.id === state.dragFromBench.id);
  if (p) {
    p.onField = true;
    p.x = pos.x;
    p.y = pos.y;
  }
  state.dragFromBench = null;
  rebuildBench();
});

// ===== DRAG: reposition on field =====

fieldCanvas.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  const pos = canvasPos(e);
  const p = hitPlayer(pos.x, pos.y);
  if (p) {
    state.drag = { source: 'field', playerId: p.id, cx: pos.x, cy: pos.y };
    fieldCanvas.style.cursor = 'grabbing';
  }
});

window.addEventListener('mousemove', e => {
  if (!state.drag) return;
  const pos = canvasPos(e);
  state.drag.cx = pos.x;
  state.drag.cy = pos.y;
});

window.addEventListener('mouseup', e => {
  if (!state.drag) return;
  const pos = canvasPos(e);
  const p = state.players.find(pl => pl.id === state.drag.playerId);
  if (p) {
    p.x = clamp(pos.x, FI.x + PLAYER_RADIUS, FI.x + FI.w - PLAYER_RADIUS);
    p.y = clamp(pos.y, FI.y + PLAYER_RADIUS, FI.y + FI.h - PLAYER_RADIUS);
  }
  state.drag = null;
  fieldCanvas.style.cursor = 'crosshair';
});

// Double-click removes player back to bench
fieldCanvas.addEventListener('dblclick', e => {
  const pos = canvasPos(e);
  const p = hitPlayer(pos.x, pos.y);
  if (p) {
    p.onField = false;
    rebuildBench();
  }
});

function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

// ===== CAMERA =====

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: true,
    });
    state.webcamStream = stream;
    webcamVideo.srcObject = stream;
    webcamVideo.style.display = 'block';
    cameraPlaceholder.style.display = 'none';
    startCameraBtn.disabled = true;
    startCameraBtn.textContent = 'Câmera Ativa ✓';
    recordBtn.disabled = false;
  } catch (err) {
    alert('Erro ao acessar câmera/microfone:\n' + err.message);
  }
}

// ===== COMPOSITE FRAME =====

function compositeFrame() {
  const half = RW / 2;

  rCtx.fillStyle = '#111';
  rCtx.fillRect(0, 0, RW, RH);

  // Left — webcam feed
  if (webcamVideo.readyState >= 2 && webcamVideo.videoWidth > 0) {
    const vw = webcamVideo.videoWidth;
    const vh = webcamVideo.videoHeight;
    const scale = Math.min(half / vw, RH / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const ox = (half - dw) / 2;
    const oy = (RH - dh) / 2;
    rCtx.drawImage(webcamVideo, ox, oy, dw, dh);
  } else {
    rCtx.fillStyle = '#1a1a1a';
    rCtx.fillRect(0, 0, half, RH);
    rCtx.fillStyle = '#444';
    rCtx.font = '18px sans-serif';
    rCtx.textAlign = 'center';
    rCtx.textBaseline = 'middle';
    rCtx.fillText('Câmera não disponível', half / 2, RH / 2);
  }

  // Vertical divider
  rCtx.strokeStyle = '#2a2a2a';
  rCtx.lineWidth = 2;
  rCtx.beginPath();
  rCtx.moveTo(half, 0);
  rCtx.lineTo(half, RH);
  rCtx.stroke();

  // Right — football field (letterboxed)
  const fieldAR = FW / FH;
  let dw, dh, ox, oy;
  if (half / RH > fieldAR) {
    dh = RH;
    dw = dh * fieldAR;
    ox = half + (half - dw) / 2;
    oy = 0;
  } else {
    dw = half;
    dh = dw / fieldAR;
    ox = half;
    oy = (RH - dh) / 2;
  }
  rCtx.drawImage(fieldCanvas, ox, oy, dw, dh);
}

// ===== RENDER LOOP =====

function startRenderLoop() {
  function loop() {
    fCtx.clearRect(0, 0, FW, FH);
    drawField();
    drawPlayers();
    compositeFrame();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

// ===== RECORDING =====

function startRecording() {
  if (!state.webcamStream) {
    alert('Inicie a câmera primeiro.');
    return;
  }

  const MIME_TYPES = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const mimeType = MIME_TYPES.find(m => MediaRecorder.isTypeSupported(m)) ?? '';

  const canvasStream = recordCanvas.captureStream(30);
  state.webcamStream.getAudioTracks().forEach(t => canvasStream.addTrack(t));

  state.mediaRecorder = new MediaRecorder(canvasStream, mimeType ? { mimeType } : {});
  state.chunks = [];
  state.mediaRecorder.ondataavailable = e => { if (e.data.size > 0) state.chunks.push(e.data); };
  state.mediaRecorder.onstop = saveVideo;
  state.mediaRecorder.start(100);

  state.recording = true;
  state.recStartTime = Date.now();

  recordBtn.disabled = true;
  stopBtn.disabled = false;
  recIndicator.classList.remove('hidden');

  state.timerInterval = setInterval(() => {
    const s = Math.floor((Date.now() - state.recStartTime) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    recTimerSpan.textContent = `${mm}:${ss}`;
  }, 1000);
}

function stopRecording() {
  if (state.mediaRecorder?.state !== 'inactive') {
    state.mediaRecorder.stop();
  }
  state.recording = false;
  clearInterval(state.timerInterval);
  recTimerSpan.textContent = '00:00';
  recordBtn.disabled = false;
  stopBtn.disabled = true;
  recIndicator.classList.add('hidden');
}

function saveVideo() {
  const blob = new Blob(state.chunks, { type: 'video/webm' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `formacao-${new Date().toISOString().slice(0, 19).replace(/[:.]/g, '-')}.webm`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ===== INIT =====

function init() {
  rebuildBench();
  startCameraBtn.addEventListener('click', startCamera);
  recordBtn.addEventListener('click', startRecording);
  stopBtn.addEventListener('click', stopRecording);
  resetBtn.addEventListener('click', () => {
    state.players.forEach(p => { p.onField = false; });
    rebuildBench();
  });
  startRenderLoop();
}

init();
