/* Page 2 shares one pose between the high-resolution globe and its Canvas fallback. */
function Globe(root) {
  root.innerHTML =
    '<canvas class="gl-stars" aria-hidden="true"></canvas>' +
    '<div class="gl-planet"><i class="gl-flare"></i><canvas class="gl-earth"></canvas></div>' +
    gameControls(false) +
    '<div class="gl-zoom">' +
      '<button type="button" aria-label="放大" data-zoom="1">+</button>' +
      '<output aria-label="缩放比例" aria-live="off">100%</output>' +
      '<button type="button" aria-label="缩小" data-zoom="-1">−</button>' +
    '</div>' +
    '<div class="gl-status" role="status"></div>';

  const planet = root.querySelector('.gl-planet');
  const earth = root.querySelector('.gl-earth');
  const stars = root.querySelector('.gl-stars');
  const camera = makeCamera(root, { onStart: resetGesture });
  const status = root.querySelector('.gl-status');
  const scaleLabel = root.querySelector('.gl-zoom output');
  const zoomButtons = [...root.querySelectorAll('[data-zoom]')];
  const pointers = new Map();
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const initialLongitude = 112 * Math.PI / 180;
  let longitude = initialLongitude, latitude = .43;
  let zoom = 1, targetZoom = 1;
  let rotation = null, spread = null, swipe = null, hover = null;
  let render, frameId, previousTime;
  let lastPaint = 0, renderedLongitude, renderedLatitude;
  let initialized = false;

  // Seeded fractal noise gives the sky and cloud bands a stable texture across slides.
  let seed = 62431;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const noise = Float32Array.from({length: 256 * 256}, random);
  function sample(x, y) {
    const col = Math.floor(x), row = Math.floor(y);
    const a = col & 255, b = (col + 1) & 255;
    const top = (row & 255) << 8, bottom = ((row + 1) & 255) << 8;
    const sx = x - col, sy = y - row;
    const u = sx * sx * (3 - 2 * sx), v = sy * sy * (3 - 2 * sy);
    const first = noise[top + a] * (1 - u) + noise[top + b] * u;
    const second = noise[bottom + a] * (1 - u) + noise[bottom + b] * u;
    return first * (1 - v) + second * v;
  }
  function mist(x, y) {
    return .4 * sample(x, y) + .26 * sample(2 * x, 2 * y) +
      .18 * sample(4 * x, 4 * y) + .1 * sample(8 * x, 8 * y) + .06 * sample(16 * x, 16 * y);
  }

  function paintStars() {
    const width = stars.width = root.clientWidth;
    const height = stars.height = root.clientHeight;
    const sky = stars.getContext('2d');
    const clouds = sky.createImageData(width, height);
    const data = clouds.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const dust = mist(x / 135, y / 110);
        const band = (y / height + .53 * x / width - .82 + dust * .17) * 6;
        const glow = Math.max(0, dust - .20) / (1 + band * band);
        const grain = random() * 3;
        data[index] = 2 + grain + glow * (19 + 36 * x / width);
        data[index + 1] = 5 + grain + glow * (84 - 53 * x / width);
        data[index + 2] = 16 + grain + glow * 103;
        data[index + 3] = 255;
      }
    }
    sky.putImageData(clouds, 0, 0);
    for (let i = 0; i < 3400; i++) {
      const x = random() * width;
      const y = i < 1600 ? random() * height : (.74 - .53 * x / width + (random() + random() - 1) * .32) * height;
      const radius = .28 + Math.pow(random(), 9) * .88;
      sky.fillStyle = ['#ffe7c1', '#85caff', '#e0eeff', '#c5daff'][i % 4];
      sky.globalAlpha = .25 + random() * .72;
      sky.shadowBlur = radius > 1 ? 6 : 0;
      sky.shadowColor = '#5dceff';
      sky.beginPath();
      sky.arc(x, y, radius, 0, 2 * Math.PI);
      sky.fill();
    }
    // A few bright stars give depth without any blinking or motion.
    sky.shadowBlur = 0;
    sky.globalAlpha = 1;
    for (const [x, y, size] of [[113,473,17],[294,184,10],[220,594,8],[1055,523,13],[1163,153,8],[933,91,7]]) {
      const halo = sky.createRadialGradient(x, y, 0, x, y, size);
      halo.addColorStop(0, '#ffffff');
      halo.addColorStop(.09, '#beedffef');
      halo.addColorStop(.24, '#51c4ff45');
      halo.addColorStop(1, '#1f6dff00');
      sky.fillStyle = halo;
      sky.fillRect(x-size, y-size, size*2, size*2);
      sky.fillStyle = '#d3f5ffaf';
      sky.beginPath();
      sky.moveTo(x-size*.8, y);
      sky.lineTo(x, y-.7);
      sky.lineTo(x+size*.8, y);
      sky.lineTo(x, y+.7);
      sky.fill();
      sky.fillRect(x-.4, y-size*.4, .8, size*.8);
    }
  }

  // The original 2:1 texture runs west to east, with Greenwich in its middle.
  function earthPixels(image) {
    const texture = document.createElement('canvas');
    const width = texture.width = image.width, height = texture.height = image.height;
    const context = texture.getContext('2d');
    context.drawImage(image, 0, 0);
    const rgb = context.getImageData(0, 0, width, height).data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const u = x / width * 256, v = y / height * 128;
        const warp = sample(u / 8, v / 8);
        const cloud = mist(u * .5 + warp * 3, v + 5 * sample(u / 4 + 33, v / 4));
        const alpha = clamp((cloud + sample(u * 2, v * 3) * .09 - .59) * 2.3, 0, .85);
        const water = rgb[i + 2] > rgb[i] + 10;
        rgb[i] = (rgb[i] * 1.04 + 3) * (1 - alpha) + 240 * alpha;
        rgb[i + 1] = (rgb[i + 1] * 1.15 + (water ? 34 : 10)) * (1 - alpha) + 246 * alpha;
        rgb[i + 2] = (rgb[i + 2] * 1.07 + (water ? 55 : 12)) * (1 - alpha) + 255 * alpha;
      }
    }
    return rgb;
  }

  function createRenderer(image) {
    const pixels = earthPixels(image);
    const width = image.width, height = image.height;
    const size = earth.width = earth.height = 576;
    const ctx = earth.getContext('2d');
    const frame = ctx.createImageData(size, size);
    const data = frame.data;
    // Lighting is fixed relative to the viewer. Recompute UVs only when latitude changes.
    const n = size * size;
    const xAxis = new Float32Array(n), yAxis = new Float32Array(n), depth = new Float32Array(n);
    const light = new Float32Array(n), atmosphere = new Float32Array(n);
    const position = new Uint32Array(n), u = new Float32Array(n), v = new Float32Array(n);
    let count = 0, previousLatitude;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = (x + .5) * 2 / size - 1, ny = (y + .5) * 2 / size - 1;
        const radius = nx * nx + ny * ny;
        if (radius > 1) continue;
        const z = Math.sqrt(1 - radius);
        const incidence = -.62 * nx - .49 * ny + .61 * z;
        const i = count++;
        position[i] = 4 * (y * size + x);
        xAxis[i] = nx;
        yAxis[i] = ny;
        depth[i] = z;
        light[i] = .058 + 1.13 * Math.sqrt(clamp(incidence * 1.12 + .11, 0, 1));
        atmosphere[i] = (.14 + Math.max(0, incidence)) * Math.exp(-z * 4.8) * 330;
        data[position[i] + 3] = 255;
      }
    }
    return function draw() {
      if (latitude !== previousLatitude) {
        const cos = Math.cos(latitude), sin = Math.sin(latitude);
        for (let i = 0; i < count; i++) {
          const north = depth[i] * sin - yAxis[i] * cos;
          const angle = Math.atan2(xAxis[i], depth[i] * cos + yAxis[i] * sin);
          u[i] = width * (.5 + angle / (2 * Math.PI));
          v[i] = Math.min(height - 1.001, height * (.5 - Math.asin(clamp(north, -1, 1)) / Math.PI));
        }
        previousLatitude = latitude;
      }
      const shift = (longitude / (2 * Math.PI) % 1 + 1) * width;
      for (let i = 0; i < count; i++) {
        const tx = u[i] + shift;
        const col = Math.floor(tx) % width;
        const row = Math.floor(v[i]);
        const a = 4 * (row * width + col);
        const b = col === width - 1 ? a - 4 * col : a + 4;
        const c = a + 4 * width, d = b + 4 * width;
        const p = position[i], haze = atmosphere[i];
        const right = (tx - Math.floor(tx)) * light[i], left = light[i] - right;
        const bottom = v[i] - row, top = 1 - bottom;
        for (let channel = 0; channel < 3; channel++) {
          const above = pixels[a + channel] * left + pixels[b + channel] * right;
          const below = pixels[c + channel] * left + pixels[d + channel] * right;
          data[p + channel] = above * top + below * bottom;
        }
        data[p] += .38 * haze;
        data[p + 1] += .77 * haze + 3;
        data[p + 2] += haze + 10;
      }
      ctx.putImageData(frame, 0, 0);
    };
  }

  function loadPlanet() {
    const image = new Image();
    image.src = window.EARTH_TEX;
    async function fallback() {
      await image.decode();
      if (planet.dataset.renderer === 'webgl') return;
      render = createRenderer(image);
      renderedLongitude = undefined;
      planet.dataset.renderer = 'canvas';
    }
    // Keep direct file opening usable when the browser blocks local texture uploads.
    if (location.protocol === 'file:' || typeof createEarthModel !== 'function') {
      fallback();
      return;
    }
    const preview = setTimeout(fallback, 450);
    createEarthModel().then(({canvas, draw}) => {
      clearTimeout(preview);
      draw(longitude, latitude);
      canvas.addEventListener('webglcontextlost', () => {
        render = null;
        delete planet.dataset.renderer;
        canvas.replaceWith(earth);
        fallback();
      }, {once: true});
      render = () => draw(longitude, latitude);
      renderedLongitude = longitude;
      renderedLatitude = latitude;
      earth.replaceWith(canvas);
      planet.dataset.renderer = 'webgl';
    }).catch(error => {
      clearTimeout(preview);
      console.warn('地球已切换到兼容模式', error);
      if (!render) fallback();
    });
  }

  function turn(dx, dy) {
    const sensitivity = 2.6 / (planet.clientWidth * zoom);
    longitude -= dx * sensitivity;
    latitude = clamp(latitude + dy * sensitivity, -1.48, 1.48);
  }
  function magnify(ratio) {
    targetZoom = clamp(targetZoom * ratio, .48, 2.35);
  }
  function resetGesture() {
    rotation = spread = swipe = null;
    clearHover();
    indicate('');
  }
  function motionCentre(motion) {
    const {rows, cols, grid} = motion;
    let sum = 0, x = 0, y = 0;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] < .3) continue;
      x += (i % cols + .5) * grid[i];
      y += (Math.floor(i / cols) + .5) * grid[i];
      sum += grid[i];
    }
    if (sum < 4) return null;
    return {x: x / sum / cols * root.clientWidth, y: y / sum / rows * root.clientHeight};
  }
  function indicate(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function clearHover() {
    if (!hover) return;
    hover.button.style.removeProperty('--held');
    hover = null;
  }

  function zoomStep(button) {
    magnify(1.25 ** Number(button.dataset.zoom));
  }
  for (const button of zoomButtons) {
    button.addEventListener('click', () => {
      resetGesture();
      zoomStep(button);
    });
  }

  // Single-hand alternative when the lens cannot fit two hands at once.
  function hoverZoom(hand, time) {
    const buttonAt = (x, y) => zoomButtons.find(el => {
      const cx = el.parentElement.offsetLeft + el.offsetLeft + el.offsetWidth / 2;
      const cy = el.parentElement.offsetTop + el.offsetTop + el.offsetHeight / 2;
      // Leave a small margin for fingertip jitter; the two hit zones don't overlap.
      return Math.hypot(x - cx, y - cy) < 61;
    });
    const button = buttonAt(hand.px, hand.py) || buttonAt(hand.x, hand.y);
    if (button !== hover?.button) {
      clearHover();
      if (button) hover = {button, since:time};
    }
    if (!hover) return false;
    const held = Math.max(0, time - hover.since) / 550;
    button.style.setProperty('--held', Math.min(held, 1));
    if (held >= 1) {
      zoomStep(button);
      hover.since = time + 260;
    }
    return true;
  }

  function scaleWithHands(a, b, time) {
    rotation = null;
    clearHover();
    const span = Math.hypot(a.x - b.x, a.y - b.y);
    // Use one reference across a whole gesture. Small movements add up and
    // dropped frames cannot silently switch a two-handed zoom into a drag.
    if (!spread || time - spread.time > 350) {
      spread = {origin:span, base:targetZoom, last:span, time};
    }
    spread.time = time;
    if (Math.abs(span - spread.last) >= 9) {
      const distance = (span - spread.origin) / (root.clientWidth * .26);
      targetZoom = clamp(spread.base * 2 ** distance, .48, 2.35);
      spread.last = span;
      if (targetZoom === .48 || targetZoom === 2.35) {
        spread.origin = span;
        spread.base = targetZoom;
      }
    }
    indicate('双手缩放 · 拉开放大，合拢缩小');
  }

  function rotateWithFist(hand, time) {
    clearHover();
    if (!rotation) rotation = {x:hand.x, y:hand.y, since:time};
    const dx = hand.x - rotation.x, dy = hand.y - rotation.y;
    const jump = Math.hypot(dx, dy);
    if (time - rotation.since < 75 || jump > 210) {
      rotation.x = hand.x;
      rotation.y = hand.y;
    } else if (jump >= 8) {
      turn(dx, dy);
      rotation.x = hand.x;
      rotation.y = hand.y;
    }
    indicate('已抓住 · 张开手掌停住');
  }

  function track({mode, hands, motion}, time) {
    if (pointers.size || (mode !== 'motion' && mode !== 'hands')) {
      resetGesture();
      return;
    }
    if (mode === 'motion') {
      rotation = spread = null;
      clearHover();
      const point = motionCentre(motion);
      if (!point) swipe = null;
      else if (!swipe) swipe = {x:point.x, moved:false};
      else if (!swipe.moved && Math.abs(point.x - swipe.x) > 70) {
        turn(Math.sign(point.x - swipe.x) * 80, 0);
        swipe.moved = true;
      }
      indicate('挥手转一步 · 点 ＋ 或 − 缩放');
      return;
    }
    swipe = null;
    if (hands.length >= 2) {
      scaleWithHands(hands[0], hands[1], time);
      return;
    }
    if (spread && time - spread.time <= 350) {
      indicate('缩放暂停 · 请把双手放进画面');
      return;
    }
    spread = null;
    const hand = hands[0];
    if (hand?.fist) {
      rotateWithFist(hand, time);
      return;
    }
    rotation = null;
    if (!hand) {
      clearHover();
      indicate('握拳转动 · 双手分合缩放');
    } else if (hoverZoom(hand, time)) {
      indicate('停留缩放 · 移开即停');
    } else {
      indicate('已停住 · 握拳转动，双手缩放');
    }
  }

  function frame(time) {
    frameId = requestAnimationFrame(frame);
    const elapsed = Math.min(60, time - previousTime);
    previousTime = time;
    track(camera.read(time), time);
    if (Math.abs(zoom - targetZoom) > .0002) {
      zoom += (targetZoom - zoom) * (1 - Math.exp(-elapsed / 72));
      planet.style.transform = 'translate(-50%, -50%) scale(' + zoom + ')';
      scaleLabel.textContent = Math.round(zoom * 100) + '%';
    }
    if (!render || time - lastPaint < 30) return;
    if (longitude === renderedLongitude && latitude === renderedLatitude) return;
    render();
    renderedLongitude = longitude;
    renderedLatitude = latitude;
    lastPaint = time;
  }

  function pinchSpan() {
    const [a, b] = pointers.values();
    return Math.max(8, Math.hypot(a.x - b.x, a.y - b.y));
  }
  root.addEventListener('pointerdown', event => {
    if (event.target.closest('button') || event.button !== 0) return;
    root.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
    resetGesture();
  });
  root.addEventListener('pointermove', event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const distance = pointers.size === 2 ? pinchSpan() : 0;
    pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
    if (distance) magnify(pinchSpan() / distance);
    else if (pointers.size === 1) {
      const scale = root.clientWidth / root.getBoundingClientRect().width;
      turn((event.clientX - previous.x) * scale, (event.clientY - previous.y) * scale);
    }
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    root.addEventListener(name, event => pointers.delete(event.pointerId));
  }
  root.addEventListener('wheel', event => {
    event.preventDefault();
    resetGesture();
    const delta = event.deltaY * (event.deltaMode === 0 ? 1 : 20);
    magnify(Math.exp(-clamp(delta, -180, 180) * .0017));
  }, {passive: false});
  root.addEventListener('click', event => event.stopPropagation());
  root.querySelector('[data-a="reset"]').addEventListener('click', () => {
    resetGesture();
    longitude = initialLongitude;
    latitude = .43;
    targetZoom = 1;
  });

  function show(on) {
    if (!on) {
      cancelAnimationFrame(frameId);
      frameId = null;
      pointers.clear();
      resetGesture();
      camera.stop();
      return;
    }
    if (!initialized) {
      initialized = true;
      paintStars();
      loadPlanet();
    }
    previousTime = performance.now();
    if (!frameId) frameId = requestAnimationFrame(frame);
  }
  root._gl = {show};
  return root._gl;
}

$$('[data-globe]').forEach(root => {
  const globe = Globe(root);
  root.closest('.slide')._vis = globe.show;
});
