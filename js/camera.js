/* One video element is both the mirrored preview and the detector input. */
var CAM = {
  active: null,
  get stream() { return this.active?.video.srcObject || null; },
  get video() { return this.active?.video || null; },
  stop() { this.active?.stop(); }
};

window.addEventListener('pagehide', () => CAM.stop());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) CAM.stop();
});

function Motion(cols, rows) {
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const context = canvas.getContext('2d', {willReadFrequently: true});
  const grid = new Float32Array(cols * rows);
  const previous = new Uint8Array(grid.length);
  let ready = false;

  return {
    grid, cols, rows,
    reset() {
      grid.fill(0);
      ready = false;
    },
    step(video, width, height) {
      const vw = video.videoWidth, vh = video.videoHeight;
      const scale = Math.max(width / vw, height / vh);
      const sw = width / scale, sh = height / scale;
      context.setTransform(-1, 0, 0, 1, cols, 0);
      context.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, cols, rows);
      const pixels = context.getImageData(0, 0, cols, rows).data;
      let changed = 0;
      for (let i = 0; i < grid.length; i++) {
        const j = i * 4;
        const luma = (pixels[j] * 77 + pixels[j + 1] * 150 + pixels[j + 2] * 29) >> 8;
        const moving = ready && Math.abs(luma - previous[i]) > 24;
        if (moving) changed++;
        grid[i] = grid[i] * 0.45 + (moving ? 0.55 : 0);
        previous[i] = luma;
      }
      // A sudden change across most of the picture is typically auto-exposure.
      if (changed > grid.length * 0.38) grid.fill(0);
      ready = true;
    },
    energy(x0, y0, x1, y1) {
      const left = Math.max(0, Math.floor(x0 * cols));
      const top = Math.max(0, Math.floor(y0 * rows));
      const right = Math.min(cols, Math.ceil(x1 * cols));
      const bottom = Math.min(rows, Math.ceil(y1 * rows));
      let sum = 0, count = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          sum += grid[y * cols + x];
          count++;
        }
      }
      return count ? sum / count : 0;
    }
  };
}

function cameraErrorMessage(error) {
  switch (error.name) {
    case 'InsecureContextError': return '请用本机 localhost 或 HTTPS 地址打开';
    case 'NotSupportedError': return '当前浏览器不支持摄像头，请换用新版浏览器';
    case 'NotAllowedError':
    case 'SecurityError': return '请在地址栏和系统隐私设置里允许摄像头，再点重试';
    case 'NotFoundError':
    case 'OverconstrainedError': return '未找到可用摄像头，连接后点重试';
    case 'NotReadableError':
    case 'AbortError': return '摄像头无法启动，请关闭占用它的应用后重试';
    case 'TimeoutError': return '未收到摄像头授权，请检查地址栏提示后重试';
    case 'StreamError': return '画面已中断，请检查摄像头连接后重试';
    default: return '摄像头未能启动，请重试或直接点屏幕';
  }
}

function makeCamera(root, options = {}) {
  const layer = root.querySelector('.mg-camlayer');
  const button = root.querySelector('.mg-cam');
  const label = button.querySelector('.cam-label');
  const toast = root.querySelector('.mg-toast');
  const useWave = document.createElement('button');
  useWave.type = 'button';
  useWave.className = 'mg-wave';
  useWave.hidden = true;
  useWave.textContent = '改用挥手感应';
  root.append(useWave);
  const glow = root.querySelector('.mg-glow');
  const ctx = glow.getContext('2d');
  const motion = Motion(64, 36);
  const state = {mode: 'off', hands: [], motion};
  const globe = root.hasAttribute('data-globe');
  const bubbles = root.dataset.mg === 'bubbles';
  let session = null, toastTimer;
  let lastRead, lastFrameId, lastFrame, lastSeen, failures;
  let reacquiring = false;
  const hand = new Path2D('M -13,12 L -23,-2 Q -25,-9 -19,-8 L -12,-2 L -14,-19 Q -14,-26 -8,-23 L -5,-8 L -5,-26 Q -2,-32 2,-26 L 3,-9 L 5,-23 Q 8,-29 12,-23 L 11,-7 L 15,-16 Q 20,-20 22,-14 L 19,5 Q 17,20 4,22 Q -7,23 -13,12 Z');

  function message(text, ms = 3200) {
    clearTimeout(toastTimer);
    toast.textContent = text;
    toast.classList.toggle('show', Boolean(text));
    if (text) toastTimer = setTimeout(() => toast.classList.remove('show'), ms);
  }

  function setMode(mode, text) {
    useWave.hidden = true;
    state.mode = mode;
    state.hands = [];
    motion.reset();
    ctx.clearRect(0, 0, glow.width, glow.height);
    const action = mode === 'off' ? (text === '重试' ? '重试摄像头' : '开启摄像头')
      : mode === 'loading' ? '取消开启摄像头' : '关闭摄像头';
    button.classList.toggle('wait', mode === 'loading');
    button.classList.toggle('on', mode === 'hands' || mode === 'motion');
    button.setAttribute('aria-pressed', String(mode !== 'off'));
    button.setAttribute('aria-label', action);
    button.title = action;
    if (label) label.textContent = text;
    root.dataset.camera = mode;
  }

  function stop(error) {
    const previous = session;
    session = null;
    if (previous) {
      if (CAM.active === previous) CAM.active = null;
      clearTimeout(previous.timer);
      clearTimeout(previous.modelTimer);
      clearInterval(previous.watch);
      const video = previous.video;
      if (previous.callbackId != null) video.cancelVideoFrameCallback(previous.callbackId);
      video.srcObject?.getTracks().forEach(track => track.stop());
      video.pause();
      video.srcObject = null;
      video.remove();
    }
    root.classList.remove('camera-on');
    setMode('off', error ? '重试' : '摄像头');
    message(error ? cameraErrorMessage(error) : '', 6500);
  }

  function drawHands() {
    if (globe && state.hands.length === 2) {
      const [a, b] = state.hands;
      ctx.save();
      ctx.strokeStyle = '#a7fff2';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 9]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.restore();
    }
    for (const h of state.hands) {
      if (globe && state.hands.length === 1 && h.fist) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(h.x, h.y, 20, 0, 2 * Math.PI);
        ctx.fillStyle = '#1ddaca';
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'white';
        ctx.stroke();
        ctx.restore();
        continue;
      }
      ctx.save();
      ctx.translate(h.x, h.y);
      ctx.fillStyle = h.pinch ? '#78f7d7' : '#ffdc85';
      ctx.shadowColor = 'rgba(43,53,47,.4)';
      ctx.shadowBlur = 10;
      ctx.lineJoin = 'round';
      ctx.lineWidth = 9;
      ctx.strokeStyle = '#fff';
      ctx.stroke(hand);
      ctx.shadowBlur = 0;
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#75512e';
      ctx.fill(hand);
      ctx.stroke(hand);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.arc(h.px, h.py, 9, 0, 2 * Math.PI);
      ctx.shadowColor = '#054442';
      ctx.shadowBlur = 7;
      ctx.fillStyle = '#ffac29';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawMotion() {
    const cellW = glow.width / motion.cols, cellH = glow.height / motion.rows;
    ctx.fillStyle = '#ffdc85';
    for (let i = 0; i < motion.grid.length; i++) {
      const intensity = motion.grid[i];
      if (intensity < 0.28) continue;
      ctx.globalAlpha = Math.min(0.8, intensity);
      ctx.beginPath();
      ctx.arc((i % motion.cols + 0.5) * cellW, (Math.floor(i / motion.cols) + 0.5) * cellH,
        Math.min(cellW, cellH) * 0.39, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function useMotion(error) {
    if (error) console.warn('手部识别暂不可用，已切换到动作感应', error);
    setMode('motion', '挥手感应');
    message(globe ? '挥手感应下，左右挥一次转一步，点 ＋ 或 − 缩放' : '已切换到挥手感应，在目标上挥挥手', 4500);
  }

  function read(t = performance.now()) {
    if (!session || state.mode === 'loading') return state;
    const video = session.video;
    const width = root.clientWidth, height = root.clientHeight;
    if (!width || !height) return state;
    if (glow.width !== width || glow.height !== height) {
      glow.width = width;
      glow.height = height;
      motion.reset();
    }
    const frameId = session.presentedFrames ?? video.currentTime;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight ||
        frameId === lastFrameId || session.track.muted) {
      // Do not allow a frozen image to complete a selection.
      if (t - lastFrame > 180) {
        state.hands = [];
        motion.reset();
        ctx.clearRect(0, 0, width, height);
      }
      return state;
    }
    if (t - lastRead < 40) return state;
    lastFrameId = frameId;
    lastRead = t;
    lastFrame = t;
    ctx.clearRect(0, 0, width, height);
    try {
      if (state.mode === 'hands') {
        state.hands = HANDS.read(video, width, height, globe);
        if (state.hands.length) {
          if (reacquiring) {
            reacquiring = false;
            useWave.hidden = true;
            message('');
            if (label) label.textContent = '手势识别';
          }
          lastSeen = t;
          drawHands();
        } else if (!reacquiring && t - lastSeen > 3000) {
          reacquiring = true;
          if (label) label.textContent = '请举手';
          message('请把手掌举到镜头里，稍微离远一点');
          useWave.hidden = false;
        }
      } else {
        motion.step(video, width, height);
        drawMotion();
      }
      failures = 0;
    } catch (error) {
      state.hands = [];
      motion.reset();
      if (++failures >= 3) {
        failures = 0;
        if (state.mode === 'hands') {
          HANDS.reset();
          useMotion(error);
        } else {
          stop({name: 'StreamError'});
        }
      }
    }
    return state;
  }

  function loadDetector(current) {
    current.modelTimer = setTimeout(() => {
      if (session === current) useMotion();
    }, 8000);
    HANDS.load().then(() => {
      if (session !== current) return;
      clearTimeout(current.modelTimer);
      setMode('hands', '手势识别');
      lastSeen = performance.now();
      message(globe ? '握拳移动，松手即停。双手拉开放大，合拢缩小。' :
        bubbles ? '举起手，碰一碰泡泡' : '举起手，在要选的目标上停一停');
    }).catch(error => {
      if (session !== current) return;
      clearTimeout(current.modelTimer);
      useMotion(error);
    });
  }

  async function start() {
    CAM.stop();
    if (!window.isSecureContext) return stop({name: 'InsecureContextError'});
    if (!navigator.mediaDevices?.getUserMedia) return stop({name: 'NotSupportedError'});
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    const current = {video, stop};
    session = CAM.active = current;
    message('');
    setMode('loading', '等待授权');
    current.timer = setTimeout(() => {
      if (session === current) stop({name: 'TimeoutError'});
    }, 30000);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {facingMode: {ideal: 'user'}, width: {ideal: 960}, height: {ideal: 540}, frameRate: {ideal: 30}}
      });
      // A browser can grant permission after the teacher already left this slide.
      if (session !== current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      clearTimeout(current.timer);
      function interrupt() {
        if (session === current) stop({name: 'StreamError'});
      }
      current.timer = setTimeout(interrupt, 8000);
      video.srcObject = stream;
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') return interrupt();
      current.track = track;
      track.addEventListener('ended', interrupt, {once: true});
      video.addEventListener('error', interrupt, {once: true});
      layer.appendChild(video);
      if (label) label.textContent = '连接中';
      await video.play();
      if (session !== current) return;
      clearTimeout(current.timer);
      root.classList.add('camera-on');
      if (label) label.textContent = '准备识别';
      lastRead = 0;
      lastFrameId = -1;
      lastFrame = performance.now();
      failures = 0;
      reacquiring = false;
      // A live media clock may keep running while the camera stops delivering frames.
      if (video.requestVideoFrameCallback) {
        function onFrame(now, metadata) {
          if (session !== current) return;
          current.presentedFrames = metadata.presentedFrames;
          current.callbackId = video.requestVideoFrameCallback(onFrame);
        }
        current.callbackId = video.requestVideoFrameCallback(onFrame);
      }
      let observedFrame = video.currentTime, progressed = performance.now();
      current.watch = setInterval(() => {
        if (session !== current) return;
        const frameId = current.presentedFrames ?? video.currentTime;
        if (!track.muted && video.readyState >= 2 && frameId !== observedFrame) {
          observedFrame = frameId;
          progressed = performance.now();
        } else if (performance.now() - progressed > 4500) {
          interrupt();
        }
      }, 1000);
      options.onStart?.();
      loadDetector(current);
    } catch (error) {
      if (session === current) stop(error);
    }
  }

  useWave.addEventListener('click', event => {
    event.stopPropagation();
    if (session && state.mode === 'hands') useMotion();
  });
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (session) stop();
    else start();
  });
  setMode('off', '摄像头');
  return {start, stop, read, get mode() { return state.mode; }};
}
