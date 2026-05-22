'use strict';

// ===== CONSTANTS =====
const RW = 1280, RH = 720;
const IMAGE_TIMEOUT_MS = 30_000;

const CONDITION_MAP = {
  'fascite plantar':              { ptTerm: 'Fascite_plantar',                enTerm: 'Plantar_fasciitis' },
  'tendinite patelar':            { ptTerm: 'Tendinite_patelar',              enTerm: 'Patellar_tendinitis' },
  'epicondilite lateral':         { ptTerm: 'Epicondilite_lateral',           enTerm: 'Tennis_elbow' },
  'cotovelo de tenista':          { ptTerm: 'Epicondilite_lateral',           enTerm: 'Tennis_elbow' },
  'epicondilite medial':          { ptTerm: 'Epicondilite_medial',            enTerm: 'Golfer%27s_elbow' },
  'cotovelo de golfista':         { ptTerm: 'Epicondilite_medial',            enTerm: 'Golfer%27s_elbow' },
  'manguito rotador':             { ptTerm: 'Manguito_rotador',               enTerm: 'Rotator_cuff' },
  'tendinite do ombro':           { ptTerm: 'Manguito_rotador',               enTerm: 'Rotator_cuff' },
  'calcificacao no ombro':        { ptTerm: 'Tendinite_calcificante',         enTerm: 'Calcific_tendinitis' },
  'calcificacao ombro':           { ptTerm: 'Tendinite_calcificante',         enTerm: 'Calcific_tendinitis' },
  'tendinite de aquiles':         { ptTerm: 'Tendinite_de_Aquiles',           enTerm: 'Achilles_tendinitis' },
  'sindrome da banda iliotibial': { ptTerm: 'Síndrome_da_banda_iliotibial',   enTerm: 'Iliotibial_band_syndrome' },
};

// ===== DOM =====
const webcamVideo       = document.getElementById('webcam');
const recordCanvas      = document.getElementById('recordCanvas');
const cameraPlaceholder = document.getElementById('cameraPlaceholder');
const startCameraBtn    = document.getElementById('startCamera');
const recordBtn         = document.getElementById('recordBtn');
const stopBtn           = document.getElementById('stopBtn');
const recIndicator      = document.getElementById('recIndicator');
const recTimerSpan      = document.getElementById('recTimer');
const imageLabelEl      = document.getElementById('imageLabel');
const speechStatusEl    = document.getElementById('speechStatus');
const imagePlaceholder  = document.getElementById('imagePlaceholder');

recordCanvas.width  = RW;
recordCanvas.height = RH;

const rCtx = recordCanvas.getContext('2d');

// ===== STATE =====
const state = {
  webcamStream: null,
  mediaRecorder: null,
  recording: false,
  chunks: [],
  recStartTime: 0,
  timerInterval: null,
  currentImage: null,
  currentImageLabel: '',
  imageFadeTimeout: null,
  speechActive: false,
  fetchInFlight: false,
};

// ===== SPEECH RECOGNITION =====

function initSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setSpeechStatus('Reconhecimento de voz indisponível — use Chrome', 'error');
    return;
  }

  const recognition = new SR();
  recognition.lang = 'pt-BR';
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onresult = handleSpeechResult;

  recognition.onerror = e => {
    if (e.error === 'not-allowed') {
      setSpeechStatus('Microfone bloqueado — permita acesso', 'error');
      state.speechActive = false;
      return;
    }
    if (['network', 'aborted', 'no-speech'].includes(e.error)) {
      setTimeout(() => { if (state.speechActive) recognition.start(); }, 500);
    }
  };

  recognition.onend = () => {
    if (state.speechActive) setTimeout(() => recognition.start(), 200);
  };

  state.speechActive = true;
  recognition.start();
  setSpeechStatus('Ouvindo...', 'active');
}

function handleSpeechResult(event) {
  let transcript = '';
  for (let i = event.resultIndex; i < event.results.length; i++) {
    transcript += event.results[i][0].transcript;
  }

  const normalized = transcript
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s]/g, '');

  for (const [keyword, terms] of Object.entries(CONDITION_MAP)) {
    const normalizedKey = keyword
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '');
    if (normalized.includes(normalizedKey)) {
      fetchAndDisplayImage(terms, keyword);
      return;
    }
  }
}

// ===== IMAGE FETCH =====

async function fetchAndDisplayImage(terms, label) {
  if (state.fetchInFlight) return;
  state.fetchInFlight = true;

  try {
    let imageUrl = await fetchWikipediaImage('pt', terms.ptTerm);
    if (!imageUrl) {
      imageUrl = await fetchWikipediaImage('en', terms.enTerm);
    }
    if (imageUrl) {
      loadOverlayImage(imageUrl, label);
    } else {
      setImageLabel(label + ' (sem imagem)');
    }
  } catch (err) {
    console.warn('Wikipedia fetch failed:', err);
  } finally {
    state.fetchInFlight = false;
  }
}

async function fetchWikipediaImage(lang, term) {
  try {
    const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(term)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data?.thumbnail?.source ?? null;
  } catch {
    return null;
  }
}

function loadOverlayImage(src, label) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    state.currentImage = img;
    setImageLabel(label);
    resetImageTimeout();
    imagePlaceholder.style.display = 'none';
  };
  img.onerror = () => {
    console.warn('Image load failed:', src);
  };
  img.src = src;
}

function resetImageTimeout() {
  clearTimeout(state.imageFadeTimeout);
  state.imageFadeTimeout = setTimeout(() => {
    state.currentImage = null;
    state.currentImageLabel = '';
    imageLabelEl.textContent = '';
    imagePlaceholder.style.display = '';
  }, IMAGE_TIMEOUT_MS);
}

function setImageLabel(text) {
  state.currentImageLabel = text;
  imageLabelEl.textContent = text;
}

function setSpeechStatus(text, type) {
  speechStatusEl.textContent = text;
  speechStatusEl.className = 'speech-status' + (type ? ' ' + type : '');
}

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
    initSpeech();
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

  // Right — medical image or placeholder
  rCtx.fillStyle = '#0d1117';
  rCtx.fillRect(half, 0, half, RH);

  if (state.currentImage) {
    const iw = state.currentImage.naturalWidth;
    const ih = state.currentImage.naturalHeight;
    const scale = Math.min(half / iw, RH / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    const ox = half + (half - dw) / 2;
    const oy = (RH - dh) / 2;
    rCtx.drawImage(state.currentImage, ox, oy, dw, dh);

    rCtx.fillStyle = 'rgba(0,0,0,0.55)';
    rCtx.fillRect(half, RH - 36, half, 36);
    rCtx.fillStyle = '#fff';
    rCtx.font = 'bold 15px "Segoe UI", sans-serif';
    rCtx.textAlign = 'center';
    rCtx.textBaseline = 'middle';
    rCtx.fillText(state.currentImageLabel, half + half / 2, RH - 18);
  } else {
    rCtx.fillStyle = '#2a2a2a';
    rCtx.font = '16px "Segoe UI", sans-serif';
    rCtx.textAlign = 'center';
    rCtx.textBaseline = 'middle';
    rCtx.fillText('Aguardando condição médica...', half + half / 2, RH / 2);
  }
}

// ===== RENDER LOOP =====

function startRenderLoop() {
  function loop() {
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
  a.download = `terapia-ondas-choque-${new Date().toISOString().slice(0, 19).replace(/[:.]/g, '-')}.webm`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ===== INIT =====

function init() {
  startCameraBtn.addEventListener('click', startCamera);
  recordBtn.addEventListener('click', startRecording);
  stopBtn.addEventListener('click', stopRecording);
  startRenderLoop();
}

init();
