/* 这组控件也供手势地球使用，摄像头生命周期由 makeCamera 管理。 */
function gameControls(withPlayback) {
  const playback = withPlayback ? `
    <button type="button" class="mgb" data-a="play" aria-label="暂停" title="暂停"></button>` : '';
  return `
    <div class="mg-camlayer"></div>
    <canvas class="mg-glow" aria-hidden="true"></canvas>
    <div class="mg-ctrl">
      <button type="button" class="mg-cam" aria-label="开启摄像头">
        <i class="lens" aria-hidden="true"></i><span class="cam-label">摄像头</span>
      </button>
      ${playback}
      <button type="button" class="mgb" data-a="reset" aria-label="重来" title="重来">↺</button>
    </div>
    <div class="mg-toast" role="status"></div>`;
}

const COLORS = [
  {key:'apple', name:'红色', paint:'#ec4938'},
  {key:'orange', name:'橙色', paint:'#ff972c'},
  {key:'leaf', name:'绿色', paint:'#58b742'},
  {key:'drop', name:'蓝色', paint:'#328dea'},
  {key:'grape', name:'紫色', paint:'#9059d3'}
];

const SCENES = [
  {key:'你好', prompt:'早上走进教室，看见老师'},
  {key:'谢谢', prompt:'朋友把小熊借给你玩'},
  {key:'请帮帮我', prompt:'积木放得太高，自己够不着'},
  {key:'麻烦你了', prompt:'请老师帮忙系鞋带，想说一句客气话'},
  {key:'对不起', prompt:'不小心碰倒了朋友的积木'},
  {key:'没关系', prompt:'朋友对你说“对不起”'}
];

function sayCN(text) {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
  const voice = new SpeechSynthesisUtterance(text);
  voice.lang = 'zh-CN';
  voice.rate = 0.85;
  speechSynthesis.cancel();
  speechSynthesis.speak(voice);
}

function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function MiniGame(root) {
  const mode = root.dataset.mg;
  const bubbles = mode === 'bubbles';
  root.innerHTML = `
    ${gameControls(true)}
    <div class="mg-field"></div>
    <div class="mg-task" aria-live="polite"></div>
    <div class="mg-buddy"><i class="toy sprout"></i></div>
    <div class="mg-tray"></div>
    <div class="mg-over" hidden>
      <div class="mg-bigbuddy"><i class="toy sprout"></i></div>
      <strong></strong>
      <button class="mg-go" type="button"></button>
    </div>`;
  const field = $('.mg-field', root);
  const task = $('.mg-task', root);
  const tray = $('.mg-tray', root);
  const buddy = $('.mg-buddy', root);
  const playButton = $('[data-a=play]', root);
  const overlay = $('.mg-over', root);
  const go = $('.mg-go', root);
  const camera = makeCamera(root, {onStart: start});
  const numbers = Array.from({length:9}, (_, index) => ({key:String(index + 1)}));
  let width, height, rounds, items, round, pops, scanIndex, scanTime;
  let state = 'idle', nextDelay = 0, lastFrame = 0, raf = 0, clock = 0;
  let scanEnabled = false, blockedTarget = null, releaseTime = 0, bubbleClock = 0;
  let visible = false;

  function mood(name) {
    buddy.className = 'mg-buddy';
    void buddy.offsetWidth;
    buddy.classList.add(name);
  }

  function face(target) {
    if (mode === 'numbers') return `<span class="mg-num num-${target.key}">${target.key}</span>`;
    if (mode === 'colors') return `<i class="toy ${target.key}"></i>`;
    return `<span class="mg-word">${target.key}</span>`;
  }

  function showRound() {
    const current = rounds[round];
    if (mode === 'numbers') task.innerHTML = `找到数字 <b>${current.key}</b>`;
    if (mode === 'colors') task.innerHTML = `找到 <i style="background:${current.paint}"></i> ${current.name}`;
    if (mode === 'words') task.textContent = current.prompt;
    // 同一道题中不同时出现两句都得体的求助用语。
    const others = rounds.filter(item => item !== current &&
      !(mode === 'words' && ['请帮帮我','麻烦你了'].includes(current.key)
        && ['请帮帮我','麻烦你了','谢谢'].includes(item.key)));
    const targets = shuffle([current, ...shuffle(others).slice(0, 2)]);
    field.replaceChildren();
    items = targets.map((target, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mg-t';
      button.setAttribute('aria-label', target.name || target.key);
      button.innerHTML = `<span class="mg-in">${face(target)}<i class="mg-dwell"></i></span>`;
      button.style.setProperty('--order', index);
      field.append(button);
      const item = {
        el: button, target, dwell: 0, x: width * [0.215, 0.5, 0.785][index],
        baseY: height * [0.515, 0.56, 0.515][index], phase: index * 2.1,
        w: button.offsetWidth, h: button.offsetHeight
      };
      button.addEventListener('click', () => choose(item));
      return item;
    });
    positionTargets();
    scanIndex = -1;
    scanTime = 0;
    if (scanEnabled) scan();
  }

  function positionTargets() {
    for (const item of items) {
      item.y = item.baseY + Math.sin(clock / 950 + item.phase) * 6;
      item.el.style.transform = `translate(${item.x}px, ${item.y}px) translate(-50%, -50%)`;
    }
  }

  function scan() {
    if (bubbles || nextDelay || !items.length) return;
    scanIndex = (scanIndex + 1) % items.length;
    items.forEach((item, i) => item.el.classList.toggle('hi', i === scanIndex));
    scanTime = 0;
  }

  function choose(item) {
    if (state !== 'run' || nextDelay || !items.includes(item)) return;
    if (item.target !== rounds[round]) {
      item.el.classList.remove('no');
      void item.el.offsetWidth;
      item.el.classList.add('no');
      mood('think');
      return;
    }
    nextDelay = mode === 'words' ? 1650 : 900;
    item.el.classList.add('got');
    for (const other of items) {
      other.el.classList.remove('hi');
      if (other !== item) other.el.classList.add('fade');
    }
    const slot = tray.children[round];
    slot.innerHTML = mode === 'words' ? '✓' : face(item.target);
    slot.classList.add('done');
    mood('happy');
    fxBurst(root, item.x, item.y, 20);
    if (mode === 'words') sayCN(item.target.key);
    else sfx('ding');
  }

  function updateControls() {
    const running = state === 'run';
    const won = state === 'won';
    const label = won ? '再玩一次' : '继续';
    playButton.classList.toggle('pause', running);
    playButton.title = running ? '暂停' : label;
    playButton.setAttribute('aria-label', playButton.title);
    overlay.hidden = running;
    root.classList.toggle('won', won);
    $('.mg-over strong', root).textContent = won ? (mode === 'words' ? '六个情景都完成啦！' : '全部找到了！') : '';
    go.textContent = label;
    field.inert = !running;
  }

  function addBubble(x, y) {
    const el = document.createElement('button');
    el.className = 'mg-t bub';
    el.type = 'button';
    el.setAttribute('aria-label', '戳破泡泡');
    const size = 110 + Math.random() * 44;
    el.style.width = el.style.height = size + 'px';
    el.innerHTML = '<span class="mg-bubble"></span>';
    el.style.setProperty('--hue', Math.round(Math.random() * 250) + 'deg');
    const item = {el, x, baseX: x, y, speed: 0.025 + Math.random() * 0.025, radius:size / 2, phase:Math.random() * 6};
    el.addEventListener('click', () => pop(item));
    el.style.transform = 'translate(' + x + 'px,' + y + 'px) translate(-50%,-50%)';
    items.push(item);
    field.append(el);
  }

  function pop(item) {
    if (state !== 'run' || item.dead) return;
    item.dead = true;
    item.el.disabled = true;
    item.el.classList.add('pop');
    item.el.addEventListener('animationend', () => item.el.remove(), {once:true});
    task.textContent = `戳破了 ${++pops} 个`;
    toneF(530 + Math.random() * 430, 0.16, 'sine', 0.19);
    noise(0.11, 'highpass', 2400, 0.055);
    fxBurst(root, item.x, item.y, 12);
    mood('happy');
    if (pops % 10 === 0) sfx('yay');
  }

  function floatBubbles(dt) {
    items = items.filter(item => {
      if (item.dead) return false;
      item.x = item.baseX + 22 * Math.sin(clock / 830 + item.phase);
      item.y -= dt * item.speed;
      if (item.y < -item.radius) {
        item.el.remove();
        return false;
      }
      item.el.style.transform = `translate(${item.x}px, ${item.y}px) translate(-50%,-50%)`;
      return true;
    });
    bubbleClock += dt;
    if (bubbleClock >= 800 && items.length < 9) {
      const lanes = shuffle([0.1, 0.26, 0.42, 0.58, 0.74, 0.9]);
      const lane = lanes.find(l => items.every(item => item.y < height - 105 || Math.abs(item.x - width * l) > 158));
      if (lane) {
        addBubble(lane * width, height + 68);
        bubbleClock = 0;
      }
    }
  }

  function reset() {
    if (mode === 'words') window.speechSynthesis?.cancel();
    root.querySelectorAll('.confetti').forEach(piece => piece.remove());
    field.replaceChildren();
    tray.replaceChildren();
    state = 'run';
    round = pops = bubbleClock = nextDelay = clock = releaseTime = 0;
    blockedTarget = null;
    items = [];
    if (bubbles) {
      task.textContent = '戳破了 0 个';
      [[.13,.36],[.26,.68],[.37,.28],[.51,.53],[.66,.76],[.73,.36],[.89,.6]].forEach(([x,y]) => addBubble(width*x,height*y));
      floatBubbles(0);
    } else {
      rounds = mode === 'numbers' ? numbers : shuffle((mode === 'colors' ? COLORS : SCENES).slice());
      rounds.forEach(() => tray.append(document.createElement('span')));
      showRound();
    }
    updateControls();
  }

  function start() {
    if (state === 'won' || state === 'idle') reset();
    state = 'run';
    updateControls();
  }

  function pause() {
    state = 'pause';
    updateControls();
    clearDwell();
  }

  function clearDwell() {
    if (bubbles || !items) return;
    for (const item of items) {
      if (item.dwell) item.el.style.setProperty('--dw', 0);
      item.dwell = 0;
    }
  }

  function contact(item, input) {
    const dx = bubbles ? item.radius : item.w / 2;
    const dy = bubbles ? item.radius : item.h / 2;
    if (input.mode === 'motion') {
      return input.motion.energy((item.x-dx)/width, (item.y-dy)/height,
        (item.x+dx)/width, (item.y+dy)/height) > (bubbles ? 0.1 : 0.085);
    }
    const hit = (x,y) => {
      const a = Math.abs(x-item.x), b = Math.abs(y-item.y);
      if (bubbles || mode === 'colors') return Math.hypot(a,b) <= dx + 10;
      return a <= dx + 10 && b <= dy + 10;
    };
    return input.hands.some(hand => hit(hand.px,hand.py) || hit(hand.x,hand.y));
  }

  function interact(input, dt) {
    if (bubbles) {
      for (const item of items) {
        if (item.y < height - item.radius && !item.dead && contact(item, input)) pop(item);
      }
      return;
    }
    const hovered = items.filter(item => contact(item, input));
    if (blockedTarget && !contact(blockedTarget, input)) {
      releaseTime += dt;
      if (releaseTime > 130) blockedTarget = null;
    } else releaseTime = 0;
    // A stationary hand must leave a target before it can choose another answer.
    if (blockedTarget || nextDelay || hovered.length !== 1) {
      clearDwell();
      return;
    }
    const active = hovered[0];
    const threshold = input.mode === 'motion' ? 210 : 550;
    for (const item of items) {
      item.dwell = item === active ? item.dwell + dt : 0;
      item.el.style.setProperty('--dw', Math.min(1, item.dwell / threshold));
    }
    if (active.dwell >= threshold) {
      blockedTarget = active;
      clearDwell();
      choose(active);
    }
  }

  function frame(time) {
    raf = requestAnimationFrame(frame);
    const dt = lastFrame ? Math.min(80, time - lastFrame) : 0;
    lastFrame = time;
    const input = camera.read(time);
    if (state !== 'run') return;
    clock += dt;
    if (bubbles) floatBubbles(dt);
    else if (nextDelay) {
      nextDelay = Math.max(0, nextDelay - dt);
      if (!nextDelay) {
        if (++round < rounds.length) showRound();
        else {
          state = 'won';
          updateControls();
          sfx('yay');
          fxBurst(root, width/2, height/2 - 20, 52);
          return;
        }
      }
    } else {
      positionTargets();
      scanTime += dt;
      if (scanEnabled && scanTime >= 1500) scan();
    }
    if (input.mode === 'hands' || input.mode === 'motion') interact(input, dt);
    else if (blockedTarget || items.some(item => item.dwell)) {
      blockedTarget = null;
      clearDwell();
    }
  }

  playButton.addEventListener('click', () => state === 'run' ? pause() : start());
  $('[data-a=reset]', root).addEventListener('click', reset);
  go.addEventListener('click', start);
  root.addEventListener('click', event => event.stopPropagation());
  root._mg = {
    show(on) {
      if (visible === on) return;
      visible = on;
      if (on) {
        width = root.clientWidth;
        height = root.clientHeight;
        lastFrame = 0;
        if (state === 'idle') reset();
        else if (scanEnabled && scanIndex === -1) scan();
        raf = requestAnimationFrame(frame);
      } else {
        camera.stop();
        clearDwell();
        blockedTarget = null;
        cancelAnimationFrame(raf);
        if (mode === 'words') window.speechSynthesis?.cancel();
      }
    },
    key(key) {
      if (!visible) return;
      if (key === ' ') {
        if (state === 'run') pause();
        else start();
        return;
      }
      if (key !== 'Enter') return;
      if (state !== 'run') {
        scanEnabled = true;
        start();
        if (scanIndex === -1) scan();
      } else if (bubbles) {
        const first = items.find(item => !item.dead && item.y < height - item.radius);
        if (first) pop(first);
      } else if (!scanEnabled) {
        scanEnabled = true;
        scan();
      } else if (scanIndex >= 0) choose(items[scanIndex]);
    },
    scan(on) {
      scanEnabled = on;
      scanIndex = -1;
      items?.forEach(item => item.el.classList.remove('hi'));
      if (on && visible && state === 'run') scan();
    }
  };
  return root._mg;
}

$$('[data-mg]').forEach(root => {
  const game = MiniGame(root);
  root.closest('.slide')._vis = on => game.show(on);
});
