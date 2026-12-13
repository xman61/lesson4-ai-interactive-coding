/* One local MediaPipe graph, shared by the slides. No frames leave this page. */
var HANDS = (function () {
  const script = document.currentScript?.src;
  const base = script ? new URL('../', script) : document.baseURI;
  const assets = new URL('vendor/mediapipe/', base);
  let loading = null;
  let lastTimestamp = 0;

  async function initialize() {
    const vision = await import(new URL('vision_bundle.mjs', assets).href);
    const files = await vision.FilesetResolver.forVisionTasks(new URL('wasm', assets).href);
    return vision.HandLandmarker.createFromOptions(files, {
      baseOptions: {
        modelAssetPath: new URL('hand_landmarker.task', assets).href,
        delegate: 'CPU'
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.48,
      minHandPresenceConfidence: 0.48,
      minTrackingConfidence: 0.5
    });
  }

  // Compare fingertip and middle-joint distance from the wrist. Using the
  // model's metric coordinates keeps a tilted open hand from looking closed.
  function isFist(points) {
    const wrist = points[0];
    const reach = p => Math.hypot(p.x - wrist.x, p.y - wrist.y, p.z - wrist.z);
    const curled = tip => reach(points[tip]) < 1.08 * reach(points[tip - 2]);
    return curled(8) && [12, 16, 20].filter(curled).length >= 2;
  }

  return {
    lm: null,
    load() {
      if (this.lm) return Promise.resolve(this.lm);
      if (!loading) {
        loading = initialize().then(model => {
          this.lm = model;
          return model;
        }).finally(() => { loading = null; });
      }
      return loading;
    },
    reset() {
      const model = this.lm;
      this.lm = null;
      try { model?.close(); } catch (error) { console.warn('释放手部识别器失败', error); }
    },
    read(video, width, height, globe = false) {
      if (!this.lm || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return [];
      lastTimestamp = Math.max(performance.now(), lastTimestamp + 1);
      const result = this.lm.detectForVideo(video, lastTimestamp);
      // Match object-fit:cover and scaleX(-1), including the part cropped off each edge.
      const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
      const dx = video.videoWidth * scale;
      const dy = video.videoHeight * scale;
      const x = p => width / 2 + (0.5 - p.x) * dx;
      const y = p => height / 2 + (p.y - 0.5) * dy;
      return result.landmarks.map((points, i) => {
        const wrist = points[0], palm = points[9], index = points[8], thumb = points[4];
        const size = Math.hypot(x(palm) - x(wrist), y(palm) - y(wrist));
        return {
          x: x(palm), y: y(palm), px: x(index), py: y(index), size,
          fist: globe && isFist(result.worldLandmarks?.[i] || points),
          pinch: Math.hypot(x(index) - x(thumb), y(index) - y(thumb)) < size * 0.38
        };
      });
    }
  };
})();
