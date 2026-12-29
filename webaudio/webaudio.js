/**
 * @file webaudio.js
 * @brief 宿主侧「音频输出」桥（替代 OpenAL / openal-soft）
 * @explain[zh-cn]
 *   three.cj 的 wasm 产物无法链接 openal-soft（见 three.cj-cxx/README_zh.md），
 *   音频输出改由宿主 WebAudio 提供：Cangjie 侧
 *   src/_vendor/openalsoft4cj/{al,alc,efx}/WebWasm.cj 用 `foreign func three_web_*`
 *   声明这里的函数。
 *
 *   映射关系：AL device/context → 单个 AudioContext；AL buffer → AudioBuffer（PCM 直传）；
 *   AL source → BufferSourceNode + PannerNode + GainNode；AL listener → AudioListener。
 *
 *   能力有损（Cangjie 侧对应 @attention[wasm]）：
 *   - 浏览器要求首次音频在用户手势之后才能启动，`AudioContext` 会被自动 `resume()`；
 *   - 采样率由浏览器决定（`AudioBuffer` 支持任意采样率，故 AL 的 samplerate 会被保留）；
 *   - EFX（reverb / filter / auxiliary slot）未实现，全部为 no-op；
 *   - 采集（alcCapture*）未实现，返回 0；
 *   - `alGetSourcef/alGetSourcei` 只能返回本桥自己维护的状态，不保证与硬件一致。
 *
 * @explain[en] Host-side audio output bridge replacing OpenAL.
 */

"use strict";

/* ---- OpenAL 常量（与 openalsoft4cj 的 constants.cj 取值一致） ---- */
const AL = {
  GAIN: 0x100A,
  MIN_GAIN: 0x100D,
  MAX_GAIN: 0x100E,
  PITCH: 0x1003,
  POSITION: 0x1004,
  VELOCITY: 0x1006,
  DIRECTION: 0x1005,
  LOOPING: 0x1007,
  BUFFER: 0x1009,
  SOURCE_RELATIVE: 0x0202,
  REFERENCE_DISTANCE: 0x1020,
  ROLLOFF_FACTOR: 0x1021,
  MAX_DISTANCE: 0x1023,
  CONE_INNER_ANGLE: 0x1001,
  CONE_OUTER_ANGLE: 0x1002,
  CONE_OUTER_GAIN: 0x1022,
  SOURCE_STATE: 0x1010,
  SOURCE_TYPE: 0x1027,
  BUFFERS_QUEUED: 0x1015,
  BUFFERS_PROCESSED: 0x1016,
  BYTE_OFFSET: 0x1026,
  SAMPLE_OFFSET: 0x1025,
  ORIENTATION: 0x100F,
};

const AL_STATE = { INITIAL: 0x1011, PLAYING: 0x1012, PAUSED: 0x1013, STOPPED: 0x1014 };

/** AL_FORMAT_* -> [channels, bytesPerSample] */
function alFormat(format) {
  switch (format) {
    case 0x1100: return [1, 1]; // MONO8
    case 0x1101: return [1, 2]; // MONO16
    case 0x1102: return [2, 1]; // STEREO8
    case 0x1103: return [2, 2]; // STEREO16
    default: return [0, 0];
  }
}

/**
 * 创建宿主音频桥的 import 对象
 * @param {WebAssembly.Memory} memory 引擎 wasm 的线性内存
 * @param {object} [options] { audioContext?: AudioContext }
 * @returns {object} 可直接并入 importObject 的对象
 */
function createWebaudioImports(memory, options) {
  const opts = options || {};
  let ctx = opts.audioContext || null;
  let nextBuffer = 1;
  let nextSource = 1;
  let nextEffect = 1;
  let nextFilter = 1;
  let nextSlot = 1;
  let deviceOpen = false;
  let contextCurrent = false;

  const buffers = new Map(); // id -> { audioBuffer, format, rate }
  const sources = new Map(); // id -> state
  const queued = new Map(); // sourceId -> [bufferId...]

  function readCStr(ptr) {
    if (!ptr) return "";
    const u8 = new Uint8Array(memory.buffer);
    let end = ptr;
    while (u8[end] !== 0) end++;
    // 共享内存视图不能直接传给 TextDecoder.decode，先拷贝到非共享缓冲。
    const copy = new Uint8Array(end - ptr);
    copy.set(u8.subarray(ptr, end));
    return new TextDecoder().decode(copy);
  }

  function audio() {
    if (ctx) return ctx;
    const Ctor = typeof AudioContext !== "undefined"
      ? AudioContext
      : (typeof webkitAudioContext !== "undefined" ? webkitAudioContext : null);
    if (!Ctor) return null;
    ctx = new Ctor();
    return ctx;
  }

  function resumeIfSuspended() {
    const c = audio();
    if (c && c.state === "suspended" && c.resume) c.resume().catch(() => {});
  }

  function makeSource(id) {
    return {
      id,
      gain: 1,
      pitch: 1,
      loop: false,
      relative: false,
      position: [0, 0, 0],
      velocity: [0, 0, 0],
      direction: [0, 0, 0],
      referenceDistance: 1,
      rolloff: 1,
      maxDistance: 10000,
      minGain: 0,
      maxGain: 1,
      bufferId: 0,
      state: AL_STATE.INITIAL,
      nodes: [],       // 已排程的 BufferSourceNode
      gains: [],
      panners: [],
      startTime: 0,
      processed: 0,
    };
  }

  function applySpatial(s, node) {
    if (!node) return;
    if (node.positionX) {
      node.positionX.value = s.position[0];
      node.positionY.value = s.position[1];
      node.positionZ.value = s.position[2];
    } else if (node.setPosition) {
      node.setPosition(s.position[0], s.position[1], s.position[2]);
    }
    if (node.orientationX) {
      node.orientationX.value = s.direction[0];
      node.orientationY.value = s.direction[1];
      node.orientationZ.value = s.direction[2];
    } else if (node.setOrientation) {
      node.setOrientation(s.direction[0], s.direction[1], s.direction[2]);
    }
    node.refDistance = s.referenceDistance;
    node.rolloffFactor = s.rolloff;
    node.maxDistance = s.maxDistance;
  }

  function updateSpatialNodes(s) {
    for (const panner of s.panners) applySpatial(s, panner);
    for (const gain of s.gains) gain.gain.value = s.gain;
  }

  function stopSource(s) {
    for (const n of s.nodes) {
      try { n.stop(); } catch (_e) { /* 已结束 */ }
    }
    s.nodes = [];
    s.state = AL_STATE.STOPPED;
    s.processed = 0;
  }

  /** 排程播放：按队列顺序拼接（StreamingAudio 依赖 queue/unqueue 语义） */
  function scheduleSource(s) {
    const c = audio();
    if (!c) return;
    resumeIfSuspended();
    const list = queued.get(s.id) || [];
    const first = list.length > 0 ? list.shift() : s.bufferId;
    const all = first ? [first, ...list] : [];
    queued.set(s.id, []);
    if (all.length === 0) return;

    let when = c.currentTime + 0.005;
    for (const bid of all) {
      const b = buffers.get(bid);
      if (!b) continue;
      const node = c.createBufferSource();
      node.buffer = b.audioBuffer;
      node.loop = s.loop && all.length === 1;
      const g = c.createGain();
      g.gain.value = s.gain;
      s.gains.push(g);
      const panner = c.createPanner ? c.createPanner() : null;
      if (panner) {
        panner.panningModel = "HRTF";
        panner.distanceModel = "inverse";
        if (s.relative) {
          node.connect(g);
          g.connect(c.destination);
        } else {
          s.panners.push(panner);
          applySpatial(s, panner);
          node.connect(panner);
          panner.connect(g);
          g.connect(c.destination);
        }
      } else {
        node.connect(g);
        g.connect(c.destination);
      }
      node.start(when);
      when += b.audioBuffer.duration;
      s.nodes.push(node);
      node.onended = () => {
        s.processed += 1;
        const i = s.nodes.indexOf(node);
        if (i >= 0) s.nodes.splice(i, 1);
        const gi = s.gains.indexOf(g);
        if (gi >= 0) s.gains.splice(gi, 1);
        const pi = s.panners.indexOf(panner);
        if (pi >= 0) s.panners.splice(pi, 1);
        if (s.nodes.length === 0 && s.state === AL_STATE.PLAYING) s.state = AL_STATE.STOPPED;
      };
    }
    s.state = AL_STATE.PLAYING;
  }

  // ---------------------------------------------------------------------------
  // alc：设备 / 上下文
  // ---------------------------------------------------------------------------
  function three_web_alc_cmd(op, handle, a, sPtr) {
    void handle; void a;
    switch (Number(op)) {
      case 1: { // openDevice
        if (!audio()) return 0n; // 无 WebAudio：打开失败（Cangjie 侧按错误处理）
        deviceOpen = true;
        return 1n;
      }
      case 2: // closeDevice
        deviceOpen = false;
        contextCurrent = false;
        return 1n;
      case 3: // createContext
        return deviceOpen ? 1n : 0n;
      case 4: // makeContextCurrent
        contextCurrent = Number(a) !== 0 || true;
        resumeIfSuspended();
        return contextCurrent ? 1n : 0n;
      case 5: // destroyContext
        contextCurrent = false;
        return 1n;
      case 6: // getError
        return 0n;
      case 7: // openDevice 的扩展信息（名称），未使用
        return 0n;
      case 8: // captureOpenDevice：未实现
        return 0n;
      case 9: { // captureStart / captureStop / captureSamples（未实现，no-op）
        void sPtr;
        return 1n;
      }
      default:
        return 0n;
    }
  }

  // ---------------------------------------------------------------------------
  // al：对象生成 / 删除
  // ---------------------------------------------------------------------------
  function three_web_al_gen(kind, n, outPtr) {
    const u32 = new Uint32Array(memory.buffer);
    const base = outPtr >> 2;
    for (let i = 0; i < Number(n); i++) {
      let id = 0;
      switch (Number(kind)) {
        case 1: id = nextSource++; sources.set(id, makeSource(id)); break;
        case 2: id = nextBuffer++; break;
        case 3: id = nextEffect++; break;
        case 4: id = nextFilter++; break;
        case 5: id = nextSlot++; break;
        default: return 0;
      }
      u32[base + i] = id;
    }
    return 1;
  }

  function three_web_al_delete(kind, n, idsPtr) {
    const u32 = new Uint32Array(memory.buffer);
    const base = idsPtr >> 2;
    for (let i = 0; i < Number(n); i++) {
      const id = u32[base + i];
      switch (Number(kind)) {
        case 1: {
          const s = sources.get(id);
          if (s) stopSource(s);
          sources.delete(id);
          queued.delete(id);
          break;
        }
        case 2: buffers.delete(id); break;
        default: break; // effect / filter / slot 未实现
      }
    }
    return 1;
  }

  function three_web_al_buffer_data(buffer, format, dataPtr, size, samplerate) {
    const c = audio();
    if (!c) return 0;
    const [channels, bytesPerSample] = alFormat(Number(format));
    if (!channels || bytesPerSample === 0) return 0;
    const total = Number(size);
    const frames = Math.floor(total / (channels * bytesPerSample));
    if (frames <= 0) return 0;
    const ab = c.createBuffer(channels, frames, Number(samplerate) || c.sampleRate);
    // miniaudio emits interleaved PCM (L,R,L,R,...), not planar channel data.
    if (bytesPerSample === 2) {
      const i16 = new Int16Array(memory.buffer, dataPtr, frames * channels);
      for (let ch = 0; ch < channels; ch++) {
        const out = ab.getChannelData(ch);
        for (let i = 0; i < frames; i++) out[i] = i16[i * channels + ch] / 32768;
      }
    } else {
      const u8 = new Uint8Array(memory.buffer, dataPtr, frames * channels);
      for (let ch = 0; ch < channels; ch++) {
        const out = ab.getChannelData(ch);
        for (let i = 0; i < frames; i++) out[i] = (u8[i * channels + ch] - 128) / 128;
      }
    }
    buffers.set(Number(buffer), { audioBuffer: ab, format: Number(format), rate: Number(samplerate) });
    return 1;
  }

  // ---------------------------------------------------------------------------
  // al：source 属性 / 播放控制
  // ---------------------------------------------------------------------------
  function three_web_al_source_f(source, param, value) {
    const s = sources.get(Number(source));
    if (!s) return 0;
    const v = Number(value);
    switch (Number(param)) {
      case AL.GAIN: s.gain = v; break;
      case AL.MIN_GAIN: s.minGain = v; break;
      case AL.MAX_GAIN: s.maxGain = v; break;
      case AL.PITCH: s.pitch = v; break;
      case AL.REFERENCE_DISTANCE: s.referenceDistance = v; break;
      case AL.ROLLOFF_FACTOR: s.rolloff = v; break;
      case AL.MAX_DISTANCE: s.maxDistance = v; break;
      default: break;
    }
    updateSpatialNodes(s);
    return 1;
  }

  function three_web_al_source_3f(source, param, x, y, z) {
    const s = sources.get(Number(source));
    if (!s) return 0;
    const v = [Number(x), Number(y), Number(z)];
    switch (Number(param)) {
      case AL.POSITION: s.position = v; break;
      case AL.VELOCITY: s.velocity = v; break;
      case AL.DIRECTION: s.direction = v; break;
      default: break;
    }
    updateSpatialNodes(s);
    return 1;
  }

  function three_web_al_source_i(source, param, value) {
    const s = sources.get(Number(source));
    if (!s) return 0;
    switch (Number(param)) {
      case AL.LOOPING: s.loop = Number(value) !== 0; break;
      case AL.SOURCE_RELATIVE: s.relative = Number(value) !== 0; break;
      case AL.BUFFER: s.bufferId = Number(value); break;
      default: break;
    }
    return 1;
  }

  function three_web_al_source_3i(source, param, a, b, c) {
    void source; void param; void a; void b; void c;
    return 1; // 3i 仅用于 effect slot 绑定等，本桥不实现
  }

  function three_web_al_source_cmd(source, cmd) {
    const s = sources.get(Number(source));
    if (!s) return 0;
    switch (Number(cmd)) {
      case 1: scheduleSource(s); break;        // play
      case 2: stopSource(s); break;            // stop
      case 3:                                  // pause
        for (const n of s.nodes) { try { n.stop(); } catch (_e) {} }
        s.nodes = [];
        s.state = AL_STATE.PAUSED;
        break;
      case 4:                                  // rewind
        s.processed = 0;
        break;
      default: break;
    }
    return 1;
  }

  function three_web_al_source_queue(source, n, bufsPtr, unqueue) {
    const id = Number(source);
    const s = sources.get(id);
    if (!s) return 0;
    const u32 = new Uint32Array(memory.buffer);
    const base = bufsPtr >> 2;
    const list = queued.get(id) || [];
    if (Number(unqueue) === 0) {
      for (let i = 0; i < Number(n); i++) list.push(u32[base + i]);
      queued.set(id, list);
    } else {
      // 取回已播完的 buffer：以 onended 计数为准，不足时补 0
      for (let i = 0; i < Number(n); i++) {
        if (s.processed > 0) {
          s.processed -= 1;
          u32[base + i] = s.bufferId || 0;
        } else {
          u32[base + i] = 0;
        }
      }
    }
    return 1;
  }

  function three_web_al_source_get_f(source, param) {
    const s = sources.get(Number(source));
    if (!s) return 0;
    switch (Number(param)) {
      case AL.GAIN: return s.gain;
      case AL.PITCH: return s.pitch;
      default: return 0;
    }
  }

  function three_web_al_source_get_i(source, param) {
    const s = sources.get(Number(source));
    if (!s) return 0;
    switch (Number(param)) {
      case AL.SOURCE_STATE: return s.state;
      case AL.BUFFERS_QUEUED: return (queued.get(s.id) || []).length;
      case AL.BUFFERS_PROCESSED: return s.processed;
      case AL.SOURCE_TYPE: return s.bufferId || (queued.get(s.id) || []).length ? 0x1028 : 0x1033;
      default: return 0;
    }
  }

  // ---------------------------------------------------------------------------
  // al：listener / 全局参数
  // ---------------------------------------------------------------------------
  function listener() {
    const c = audio();
    return c ? c.listener : null;
  }

  function three_web_al_listener_f(param, value) {
    const l = listener();
    if (!l) return 0;
    if (Number(param) === AL.GAIN && l.gain && l.gain.setTargetAtTime) {
      l.gain.setTargetAtTime(Number(value), audio().currentTime, 0.01);
      return 1;
    }
    if (Number(param) === AL.GAIN && l.gain) {
      l.gain.value = Number(value);
      return 1;
    }
    return 0;
  }

  function three_web_al_listener_3f(param, x, y, z) {
    const l = listener();
    if (!l) return 0;
    if (Number(param) === AL.POSITION && l.positionX) {
      l.positionX.value = Number(x);
      l.positionY.value = Number(y);
      l.positionZ.value = Number(z);
      return 1;
    }
    if (Number(param) === AL.VELOCITY && l.positionX) return 1; // WebAudio 无 listener 速度
    return 0;
  }

  function three_web_al_listener_6f(param, fx, fy, fz, ux, uy, uz) {
    const l = listener();
    if (!l) return 0;
    if (Number(param) === AL.ORIENTATION && l.forwardX) {
      l.forwardX.value = Number(fx);
      l.forwardY.value = Number(fy);
      l.forwardZ.value = Number(fz);
      l.upX.value = Number(ux);
      l.upY.value = Number(uy);
      l.upZ.value = Number(uz);
      return 1;
    }
    return 0;
  }

  function three_web_al_global(cmd, value) {
    void value;
    // 1=dopplerFactor 2=dopplerVelocity 3=speedOfSound 4=distanceModel
    // @attention[wasm] WebAudio 不暴露这些全局参数，仅记录成功
    return Number(cmd) >= 1 && Number(cmd) <= 4 ? 1 : 0;
  }

  /** EFX（effect / filter / auxiliary slot）：未实现 */
  function three_web_al_efx(cmd, id, param, iValue, fValue) {
    void cmd; void id; void param; void iValue; void fValue;
    return 0;
  }

  return {
    three_web_alc_cmd,
    three_web_al_gen,
    three_web_al_delete,
    three_web_al_buffer_data,
    three_web_al_source_f,
    three_web_al_source_3f,
    three_web_al_source_i,
    three_web_al_source_3i,
    three_web_al_source_cmd,
    three_web_al_source_queue,
    three_web_al_source_get_f,
    three_web_al_source_get_i,
    three_web_al_listener_f,
    three_web_al_listener_3f,
    three_web_al_listener_6f,
    three_web_al_global,
    three_web_al_efx,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createWebaudioImports, AL, AL_STATE };
}

export { createWebaudioImports, AL, AL_STATE };
