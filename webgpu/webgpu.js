/**
 * WASI WebGPU host bridge.
 *
 * Implements the Dawn `webgpu.h` C API entry points used by bgfx's WebGPU
 * backend (renderer_webgpu.cpp) on top of the browser WebGPU JS API. Struct
 * layouts and enum values come from `generated/wgpu_schema.js`, which is
 * generated from Dawn's webgpu.h and verified against the C compiler by
 * webgpu_build.py.
 *
 * Design notes:
 * - The host pre-creates the GPUAdapter/GPUDevice before the Cangjie module
 *   boots (`createWebgpuRuntime` is async), so bgfx's synchronous
 *   `wgpuInstanceWaitAny` init path resolves immediately through the
 *   `three_wgpu_wait_any` helper.
 * - Callbacks are queued in JS and invoked by the C++ shim
 *   (`webgpu_context_wasi.cpp`) after it reads them from wasm memory.
 * - Synchronous GPU readback (`wgpuBufferMapAsync`) is impossible on the
 *   browser main thread; it reports an error status and serves a zeroed
 *   staging range so bgfx's readback paths degrade instead of crashing.
 */

"use strict";

import { ENUMS, STRUCTS, TYPEDEFS } from "../dist/wgpu_schema.js";

// ---------------------------------------------------------------------------
// Enum helpers
// ---------------------------------------------------------------------------

const E = {};
for (const [type, members] of Object.entries(ENUMS)) {
  const byName = {};
  for (const [val, name] of Object.entries(members)) byName[name] = Number(val);
  E[type] = byName;
}

function ev(type, name, fallback = 0) {
  const t = E[type];
  return t && name in t ? t[name] : fallback;
}

function enumName(type, value) {
  const t = ENUMS[type];
  return t ? t[value] : undefined;
}

const FIELD_MAPS = {};
for (const [name, s] of Object.entries(STRUCTS)) {
  const map = {};
  for (const [fname, ftype, off, count] of s.fields) map[fname] = { off, type: ftype, count };
  FIELD_MAPS[name] = map;
}

function fieldMap(name) {
  return FIELD_MAPS[name] || {};
}

// ---------------------------------------------------------------------------
// Enum value -> browser WebGPU string maps
// ---------------------------------------------------------------------------

const FILTER = { Undefined: "nearest", Nearest: "nearest", Linear: "linear" };
const ADDRESS = { Undefined: "clamp-to-edge", ClampToEdge: "clamp-to-edge", Repeat: "repeat", MirrorRepeat: "mirror-repeat" };
const COMPARE = {
  Undefined: "always", Never: "never", Less: "less", Equal: "equal", LessEqual: "less-equal",
  Greater: "greater", NotEqual: "not-equal", GreaterEqual: "greater-equal", Always: "always",
};
const TOPOLOGY = {
  Undefined: "triangle-list", PointList: "point-list", LineList: "line-list",
  LineStrip: "line-strip", TriangleList: "triangle-list", TriangleStrip: "triangle-strip",
};
const FRONT_FACE = { Undefined: "ccw", Ccw: "ccw", Cw: "cw" };
const CULL_MODE = { Undefined: "none", None: "none", Front: "front", Back: "back" };
const BLEND_OP = {
  Undefined: "add", Add: "add", Subtract: "subtract", ReverseSubtract: "reverse-subtract", Min: "min", Max: "max",
};
const BLEND_FACTOR = {
  Undefined: "one", Zero: "zero", One: "one", Src: "src", OneMinusSrc: "one-minus-src",
  SrcAlpha: "src-alpha", OneMinusSrcAlpha: "one-minus-src-alpha", Dst: "dst", OneMinusDst: "one-minus-dst",
  DstAlpha: "dst-alpha", OneMinusDstAlpha: "one-minus-dst-alpha", SrcAlphaSaturated: "src-alpha-saturated",
  Constant: "constant", OneMinusConstant: "one-minus-constant",
};
const STENCIL_OP = {
  Undefined: "keep", Keep: "keep", Zero: "zero", Replace: "replace", Invert: "invert",
  IncrementClamp: "increment-clamp", DecrementClamp: "decrement-clamp",
  IncrementWrap: "increment-wrap", DecrementWrap: "decrement-wrap",
};
const LOAD_OP = { Undefined: undefined, Load: "load", Clear: "clear" };
const STORE_OP = { Undefined: undefined, Store: "store", Discard: "discard" };
const INDEX_FORMAT = { Undefined: undefined, Uint16: "uint16", Uint32: "uint32" };
const TEX_DIM = { Undefined: undefined, "1D": "1d", "2D": "2d", "3D": "3d" };
const VIEW_DIM = {
  Undefined: undefined, "1D": "1d", "2D": "2d", "2DArray": "2d-array",
  Cube: "cube", CubeArray: "cube-array", "3D": "3d",
};
const ASPECT = { Undefined: "all", All: "all", StencilOnly: "stencil-only", DepthOnly: "depth-only" };
const VERTEX_STEP = { Undefined: undefined, Vertex: "vertex", Instance: "instance" };
const BUFFER_BINDING_TYPE = {
  Undefined: undefined, Uniform: "uniform", Storage: "storage", ReadOnlyStorage: "read-only-storage",
};
const SAMPLER_BINDING_TYPE = {
  Undefined: undefined, Filtering: "filtering", NonFiltering: "non-filtering", Comparison: "comparison",
};
const SAMPLE_TYPE = {
  Undefined: undefined, BindingNotUsed: undefined, Float: "float",
  UnfilterableFloat: "unfilterable-float", Depth: "depth", Sint: "sint", Uint: "uint",
};
const STORAGE_ACCESS = { Undefined: undefined, WriteOnly: "write-only", ReadOnly: "read-only", ReadWrite: "read-write" };
const ALPHA_MODE = { Undefined: "opaque", Auto: "opaque", Opaque: "opaque", Premultiplied: "premultiplied" };
const PRESENT_MODE = { Undefined: "fifo", Fifo: "fifo", FifoRelaxed: "fifo-relaxed", Immediate: "immediate", Mailbox: "mailbox" };
const QUERY_TYPE = { Undefined: undefined, Occlusion: "occlusion", Timestamp: "timestamp" };
const ERROR_FILTER = { Validation: "validation", OutOfMemory: "out-of-memory", Internal: "internal" };

const FEATURE_STRINGS = {
  TimestampQuery: "timestamp-query",
  DepthClipControl: "depth-clip-control",
  Depth32FloatStencil8: "depth32float-stencil8",
  TextureCompressionBC: "texture-compression-bc",
  TextureCompressionBCSliced3D: "texture-compression-bc-sliced-3d",
  TextureCompressionETC2: "texture-compression-etc2",
  TextureCompressionASTC: "texture-compression-astc",
  TextureCompressionASTCSliced3D: "texture-compression-astc-sliced-3d",
  IndirectFirstInstance: "indirect-first-instance",
  BGRA8UnormStorage: "bgra8unorm-storage",
  RG11B10UfloatRenderable: "rg11b10ufloat-renderable",
  TextureFormatsTier1: "texture-formats-tier1",
  TextureFormatsTier2: "texture-formats-tier2",
  Unorm16TextureFormats: "unorm16-texture-formats",
  TextureComponentSwizzle: "texture-component-swizzle",
};

// Reverse map: browser feature string -> numeric WGPUFeatureName.
const FEATURE_NUMBERS = {};
for (const [name, num] of Object.entries(E.WGPUFeatureName || {})) {
  const str = FEATURE_STRINGS[name];
  if (str) FEATURE_NUMBERS[str] = num;
}

function mapString(map, type, value) {
  const name = enumName(type, value);
  if (name === undefined) return undefined;
  return map && name in map ? map[name] : name.toLowerCase();
}

function texFormatString(suffix) {
  if (!suffix || suffix === "Undefined") return undefined;
  let s = suffix.toLowerCase();
  let srgb = "";
  if (s.endsWith("srgb")) {
    s = s.slice(0, -4);
    srgb = "-srgb";
  }
  if (s === "depth24plusstencil8") return "depth24plus-stencil8";
  if (s === "depth32floatstencil8") return "depth32float-stencil8" + srgb;
  let m;
  if ((m = /^bc(\d)(rgba|rgb)(.*)$/.exec(s))) return `bc${m[1]}-${m[2]}${m[3]}${srgb}`;
  if ((m = /^etc2(rgb8a1|rgb8|rgba8)(.*)$/.exec(s))) return `etc2-${m[1]}${m[2]}${srgb}`;
  if ((m = /^eac(.*)$/.exec(s))) return `eac-${m[1]}${srgb}`;
  if ((m = /^astc(\d+)x(\d+)(.*)$/.exec(s))) return `astc-${m[1]}x${m[2]}-${m[3]}${srgb}`;
  return s + srgb;
}

function texFormat(value) {
  return texFormatString(enumName("WGPUTextureFormat", value));
}

function vertexFormat(value) {
  const name = enumName("WGPUVertexFormat", value);
  if (name === undefined || name === "Undefined") return undefined;
  return name.toLowerCase().replace(/_/g, "-");
}

const filterString = (v) => mapString(FILTER, "WGPUFilterMode", v);
const mipmapFilterString = (v) => mapString(FILTER, "WGPUMipmapFilterMode", v);
const addressString = (v) => mapString(ADDRESS, "WGPUAddressMode", v);
const compareString = (v) => mapString(COMPARE, "WGPUCompareFunction", v);
const topologyString = (v) => mapString(TOPOLOGY, "WGPUPrimitiveTopology", v);
const frontFaceString = (v) => mapString(FRONT_FACE, "WGPUFrontFace", v);
const cullModeString = (v) => mapString(CULL_MODE, "WGPUCullMode", v);
const blendOpString = (v) => mapString(BLEND_OP, "WGPUBlendOperation", v);
const blendFactorString = (v) => mapString(BLEND_FACTOR, "WGPUBlendFactor", v);
const stencilOpString = (v) => mapString(STENCIL_OP, "WGPUStencilOperation", v);
const loadOpString = (v) => mapString(LOAD_OP, "WGPULoadOp", v);
const storeOpString = (v) => mapString(STORE_OP, "WGPUStoreOp", v);
const indexFormatString = (v) => mapString(INDEX_FORMAT, "WGPUIndexFormat", v);
const texDimString = (v) => mapString(TEX_DIM, "WGPUTextureDimension", v);
const viewDimString = (v) => mapString(VIEW_DIM, "WGPUTextureViewDimension", v);
const aspectString = (v) => mapString(ASPECT, "WGPUTextureAspect", v);
const vertexStepString = (v) => mapString(VERTEX_STEP, "WGPUVertexStepMode", v);
const bufferBindingTypeString = (v) => mapString(BUFFER_BINDING_TYPE, "WGPUBufferBindingType", v);
const samplerBindingTypeString = (v) => mapString(SAMPLER_BINDING_TYPE, "WGPUSamplerBindingType", v);
const sampleTypeString = (v) => mapString(SAMPLE_TYPE, "WGPUTextureSampleType", v);
const storageAccessString = (v) => mapString(STORAGE_ACCESS, "WGPUStorageTextureAccess", v);
const alphaModeString = (v) => mapString(ALPHA_MODE, "WGPUCompositeAlphaMode", v);
const queryTypeString = (v) => mapString(QUERY_TYPE, "WGPUQueryType", v);
const errorFilterString = (v) => mapString(ERROR_FILTER, "WGPUErrorFilter", v);

// ---------------------------------------------------------------------------
// Linear memory access
// ---------------------------------------------------------------------------

let DEBUG = false;
function dbg(...args) {
  if (DEBUG) console.log("[webgpu:dbg]", ...args);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

let wasmMemory = null;
let dv = null;
let u8 = null;
let memMalloc = null;
let memFree = null;

function bindMemory(memory, mallocFn, freeFn) {
  wasmMemory = memory;
  dv = new DataView(memory.buffer);
  u8 = new Uint8Array(memory.buffer);
  memMalloc = mallocFn;
  memFree = freeFn;
}

function syncView() {
  if (wasmMemory && dv.buffer !== wasmMemory.buffer) {
    dv = new DataView(wasmMemory.buffer);
    u8 = new Uint8Array(wasmMemory.buffer);
  }
}

const rdU8 = (p) => { syncView(); return dv.getUint8(p); };
const rdU16 = (p) => { syncView(); return dv.getUint16(p, true); };
const rdU32 = (p) => { syncView(); return dv.getUint32(p, true); };
const rdI32 = (p) => { syncView(); return dv.getInt32(p, true); };
const rdF32 = (p) => { syncView(); return dv.getFloat32(p, true); };
const rdF64 = (p) => { syncView(); return dv.getFloat64(p, true); };
const rdU64 = (p) => { syncView(); return Number(dv.getBigUint64(p, true)); };

const wrU32 = (p, v) => { syncView(); dv.setUint32(p, Number(v) >>> 0, true); };
const wrU64 = (p, v) => { syncView(); dv.setBigUint64(p, BigInt(v), true); };

function decodeBytes(ptr, len) {
  syncView();
  if (!ptr || !len) return "";
  const src = new Uint8Array(wasmMemory.buffer, ptr, len);
  if (wasmMemory.buffer instanceof SharedArrayBuffer) {
    const copy = new Uint8Array(len);
    copy.set(src);
    return decoder.decode(copy);
  }
  return decoder.decode(src);
}

function readCString(ptr) {
  syncView();
  const bytes = new Uint8Array(wasmMemory.buffer);
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return decodeBytes(ptr, end - ptr);
}

function svToString(sv) {
  if (!sv || !sv.data) return "";
  if (sv.length === 0xFFFFFFFF) return readCString(sv.data);
  return decodeBytes(sv.data, sv.length);
}

function allocBytes(bytes) {
  if (!memMalloc) return 0;
  const ptr = memMalloc(bytes.length || 1) >>> 0;
  if (!ptr) return 0;
  syncView();
  new Uint8Array(wasmMemory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}

function allocU32Array(values) {
  if (!memMalloc) return 0;
  const ptr = memMalloc(Math.max(4, values.length * 4)) >>> 0;
  if (!ptr) return 0;
  syncView();
  for (let i = 0; i < values.length; i++) dv.setUint32(ptr + i * 4, values[i] >>> 0, true);
  return ptr;
}

function readU32Array(ptr, count) {
  const out = [];
  if (!ptr || !count) return out;
  syncView();
  for (let i = 0; i < count; i++) out.push(dv.getUint32(ptr + i * 4, true));
  return out;
}

function writeStringView(ptr, str) {
  if (!str) {
    wrU32(ptr, 0);
    wrU32(ptr + 4, 0);
    return;
  }
  const bytes = encoder.encode(str);
  const p = allocBytes(bytes);
  wrU32(ptr, p);
  wrU32(ptr + 4, bytes.length);
}

function copyOutBytes(ptr, size) {
  syncView();
  const copy = new Uint8Array(size);
  copy.set(new Uint8Array(wasmMemory.buffer, ptr, size));
  return copy;
}

function isUndefSize(v) {
  // wasm i64 参数在 JS 侧是有符号 BigInt：UINT64_MAX（WGPU_WHOLE_SIZE）表现为 -1，
  // 转成 Number 后为负数；无符号读取的超大值同样视为未定义大小。
  return v === undefined || v === null || v < 0 || v >= 18446744073709550000;
}

// ---------------------------------------------------------------------------
// Struct reading
// ---------------------------------------------------------------------------

function sizeOf(t) {
  let n = t;
  for (let i = 0; i < 8 && n in TYPEDEFS; i++) n = TYPEDEFS[n];
  if (n.endsWith("*")) return 4;
  switch (n) {
    case "uint8_t": return 1;
    case "uint16_t": return 2;
    case "float": case "uint32_t": case "int32_t": case "WGPUBool": return 4;
    case "uint64_t": case "double": case "WGPUFlags": return 8;
    default: break;
  }
  if (ENUMS[n]) return 4;
  if (STRUCTS[n]) return STRUCTS[n].size;
  return 4;
}

function readValue(p, t) {
  let n = t;
  for (let i = 0; i < 8 && n in TYPEDEFS; i++) n = TYPEDEFS[n];
  if (n.endsWith("*")) return rdU32(p);
  switch (n) {
    case "uint8_t": return rdU8(p);
    case "uint16_t": return rdU16(p);
    case "int32_t": return rdI32(p);
    case "float": return rdF32(p);
    case "double": return rdF64(p);
    case "uint64_t": case "WGPUFlags": return rdU64(p);
    // wasm32: size_t 为 4 字节（与 uint32_t 同宽），按 8 字节读会连带读到相邻字段。
    case "size_t": case "uint32_t": case "WGPUBool": return rdU32(p);
    case "WGPUStringView": return { data: rdU32(p), length: rdU32(p + 4) };
    default: break;
  }
  if (ENUMS[n]) return rdU32(p);
  if (STRUCTS[n]) return readStruct(p, n);
  return rdU32(p);
}

function readStruct(ptr, name) {
  if (!ptr) return null;
  const s = STRUCTS[name];
  if (!s) throw new Error("webgpu: unknown struct " + name);
  const out = {};
  for (const [fname, ftype, off, count] of s.fields) {
    if (count > 1) {
      const es = sizeOf(ftype);
      const arr = [];
      for (let i = 0; i < count; i++) arr.push(readValue(ptr + off + i * es, ftype));
      out[fname] = arr;
    } else {
      out[fname] = readValue(ptr + off, ftype);
    }
  }
  return out;
}

function readArray(ptr, count, typeName) {
  const out = [];
  if (!ptr || !count) return out;
  const stride = STRUCTS[typeName].size;
  for (let i = 0; i < count; i++) out.push(readStruct(ptr + i * stride, typeName));
  return out;
}

// ---------------------------------------------------------------------------
// Host state
// ---------------------------------------------------------------------------

let host = null;
let deviceHandle = 0;
let queueHandle = 0;
const deviceCallbacks = { lost: null, error: null };

const registry = new Map();
let nextHandle = 1;

function reg(obj, meta) {
  if (!obj) return 0;
  const id = nextHandle++;
  registry.set(id, meta ? Object.assign({ obj }, meta) : { obj });
  return id;
}

function entry(id) {
  return id ? registry.get(id) : undefined;
}

function obj(id) {
  const e = entry(id);
  return e ? e.obj : undefined;
}

function rel(id) {
  if (id) registry.delete(id);
}

// Futures and callbacks ------------------------------------------------------

const futures = new Map();
let nextFutureId = 1;
const callbackQueue = [];
let lastMsgs = [];

const CB = {
  REQUEST_ADAPTER: 1,
  REQUEST_DEVICE: 2,
  BUFFER_MAP: 3,
  QUEUE_WORK_DONE: 4,
  COMPILATION_INFO: 5,
  UNCAPTURED_ERROR: 6,
  DEVICE_LOST: 7,
  POP_ERROR_SCOPE: 8,
  CREATE_COMPUTE_PIPELINE_ASYNC: 9,
  CREATE_RENDER_PIPELINE_ASYNC: 10,
};

function writeMsg(str) {
  if (!str) return { ptr: 0, len: 0 };
  const bytes = encoder.encode(str);
  const ptr = allocBytes(bytes);
  lastMsgs.push(ptr);
  return { ptr, len: bytes.length };
}

function freeRetiredMsgs() {
  if (callbackQueue.length === 0 && lastMsgs.length) {
    for (const p of lastMsgs) {
      if (p && memFree) memFree(p);
    }
    lastMsgs = [];
  }
}

function enqueueCallback(kind, cbPtr, args) {
  callbackQueue.push({ kind, cbPtr: (cbPtr || 0) >>> 0, args: args || [] });
}

function hostTakeCallback(scratchPtr) {
  if (callbackQueue.length === 0) return 0;
  const rec = callbackQueue.shift();
  dbg("dispatch callback kind=", rec.kind, "fn=", rec.cbPtr);
  syncView();
  wrU32(scratchPtr, rec.kind);
  wrU32(scratchPtr + 4, rec.cbPtr);
  for (let i = 0; i < 8; i++) wrU32(scratchPtr + 8 + i * 4, (rec.args[i] || 0) >>> 0);
  return 1;
}

function makeFuture(kind, cb, ud1, ud2, args) {
  const id = nextFutureId++;
  futures.set(id, { done: true, kind, cb, ud1, ud2, args });
  return BigInt(id);
}

function hostProcessEvents() {
  freeRetiredMsgs();
}

function hostWaitAny(instanceId, futureCount, futuresPtr, timeoutNS) {
  freeRetiredMsgs();
  syncView();
  const stride = STRUCTS.WGPUFutureWaitInfo.size;
  const completedOff = fieldMap("WGPUFutureWaitInfo").completed.off;
  let anyDone = false;
  for (let i = 0; i < futureCount; i++) {
    const base = futuresPtr + i * stride;
    const fid = Number(dv.getBigUint64(base, true));
    const rec = futures.get(fid);
    dbg("waitAny future", fid, rec ? "done=" + rec.done : "missing");
    if (rec && rec.done) {
      wrU32(base + completedOff, 1);
      anyDone = true;
      futures.delete(fid);
      enqueueCallback(rec.kind, rec.cb, rec.args);
    } else {
      wrU32(base + completedOff, 0);
    }
  }
  return anyDone ? ev("WGPUWaitStatus", "Success", 1) : ev("WGPUWaitStatus", "TimedOut", 2);
}

function hostFreeMembers(kind, structPtr) {
  if (!structPtr) return;
  syncView();
  if (kind === 0) {
    const f = fieldMap("WGPUAdapterInfo");
    for (const n of ["vendor", "architecture", "device", "description"]) {
      const p = rdU32(structPtr + f[n].off);
      if (p && memFree) memFree(p);
    }
  } else if (kind === 1) {
    const p = rdU32(structPtr + fieldMap("WGPUSupportedFeatures").features.off);
    if (p && memFree) memFree(p);
  } else if (kind === 2) {
    const p = rdU32(structPtr + fieldMap("WGPUSupportedWGSLLanguageFeatures").features.off);
    if (p && memFree) memFree(p);
  } else if (kind === 3) {
    const f = fieldMap("WGPUSurfaceCapabilities");
    for (const n of ["formats", "presentModes", "alphaModes"]) {
      const p = rdU32(structPtr + f[n].off);
      if (p && memFree) memFree(p);
    }
  }
}

// ---------------------------------------------------------------------------
// WGPU C API handlers
// ---------------------------------------------------------------------------

function writeLimits(ptr, limits) {
  const f = fieldMap("WGPULimits");
  wrU32(ptr + f.nextInChain.off, 0);
  for (const [name, info] of Object.entries(f)) {
    if (name === "nextInChain") continue;
    let v = limits ? limits[name] : undefined;
    if (v === undefined || v === null || Number.isNaN(Number(v))) v = 0;
    if (info.type === "uint64_t") wrU64(ptr + info.off, v);
    else wrU32(ptr + info.off, Number(v));
  }
}

function writeFeatures(ptr, featureSet) {
  const f = fieldMap("WGPUSupportedFeatures");
  const values = [];
  for (const str of featureSet) {
    if (str in FEATURE_NUMBERS) values.push(FEATURE_NUMBERS[str]);
  }
  const arrPtr = allocU32Array(values);
  wrU32(ptr + f.featureCount.off, values.length);
  wrU32(ptr + f.features.off, arrPtr);
}

function writeAdapterInfo(ptr, info) {
  const f = fieldMap("WGPUAdapterInfo");
  wrU32(ptr + f.nextInChain.off, 0);
  writeStringView(ptr + f.vendor.off, info.vendor || "");
  writeStringView(ptr + f.architecture.off, info.architecture || "");
  writeStringView(ptr + f.device.off, info.device || "");
  writeStringView(ptr + f.description.off, info.description || "");
  wrU32(ptr + f.backendType.off, ev("WGPUBackendType", "WebGPU", 2));
  wrU32(ptr + f.adapterType.off, ev("WGPUAdapterType", "Unknown", 4));
  wrU32(ptr + f.vendorID.off, Number(info.vendorID) || 0);
  wrU32(ptr + f.deviceID.off, Number(info.deviceID) || 0);
  wrU32(ptr + f.subgroupMinSize.off, 0);
  wrU32(ptr + f.subgroupMaxSize.off, 0);
}

function readConstants(count, ptr) {
  if (!ptr || !count) return undefined;
  const entries = readArray(ptr, count, "WGPUConstantEntry");
  const out = {};
  for (const c of entries) out[svToString(c.key)] = c.value;
  return out;
}

function blendComponent(c) {
  return {
    operation: blendOpString(c.operation) || "add",
    srcFactor: blendFactorString(c.srcFactor) || "one",
    dstFactor: blendFactorString(c.dstFactor) || "zero",
  };
}

function stencilFace(s) {
  return {
    compare: compareString(s.compare) || "always",
    failOp: stencilOpString(s.failOp) || "keep",
    depthFailOp: stencilOpString(s.depthFailOp) || "keep",
    passOp: stencilOpString(s.passOp) || "keep",
  };
}

function readVertexBuffers(count, ptr) {
  const out = [];
  if (!ptr || !count) return out;
  const stride = STRUCTS.WGPUVertexBufferLayout.size;
  const astride = STRUCTS.WGPUVertexAttribute.size;
  for (let i = 0; i < count; i++) {
    const vb = readStruct(ptr + i * stride, "WGPUVertexBufferLayout");
    const attrs = [];
    for (let j = 0; j < vb.attributeCount; j++) {
      const a = readStruct(vb.attributes + j * astride, "WGPUVertexAttribute");
      attrs.push({
        format: vertexFormat(a.format),
        offset: Number(a.offset),
        shaderLocation: a.shaderLocation,
      });
    }
    out.push({
      arrayStride: Number(vb.arrayStride),
      stepMode: vertexStepString(vb.stepMode) || "vertex",
      attributes: attrs,
    });
  }
  return out;
}

function readColorTargets(count, ptr) {
  const out = [];
  if (!ptr || !count) return out;
  const stride = STRUCTS.WGPUColorTargetState.size;
  for (let i = 0; i < count; i++) {
    const ct = readStruct(ptr + i * stride, "WGPUColorTargetState");
    const target = { format: texFormat(ct.format), writeMask: ct.writeMask };
    if (ct.blend) {
      const b = readStruct(ct.blend, "WGPUBlendState");
      target.blend = { color: blendComponent(b.color), alpha: blendComponent(b.alpha) };
    }
    out.push(target);
  }
  return out;
}

function buildRenderPipeline(device, descPtr) {
  const d = readStruct(descPtr, "WGPURenderPipelineDescriptor");
  const v = d.vertex;
  const desc = {
    label: svToString(d.label) || undefined,
    layout: d.layout ? obj(d.layout) : "auto",
    vertex: {
      module: obj(v.module),
      entryPoint: svToString(v.entryPoint) || undefined,
      constants: readConstants(v.constantCount, v.constants),
      buffers: readVertexBuffers(v.bufferCount, v.buffers),
    },
    primitive: {
      topology: topologyString(d.primitive.topology) || "triangle-list",
      frontFace: frontFaceString(d.primitive.frontFace) || "ccw",
      cullMode: cullModeString(d.primitive.cullMode) || "none",
    },
    multisample: {
      count: d.multisample.count || 1,
      mask: d.multisample.mask,
      alphaToCoverageEnabled: !!d.multisample.alphaToCoverageEnabled,
    },
  };
  if (d.primitive.unclippedDepth) desc.primitive.unclippedDepth = true;
  const topo = desc.primitive.topology;
  if (topo === "line-strip" || topo === "triangle-strip") {
    const sif = indexFormatString(d.primitive.stripIndexFormat);
    if (sif) desc.primitive.stripIndexFormat = sif;
  }
  if (d.fragment) {
    const fs = readStruct(d.fragment, "WGPUFragmentState");
    desc.fragment = {
      module: obj(fs.module),
      entryPoint: svToString(fs.entryPoint) || undefined,
      constants: readConstants(fs.constantCount, fs.constants),
      targets: readColorTargets(fs.targetCount, fs.targets),
    };
  }
  if (d.depthStencil) {
    const ds = readStruct(d.depthStencil, "WGPUDepthStencilState");
    const out = {
      format: texFormat(ds.format),
      depthCompare: compareString(ds.depthCompare) || "always",
      stencilFront: stencilFace(ds.stencilFront),
      stencilBack: stencilFace(ds.stencilBack),
      stencilReadMask: ds.stencilReadMask,
      stencilWriteMask: ds.stencilWriteMask,
      depthBias: ds.depthBias,
      depthBiasSlopeScale: ds.depthBiasSlopeScale,
      depthBiasClamp: ds.depthBiasClamp,
    };
    if (ds.depthWriteEnabled === 0) out.depthWriteEnabled = false;
    else if (ds.depthWriteEnabled === 1) out.depthWriteEnabled = true;
    desc.depthStencil = out;
  }
  return device.createRenderPipeline(desc);
}

function buildComputePipeline(device, descPtr) {
  const d = readStruct(descPtr, "WGPUComputePipelineDescriptor");
  const c = d.compute;
  return device.createComputePipeline({
    label: svToString(d.label) || undefined,
    layout: d.layout ? obj(d.layout) : "auto",
    compute: {
      module: obj(c.module),
      entryPoint: svToString(c.entryPoint) || undefined,
      constants: readConstants(c.constantCount, c.constants),
    },
  });
}

function buildBindGroupLayout(device, descPtr) {
  const d = readStruct(descPtr, "WGPUBindGroupLayoutDescriptor");
  const entries = readArray(d.entries, d.entryCount, "WGPUBindGroupLayoutEntry").map((e) => {
    const out = { binding: e.binding, visibility: e.visibility };
    if (e.buffer.type !== 0) {
      out.buffer = {
        type: bufferBindingTypeString(e.buffer.type) || "uniform",
        hasDynamicOffset: !!e.buffer.hasDynamicOffset,
        minBindingSize: Number(e.buffer.minBindingSize),
      };
    } else if (e.sampler.type !== 0) {
      out.sampler = { type: samplerBindingTypeString(e.sampler.type) || "filtering" };
    } else if (e.texture.sampleType !== 0) {
      out.texture = {
        sampleType: sampleTypeString(e.texture.sampleType) || "float",
        viewDimension: viewDimString(e.texture.viewDimension) || "2d",
        multisampled: !!e.texture.multisampled,
      };
    } else if (e.storageTexture.access !== 0) {
      out.storageTexture = {
        access: storageAccessString(e.storageTexture.access) || "write-only",
        format: texFormat(e.storageTexture.format),
        viewDimension: viewDimString(e.storageTexture.viewDimension) || "2d",
      };
    }
    return out;
  });
  return device.createBindGroupLayout({ label: svToString(d.label) || undefined, entries });
}

function buildBindGroup(device, descPtr) {
  const d = readStruct(descPtr, "WGPUBindGroupDescriptor");
  const entries = readArray(d.entries, d.entryCount, "WGPUBindGroupEntry").map((e) => {
    const r = { binding: e.binding };
    if (e.buffer) {
      const binding = { buffer: obj(e.buffer), offset: Number(e.offset) };
      if (!isUndefSize(e.size)) binding.size = Number(e.size);
      r.resource = binding;
    } else if (e.sampler) {
      r.resource = obj(e.sampler);
    } else if (e.textureView) {
      r.resource = obj(e.textureView);
    }
    return r;
  });
  return device.createBindGroup({
    label: svToString(d.label) || undefined,
    layout: obj(d.layout),
    entries,
  });
}

function buildTextureView(textureId, descPtr) {
  const e = entry(textureId);
  if (!e) return 0;
  let desc;
  if (descPtr) {
    const d = readStruct(descPtr, "WGPUTextureViewDescriptor");
    desc = {};
    const label = svToString(d.label);
    if (label) desc.label = label;
    const fmt = texFormat(d.format);
    if (fmt) desc.format = fmt;
    const dim = viewDimString(d.dimension);
    if (dim) desc.dimension = dim;
    if (d.baseMipLevel) desc.baseMipLevel = d.baseMipLevel;
    if (d.mipLevelCount && d.mipLevelCount !== 0xFFFFFFFF) desc.mipLevelCount = d.mipLevelCount;
    if (d.baseArrayLayer) desc.baseArrayLayer = d.baseArrayLayer;
    if (d.arrayLayerCount && d.arrayLayerCount !== 0xFFFFFFFF) desc.arrayLayerCount = d.arrayLayerCount;
    const aspect = aspectString(d.aspect);
    if (aspect && aspect !== "all") desc.aspect = aspect;
  }
  return reg(e.obj.createView(desc));
}

function surfaceHandle() {
  return reg({ kind: "surface" });
}

function writeSurfaceCapabilities(ptr) {
  const f = fieldMap("WGPUSurfaceCapabilities");
  wrU32(ptr + f.nextInChain.off, 0);
  wrU64(ptr + f.usages.off, 0x10n | 0x04n); // RENDER_ATTACHMENT | COPY_SRC
  const formats = allocU32Array([ev("WGPUTextureFormat", "BGRA8Unorm", 23)]);
  wrU32(ptr + f.formatCount.off, 1);
  wrU32(ptr + f.formats.off, formats);
  const presentModes = allocU32Array([ev("WGPUPresentMode", "Fifo", 1)]);
  wrU32(ptr + f.presentModeCount.off, 1);
  wrU32(ptr + f.presentModes.off, presentModes);
  const alphaModes = allocU32Array([ev("WGPUCompositeAlphaMode", "Opaque", 1)]);
  wrU32(ptr + f.alphaModeCount.off, 1);
  wrU32(ptr + f.alphaModes.off, alphaModes);
}

const handlers = {
  wgpuCreateInstance() {
    const id = host ? reg({ kind: "instance" }) : 0;
    dbg("createInstance ->", id);
    return id;
  },

  wgpuGetProcAddress() {
    return 0;
  },

  wgpuInstanceRequestAdapter(instanceId, optionsPtr, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPURequestAdapterCallbackInfo");
    const adapterId = reg(host.adapter);
    dbg("requestAdapter -> adapter", adapterId, "cb", info.callback);
    return makeFuture(CB.REQUEST_ADAPTER, info.callback, info.userdata1, info.userdata2, [
      ev("WGPURequestAdapterStatus", "Success", 1), adapterId, 0, 0, info.userdata1, info.userdata2,
    ]);
  },

  wgpuInstanceGetWGSLLanguageFeatures(instanceId, outPtr) {
    const f = fieldMap("WGPUSupportedWGSLLanguageFeatures");
    wrU32(outPtr + f.featureCount.off, 0);
    wrU32(outPtr + f.features.off, 0);
  },

  wgpuInstanceHasWGSLLanguageFeature() {
    return 0;
  },

  wgpuInstanceCreateSurface() {
    return surfaceHandle();
  },

  wgpuInstanceRelease(id) {
    rel(id);
  },

  wgpuAdapterGetFeatures(adapterId, outPtr) {
    writeFeatures(outPtr, host.features);
  },

  wgpuAdapterGetInfo(adapterId, infoPtr) {
    writeAdapterInfo(infoPtr, host.adapterInfo || {});
    return ev("WGPUStatus", "Success", 1);
  },

  wgpuAdapterGetLimits(adapterId, limitsPtr) {
    writeLimits(limitsPtr, host.limits || {});
    return ev("WGPUStatus", "Success", 1);
  },

  wgpuAdapterHasFeature(adapterId, feature) {
    const name = enumName("WGPUFeatureName", feature);
    const str = name && FEATURE_STRINGS[name];
    return host.features.has(str) ? 1 : 0;
  },

  wgpuAdapterRequestDevice(adapterId, descPtr, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPURequestDeviceCallbackInfo");
    if (descPtr) {
      const d = readStruct(descPtr, "WGPUDeviceDescriptor");
      deviceCallbacks.lost = d.deviceLostCallbackInfo;
      deviceCallbacks.error = d.uncapturedErrorCallbackInfo;
      if (d.deviceLostCallbackInfo && d.deviceLostCallbackInfo.callback && !host.lostHooked) {
        host.lostHooked = true;
        host.device.lost.then((lost) => {
          const cb = deviceCallbacks.lost;
          if (!cb || !cb.callback) return;
          const msg = writeMsg(lost.message || "");
          const reason = lost.reason === "destroyed"
            ? ev("WGPUDeviceLostReason", "Destroyed", 2)
            : ev("WGPUDeviceLostReason", "Unknown", 1);
          enqueueCallback(CB.DEVICE_LOST, cb.callback, [deviceHandle, reason, msg.ptr, msg.len, cb.userdata1, cb.userdata2]);
        }).catch(() => {});
      }
      if (d.uncapturedErrorCallbackInfo && d.uncapturedErrorCallbackInfo.callback && !host.errorHooked) {
        host.errorHooked = true;
        host.device.onuncapturederror = (evt) => {
          const cb = deviceCallbacks.error;
          if (!cb || !cb.callback) return;
          const err = evt.error || {};
          const msg = writeMsg(err.message || String(err));
          console.error("[webgpu] uncaptured error:", err.message || err);
          enqueueCallback(CB.UNCAPTURED_ERROR, cb.callback, [
            ev("WGPUErrorType", "Validation", 2), msg.ptr, msg.len, cb.userdata1, cb.userdata2,
          ]);
        };
      }
    }
    deviceHandle = reg(host.device);
    dbg("requestDevice -> device", deviceHandle, "cb", info.callback);
    return makeFuture(CB.REQUEST_DEVICE, info.callback, info.userdata1, info.userdata2, [
      ev("WGPURequestDeviceStatus", "Success", 1), deviceHandle, 0, 0, info.userdata1, info.userdata2,
    ]);
  },

  wgpuAdapterRelease(id) {
    rel(id);
  },

  wgpuDeviceGetQueue(deviceId) {
    if (!queueHandle) queueHandle = reg(host.queue);
    return queueHandle;
  },

  wgpuQueueRelease(id) {
    if (id === queueHandle) queueHandle = 0;
    rel(id);
  },

  wgpuDeviceGetFeatures(deviceId, outPtr) {
    writeFeatures(outPtr, host.features);
  },

  wgpuDeviceGetLimits(deviceId, limitsPtr) {
    writeLimits(limitsPtr, host.device.limits || host.limits || {});
    return ev("WGPUStatus", "Success", 1);
  },

  wgpuDeviceGetAdapterInfo(deviceId, infoPtr) {
    writeAdapterInfo(infoPtr, host.device.adapterInfo || host.adapterInfo || {});
    return ev("WGPUStatus", "Success", 1);
  },

  wgpuDeviceHasFeature(deviceId, feature) {
    const name = enumName("WGPUFeatureName", feature);
    const str = name && FEATURE_STRINGS[name];
    return host.features.has(str) ? 1 : 0;
  },

  wgpuDeviceGetLostFuture(deviceId) {
    const id = nextFutureId++;
    futures.set(id, { done: false, kind: 0, cb: 0, ud1: 0, ud2: 0, args: [] });
    return BigInt(id);
  },

  wgpuDevicePushErrorScope(deviceId, filter) {
    try { host.device.pushErrorScope(errorFilterString(filter) || "validation"); } catch (_) { /* ignore */ }
  },

  wgpuDevicePopErrorScope(deviceId, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPUPopErrorScopeCallbackInfo");
    enqueueCallback(CB.POP_ERROR_SCOPE, info.callback, [
      ev("WGPUPopErrorScopeStatus", "Success", 1),
      ev("WGPUErrorType", "NoError", 1), 0, 0, info.userdata1, info.userdata2,
    ]);
    return BigInt(nextFutureId++);
  },

  wgpuDeviceSetLabel() {},
  wgpuDeviceDestroy() {},
  wgpuDeviceRelease(id) { rel(id); },

  wgpuDeviceCreateBuffer(deviceId, descPtr) {
    const d = readStruct(descPtr, "WGPUBufferDescriptor");
    const buf = host.device.createBuffer({
      label: svToString(d.label) || undefined,
      size: Number(d.size),
      usage: d.usage,
      mappedAtCreation: !!d.mappedAtCreation,
    });
    return reg(buf, { size: Number(d.size) });
  },

  wgpuBufferDestroy(bufferId) {
    const e = entry(bufferId);
    if (e && e.obj && e.obj.destroy) { try { e.obj.destroy(); } catch (_) { /* ignore */ } }
  },

  wgpuBufferMapAsync(bufferId, mode, offset, size, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPUBufferMapCallbackInfo");
    const e = entry(bufferId);
    const bufSize = e && e.size ? e.size : Number(size);
    let zeroPtr = 0;
    if (memMalloc) {
      zeroPtr = memMalloc(Math.max(1, bufSize)) >>> 0;
      if (zeroPtr) {
        syncView();
        new Uint8Array(wasmMemory.buffer, zeroPtr, bufSize).fill(0);
      }
    }
    if (e) e.zeroPtr = zeroPtr;
    const msg = writeMsg("WebGPU readback is asynchronous; synchronous map is unavailable on the browser main thread");
    enqueueCallback(CB.BUFFER_MAP, info.callback, [
      ev("WGPUMapAsyncStatus", "Error", 3), msg.ptr, msg.len, info.userdata1, info.userdata2,
    ]);
    return BigInt(nextFutureId++);
  },

  wgpuBufferGetConstMappedRange(bufferId, offset, size) {
    const e = entry(bufferId);
    if (!e || !e.zeroPtr) return 0;
    return (e.zeroPtr + Number(offset)) >>> 0;
  },

  wgpuBufferUnmap(bufferId) {
    const e = entry(bufferId);
    if (e && e.zeroPtr) {
      if (memFree) memFree(e.zeroPtr);
      e.zeroPtr = 0;
    }
    if (e && e.obj && e.obj.unmap) { try { e.obj.unmap(); } catch (_) { /* ignore */ } }
  },

  wgpuBufferSetLabel() {},
  wgpuBufferRelease(id) { rel(id); },

  wgpuDeviceCreateTexture(deviceId, descPtr) {
    const d = readStruct(descPtr, "WGPUTextureDescriptor");
    const depth = d.size.depthOrArrayLayers;
    const size = {
      width: Math.max(1, d.size.width),
      height: Math.max(1, d.size.height),
      depthOrArrayLayers: (!depth || depth === 0xFFFFFFFF) ? 1 : depth,
    };
    const desc = {
      label: svToString(d.label) || undefined,
      size,
      format: texFormat(d.format),
      usage: d.usage,
      dimension: texDimString(d.dimension) || "2d",
      mipLevelCount: d.mipLevelCount || 1,
      sampleCount: d.sampleCount || 1,
    };
    if (d.viewFormatCount && d.viewFormats) {
      desc.viewFormats = readU32Array(d.viewFormats, d.viewFormatCount).map(texFormat).filter(Boolean);
    }
    const tex = host.device.createTexture(desc);
    return reg(tex, { width: size.width, height: size.height });
  },

  wgpuTextureCreateView(textureId, descPtr) {
    const viewId = buildTextureView(textureId, descPtr);
    dbg("textureCreateView", textureId, "->", viewId);
    return viewId;
  },

  wgpuTextureDestroy(textureId) {
    const e = entry(textureId);
    if (e && e.obj && e.obj.destroy) { try { e.obj.destroy(); } catch (_) { /* ignore */ } }
  },

  wgpuTextureGetWidth(textureId) {
    const e = entry(textureId);
    return e && e.width ? e.width : 0;
  },

  wgpuTextureGetHeight(textureId) {
    const e = entry(textureId);
    return e && e.height ? e.height : 0;
  },

  wgpuTextureSetLabel() {},
  wgpuTextureRelease(id) { rel(id); },
  wgpuTextureViewSetLabel() {},
  wgpuTextureViewRelease(id) { rel(id); },

  wgpuDeviceCreateSampler(deviceId, descPtr) {
    const d = readStruct(descPtr, "WGPUSamplerDescriptor");
    const desc = {
      label: svToString(d.label) || undefined,
      addressModeU: addressString(d.addressModeU) || "clamp-to-edge",
      addressModeV: addressString(d.addressModeV) || "clamp-to-edge",
      addressModeW: addressString(d.addressModeW) || "clamp-to-edge",
      magFilter: filterString(d.magFilter) || "nearest",
      minFilter: filterString(d.minFilter) || "nearest",
      mipmapFilter: mipmapFilterString(d.mipmapFilter) || "nearest",
      lodMinClamp: d.lodMinClamp >= 0 ? d.lodMinClamp : 0,
      lodMaxClamp: d.lodMaxClamp > 0 ? d.lodMaxClamp : 32,
      maxAnisotropy: d.maxAnisotropy || 1,
    };
    if (d.compare !== 0) desc.compare = compareString(d.compare) || "always";
    return reg(host.device.createSampler(desc));
  },

  wgpuSamplerSetLabel() {},
  wgpuSamplerRelease(id) { rel(id); },

  wgpuDeviceCreateShaderModule(deviceId, descPtr) {
    const d = readStruct(descPtr, "WGPUShaderModuleDescriptor");
    let code = "";
    let chain = d.nextInChain;
    const wgslType = ev("WGPUSType", "ShaderSourceWGSL", 0);
    let guard = 0;
    while (chain && guard++ < 16) {
      const st = rdU32(chain + 4);
      if (st === wgslType) {
        const src = readStruct(chain, "WGPUShaderSourceWGSL");
        code = svToString(src.code);
        break;
      }
      chain = rdU32(chain);
    }
    const mod = host.device.createShaderModule({ label: svToString(d.label) || undefined, code });
    if (mod.getCompilationInfo) {
      mod.getCompilationInfo().then((info) => {
        for (const m of info.messages) {
          if (m.type === "error") {
            console.error(`[webgpu] WGSL error (${m.lineNum}:${m.linePos}): ${m.message}`);
          }
        }
      }).catch(() => {});
    }
    return reg(mod);
  },

  wgpuShaderModuleGetCompilationInfo(modId, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPUCompilationInfoCallbackInfo");
    let infoPtr = 0;
    if (memMalloc) {
      infoPtr = memMalloc(8) >>> 0;
      if (infoPtr) {
        wrU32(infoPtr, 0);
        wrU32(infoPtr + 4, 0);
      }
    }
    enqueueCallback(CB.COMPILATION_INFO, info.callback, [
      ev("WGPUCompilationInfoRequestStatus", "Success", 1), infoPtr, info.userdata1, info.userdata2,
    ]);
    return BigInt(nextFutureId++);
  },

  wgpuShaderModuleSetLabel() {},
  wgpuShaderModuleRelease(id) { rel(id); },

  wgpuDeviceCreateBindGroupLayout(deviceId, descPtr) {
    return reg(buildBindGroupLayout(host.device, descPtr));
  },

  wgpuBindGroupLayoutSetLabel() {},
  wgpuBindGroupLayoutRelease(id) { rel(id); },

  wgpuDeviceCreateBindGroup(deviceId, descPtr) {
    return reg(buildBindGroup(host.device, descPtr));
  },

  wgpuBindGroupSetLabel() {},
  wgpuBindGroupRelease(id) { rel(id); },

  wgpuDeviceCreatePipelineLayout(deviceId, descPtr) {
    const d = readStruct(descPtr, "WGPUPipelineLayoutDescriptor");
    const layouts = readU32Array(d.bindGroupLayouts, d.bindGroupLayoutCount).map(obj);
    return reg(host.device.createPipelineLayout({
      label: svToString(d.label) || undefined,
      bindGroupLayouts: layouts,
    }));
  },

  wgpuPipelineLayoutSetLabel() {},
  wgpuPipelineLayoutRelease(id) { rel(id); },

  wgpuDeviceCreateRenderPipeline(deviceId, descPtr) {
    try {
      return reg(buildRenderPipeline(host.device, descPtr));
    } catch (e) {
      console.error("[webgpu] createRenderPipeline failed:", e && e.message ? e.message : e);
      return 0;
    }
  },

  wgpuDeviceCreateRenderPipelineAsync(deviceId, descPtr, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPUCreateRenderPipelineAsyncCallbackInfo");
    let pipelineId = 0;
    try {
      pipelineId = reg(buildRenderPipeline(host.device, descPtr));
    } catch (e) {
      console.error("[webgpu] createRenderPipelineAsync failed:", e && e.message ? e.message : e);
    }
    const status = pipelineId
      ? ev("WGPUCreatePipelineAsyncStatus", "Success", 1)
      : ev("WGPUCreatePipelineAsyncStatus", "Error", 3);
    return makeFuture(CB.CREATE_RENDER_PIPELINE_ASYNC, info.callback, info.userdata1, info.userdata2, [
      status, pipelineId, 0, 0, info.userdata1, info.userdata2,
    ]);
  },

  wgpuRenderPipelineGetBindGroupLayout(pipelineId, groupIndex) {
    const p = obj(pipelineId);
    return p ? reg(p.getBindGroupLayout(groupIndex)) : 0;
  },

  wgpuRenderPipelineSetLabel() {},
  wgpuRenderPipelineAddRef() {},
  wgpuRenderPipelineRelease(id) { rel(id); },

  wgpuDeviceCreateComputePipeline(deviceId, descPtr) {
    try {
      return reg(buildComputePipeline(host.device, descPtr));
    } catch (e) {
      console.error("[webgpu] createComputePipeline failed:", e && e.message ? e.message : e);
      return 0;
    }
  },

  wgpuDeviceCreateComputePipelineAsync(deviceId, descPtr, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPUCreateComputePipelineAsyncCallbackInfo");
    let pipelineId = 0;
    try {
      pipelineId = reg(buildComputePipeline(host.device, descPtr));
    } catch (e) {
      console.error("[webgpu] createComputePipelineAsync failed:", e && e.message ? e.message : e);
    }
    const status = pipelineId
      ? ev("WGPUCreatePipelineAsyncStatus", "Success", 1)
      : ev("WGPUCreatePipelineAsyncStatus", "Error", 3);
    return makeFuture(CB.CREATE_COMPUTE_PIPELINE_ASYNC, info.callback, info.userdata1, info.userdata2, [
      status, pipelineId, 0, 0, info.userdata1, info.userdata2,
    ]);
  },

  wgpuComputePipelineGetBindGroupLayout(pipelineId, groupIndex) {
    const p = obj(pipelineId);
    return p ? reg(p.getBindGroupLayout(groupIndex)) : 0;
  },

  wgpuComputePipelineSetLabel() {},
  wgpuComputePipelineRelease(id) { rel(id); },

  wgpuDeviceCreateQuerySet(deviceId, descPtr) {
    const d = readStruct(descPtr, "WGPUQuerySetDescriptor");
    const q = host.device.createQuerySet({
      label: svToString(d.label) || undefined,
      type: queryTypeString(d.type) || "occlusion",
      count: d.count,
    });
    return reg(q, { count: d.count, type: d.type });
  },

  wgpuQuerySetDestroy(querySetId) {
    const e = entry(querySetId);
    if (e && e.obj && e.obj.destroy) { try { e.obj.destroy(); } catch (_) { /* ignore */ } }
  },

  wgpuQuerySetGetCount(querySetId) {
    const e = entry(querySetId);
    return e && e.count ? e.count : 0;
  },

  wgpuQuerySetGetType(querySetId) {
    const e = entry(querySetId);
    return e && e.type ? e.type : 0;
  },

  wgpuQuerySetSetLabel() {},
  wgpuQuerySetRelease(id) { rel(id); },

  wgpuDeviceCreateRenderBundleEncoder() {
    return 0;
  },

  wgpuDeviceCreateCommandEncoder(deviceId, descPtr) {
    let desc;
    if (descPtr) {
      const d = readStruct(descPtr, "WGPUCommandEncoderDescriptor");
      desc = { label: svToString(d.label) || undefined };
    }
    return reg(desc ? host.device.createCommandEncoder(desc) : host.device.createCommandEncoder());
  },

  wgpuCommandEncoderBeginComputePass(encoderId, descPtr) {
    const enc = obj(encoderId);
    let desc;
    if (descPtr) {
      const d = readStruct(descPtr, "WGPUComputePassDescriptor");
      desc = { label: svToString(d.label) || undefined };
    }
    return reg(desc ? enc.beginComputePass(desc) : enc.beginComputePass());
  },

  wgpuCommandEncoderBeginRenderPass(encoderId, descPtr) {
    const enc = obj(encoderId);
    const d = readStruct(descPtr, "WGPURenderPassDescriptor");
    const desc = {
      label: svToString(d.label) || undefined,
      colorAttachments: [],
    };
    const caStride = STRUCTS.WGPURenderPassColorAttachment.size;
    for (let i = 0; i < d.colorAttachmentCount; i++) {
      const ca = readStruct(d.colorAttachments + i * caStride, "WGPURenderPassColorAttachment");
      if (!ca.view) {
        desc.colorAttachments.push(null);
        continue;
      }
      const att = {
        view: obj(ca.view),
        clearValue: { r: ca.clearValue.r, g: ca.clearValue.g, b: ca.clearValue.b, a: ca.clearValue.a },
      };
      if (ca.resolveTarget) att.resolveTarget = obj(ca.resolveTarget);
      if (ca.depthSlice !== 0xFFFFFFFF) att.depthSlice = ca.depthSlice;
      const lo = loadOpString(ca.loadOp);
      if (lo) att.loadOp = lo;
      const so = storeOpString(ca.storeOp);
      if (so) att.storeOp = so;
      desc.colorAttachments.push(att);
    }
    if (d.depthStencilAttachment) {
      const ds = readStruct(d.depthStencilAttachment, "WGPURenderPassDepthStencilAttachment");
      const out = {
        view: obj(ds.view),
        depthClearValue: ds.depthClearValue,
        depthReadOnly: !!ds.depthReadOnly,
        stencilReadOnly: !!ds.stencilReadOnly,
        stencilClearValue: ds.stencilClearValue,
      };
      const dlo = loadOpString(ds.depthLoadOp);
      if (dlo) out.depthLoadOp = dlo;
      const dso = storeOpString(ds.depthStoreOp);
      if (dso) out.depthStoreOp = dso;
      const slo = loadOpString(ds.stencilLoadOp);
      if (slo) out.stencilLoadOp = slo;
      const sso = storeOpString(ds.stencilStoreOp);
      if (sso) out.stencilStoreOp = sso;
      desc.depthStencilAttachment = out;
    }
    if (d.occlusionQuerySet) desc.occlusionQuerySet = obj(d.occlusionQuerySet);
    return reg(enc.beginRenderPass(desc));
  },

  wgpuCommandEncoderCopyBufferToBuffer(encoderId, source, sourceOffset, destination, destinationOffset, size) {
    obj(encoderId).copyBufferToBuffer(obj(source), Number(sourceOffset), obj(destination), Number(destinationOffset), Number(size));
  },

  wgpuCommandEncoderClearBuffer(encoderId, bufferId, offset, size) {
    const enc = obj(encoderId);
    const off = Number(offset);
    const sz = Number(size);
    if (isUndefSize(sz)) enc.clearBuffer(obj(bufferId), off);
    else enc.clearBuffer(obj(bufferId), off, sz);
  },

  wgpuCommandEncoderCopyBufferToTexture(encoderId, srcPtr, dstPtr, extentPtr) {
    const src = readStruct(srcPtr, "WGPUTexelCopyBufferInfo");
    const dst = readStruct(dstPtr, "WGPUTexelCopyTextureInfo");
    const ext = readStruct(extentPtr, "WGPUExtent3D");
    const srcLayout = src.layout;
    const outSrc = { buffer: obj(src.buffer), offset: Number(srcLayout.offset) };
    if (!isUndefSize(srcLayout.bytesPerRow) && srcLayout.bytesPerRow) outSrc.bytesPerRow = srcLayout.bytesPerRow;
    if (!isUndefSize(srcLayout.rowsPerImage) && srcLayout.rowsPerImage) outSrc.rowsPerImage = srcLayout.rowsPerImage;
    obj(encoderId).copyBufferToTexture(
      outSrc,
      {
        texture: obj(dst.texture),
        mipLevel: dst.mipLevel,
        origin: { x: dst.origin.x, y: dst.origin.y, z: dst.origin.z },
        aspect: aspectString(dst.aspect) || "all",
      },
      { width: ext.width, height: ext.height, depthOrArrayLayers: ext.depthOrArrayLayers });
  },

  wgpuCommandEncoderCopyTextureToBuffer(encoderId, srcPtr, dstPtr, extentPtr) {
    const src = readStruct(srcPtr, "WGPUTexelCopyTextureInfo");
    const dst = readStruct(dstPtr, "WGPUTexelCopyBufferInfo");
    const ext = readStruct(extentPtr, "WGPUExtent3D");
    const dstLayout = dst.layout;
    const outDst = { buffer: obj(dst.buffer), offset: Number(dstLayout.offset) };
    if (!isUndefSize(dstLayout.bytesPerRow) && dstLayout.bytesPerRow) outDst.bytesPerRow = dstLayout.bytesPerRow;
    if (!isUndefSize(dstLayout.rowsPerImage) && dstLayout.rowsPerImage) outDst.rowsPerImage = dstLayout.rowsPerImage;
    obj(encoderId).copyTextureToBuffer(
      {
        texture: obj(src.texture),
        mipLevel: src.mipLevel,
        origin: { x: src.origin.x, y: src.origin.y, z: src.origin.z },
        aspect: aspectString(src.aspect) || "all",
      },
      outDst,
      { width: ext.width, height: ext.height, depthOrArrayLayers: ext.depthOrArrayLayers });
  },

  wgpuCommandEncoderCopyTextureToTexture(encoderId, srcPtr, dstPtr, extentPtr) {
    const src = readStruct(srcPtr, "WGPUTexelCopyTextureInfo");
    const dst = readStruct(dstPtr, "WGPUTexelCopyTextureInfo");
    const ext = readStruct(extentPtr, "WGPUExtent3D");
    obj(encoderId).copyTextureToTexture(
      {
        texture: obj(src.texture),
        mipLevel: src.mipLevel,
        origin: { x: src.origin.x, y: src.origin.y, z: src.origin.z },
        aspect: aspectString(src.aspect) || "all",
      },
      {
        texture: obj(dst.texture),
        mipLevel: dst.mipLevel,
        origin: { x: dst.origin.x, y: dst.origin.y, z: dst.origin.z },
        aspect: aspectString(dst.aspect) || "all",
      },
      { width: ext.width, height: ext.height, depthOrArrayLayers: ext.depthOrArrayLayers });
  },

  wgpuCommandEncoderFinish(encoderId, descPtr) {
    const enc = obj(encoderId);
    let desc;
    if (descPtr) {
      const d = readStruct(descPtr, "WGPUCommandBufferDescriptor");
      desc = { label: svToString(d.label) || undefined };
    }
    return reg(desc ? enc.finish(desc) : enc.finish());
  },

  wgpuCommandEncoderResolveQuerySet(encoderId, querySetId, firstQuery, queryCount, destination, destinationOffset) {
    obj(encoderId).resolveQuerySet(obj(querySetId), firstQuery, queryCount, obj(destination), Number(destinationOffset));
  },

  wgpuCommandEncoderSetLabel() {},
  wgpuCommandEncoderInsertDebugMarker() {},
  wgpuCommandEncoderPushDebugGroup() {},
  wgpuCommandEncoderPopDebugGroup() {},
  wgpuCommandEncoderRelease(id) { rel(id); },

  wgpuCommandBufferSetLabel() {},
  wgpuCommandBufferRelease(id) { rel(id); },

  wgpuComputePassEncoderSetPipeline(passId, pipelineId) {
    obj(passId).setPipeline(obj(pipelineId));
  },

  wgpuComputePassEncoderSetBindGroup(passId, groupIndex, groupId, dynamicOffsetCount, offsetsPtr) {
    const pass = obj(passId);
    const offsets = dynamicOffsetCount ? readU32Array(offsetsPtr, dynamicOffsetCount) : undefined;
    pass.setBindGroup(groupIndex, obj(groupId), offsets);
  },

  wgpuComputePassEncoderDispatchWorkgroups(passId, x, y, z) {
    obj(passId).dispatchWorkgroups(x, y, z);
  },

  wgpuComputePassEncoderDispatchWorkgroupsIndirect(passId, bufferId, offset) {
    obj(passId).dispatchWorkgroupsIndirect(obj(bufferId), Number(offset));
  },

  wgpuComputePassEncoderEnd(passId) {
    obj(passId).end();
  },

  wgpuComputePassEncoderSetLabel() {},
  wgpuComputePassEncoderInsertDebugMarker() {},
  wgpuComputePassEncoderPushDebugGroup() {},
  wgpuComputePassEncoderPopDebugGroup() {},
  wgpuComputePassEncoderRelease(id) { rel(id); },

  wgpuRenderPassEncoderSetPipeline(passId, pipelineId) {
    obj(passId).setPipeline(obj(pipelineId));
  },

  wgpuRenderPassEncoderSetBindGroup(passId, groupIndex, groupId, dynamicOffsetCount, offsetsPtr) {
    const pass = obj(passId);
    const offsets = dynamicOffsetCount ? readU32Array(offsetsPtr, dynamicOffsetCount) : undefined;
    pass.setBindGroup(groupIndex, obj(groupId), offsets);
  },

  wgpuRenderPassEncoderSetVertexBuffer(passId, slot, bufferId, offset, size) {
    const pass = obj(passId);
    if (!bufferId) {
      pass.setVertexBuffer(slot, null, 0, 0);
      return;
    }
    const sz = Number(size);
    if (isUndefSize(sz)) pass.setVertexBuffer(slot, obj(bufferId), Number(offset));
    else pass.setVertexBuffer(slot, obj(bufferId), Number(offset), sz);
  },

  wgpuRenderPassEncoderSetIndexBuffer(passId, bufferId, format, offset, size) {
    const pass = obj(passId);
    const sz = Number(size);
    const fmt = indexFormatString(format) || "uint16";
    if (isUndefSize(sz)) pass.setIndexBuffer(obj(bufferId), fmt, Number(offset));
    else pass.setIndexBuffer(obj(bufferId), fmt, Number(offset), sz);
  },

  wgpuRenderPassEncoderDraw(passId, vertexCount, instanceCount, firstVertex, firstInstance) {
    obj(passId).draw(vertexCount, instanceCount, firstVertex, firstInstance);
  },

  wgpuRenderPassEncoderDrawIndexed(passId, indexCount, instanceCount, firstIndex, baseVertex, firstInstance) {
    obj(passId).drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
  },

  wgpuRenderPassEncoderDrawIndirect(passId, bufferId, offset) {
    obj(passId).drawIndirect(obj(bufferId), Number(offset));
  },

  wgpuRenderPassEncoderDrawIndexedIndirect(passId, bufferId, offset) {
    obj(passId).drawIndexedIndirect(obj(bufferId), Number(offset));
  },

  wgpuRenderPassEncoderSetViewport(passId, x, y, width, height, minDepth, maxDepth) {
    obj(passId).setViewport(x, y, width, height, minDepth, maxDepth);
  },

  wgpuRenderPassEncoderSetScissorRect(passId, x, y, width, height) {
    obj(passId).setScissorRect(x, y, width, height);
  },

  wgpuRenderPassEncoderSetStencilReference(passId, reference) {
    obj(passId).setStencilReference(reference);
  },

  wgpuRenderPassEncoderSetBlendConstant(passId, colorPtr) {
    const c = readStruct(colorPtr, "WGPUColor");
    obj(passId).setBlendConstant({ r: c.r, g: c.g, b: c.b, a: c.a });
  },

  wgpuRenderPassEncoderBeginOcclusionQuery(passId, queryIndex) {
    obj(passId).beginOcclusionQuery(queryIndex);
  },

  wgpuRenderPassEncoderEndOcclusionQuery(passId) {
    obj(passId).endOcclusionQuery();
  },

  wgpuRenderPassEncoderEnd(passId) {
    obj(passId).end();
  },

  wgpuRenderPassEncoderSetLabel() {},
  wgpuRenderPassEncoderInsertDebugMarker() {},
  wgpuRenderPassEncoderPushDebugGroup() {},
  wgpuRenderPassEncoderPopDebugGroup() {},
  wgpuRenderPassEncoderRelease(id) { rel(id); },

  wgpuQueueSubmit(queueId, commandCount, commandsPtr) {
    const ids = readU32Array(commandsPtr, commandCount);
    host.queue.submit(ids.map(obj));
  },

  wgpuQueueOnSubmittedWorkDone(queueId, cbInfoPtr) {
    const info = readStruct(cbInfoPtr, "WGPUQueueWorkDoneCallbackInfo");
    return makeFuture(CB.QUEUE_WORK_DONE, info.callback, info.userdata1, info.userdata2, [
      ev("WGPUQueueWorkDoneStatus", "Success", 1), 0, 0, info.userdata1, info.userdata2,
    ]);
  },

  wgpuQueueWriteBuffer(queueId, bufferId, bufferOffset, dataPtr, size) {
    const n = Number(size);
    const copy = copyOutBytes(dataPtr, n);
    host.queue.writeBuffer(obj(bufferId), Number(bufferOffset), copy, 0, n);
  },

  wgpuQueueWriteTexture(queueId, dstPtr, dataPtr, dataSize, layoutPtr, writeSizePtr) {
    const dst = readStruct(dstPtr, "WGPUTexelCopyTextureInfo");
    const layout = readStruct(layoutPtr, "WGPUTexelCopyBufferLayout");
    const ws = readStruct(writeSizePtr, "WGPUExtent3D");
    const data = copyOutBytes(dataPtr, Number(dataSize));
    const dstInfo = {
      texture: obj(dst.texture),
      mipLevel: dst.mipLevel,
      origin: { x: dst.origin.x, y: dst.origin.y, z: dst.origin.z },
      aspect: aspectString(dst.aspect) || "all",
    };
    const layoutInfo = { offset: Number(layout.offset) };
    if (!isUndefSize(layout.bytesPerRow) && layout.bytesPerRow) layoutInfo.bytesPerRow = layout.bytesPerRow;
    if (!isUndefSize(layout.rowsPerImage) && layout.rowsPerImage) layoutInfo.rowsPerImage = layout.rowsPerImage;
    host.queue.writeTexture(dstInfo, data, layoutInfo, {
      width: ws.width, height: ws.height, depthOrArrayLayers: ws.depthOrArrayLayers,
    });
  },

  wgpuQueueSetLabel() {},

  wgpuSurfaceConfigure(surfaceId, configPtr) {
    const c = readStruct(configPtr, "WGPUSurfaceConfiguration");
    dbg("surfaceConfigure", c);
    const fmt = texFormat(c.format) || "bgra8unorm";
    const config = {
      device: obj(c.device) || host.device,
      format: fmt,
      usage: c.usage,
      alphaMode: alphaModeString(c.alphaMode) || "opaque",
      width: c.width,
      height: c.height,
    };
    if (c.viewFormatCount && c.viewFormats) {
      config.viewFormats = readU32Array(c.viewFormats, c.viewFormatCount).map(texFormat).filter(Boolean);
    }
    host.format = fmt;
    host.width = c.width;
    host.height = c.height;
    host.context.configure(config);
    host.configured = true;
  },

  wgpuSurfaceUnconfigure() {
    try { host.context.unconfigure(); } catch (_) { /* ignore */ }
    host.configured = false;
  },

  wgpuSurfaceGetCapabilities(surfaceId, adapterId, capsPtr) {
    dbg("surfaceGetCapabilities");
    writeSurfaceCapabilities(capsPtr);
    return ev("WGPUStatus", "Success", 1);
  },

  wgpuSurfaceGetCurrentTexture(surfaceId, outPtr) {
    const f = fieldMap("WGPUSurfaceTexture");
    try {
      const tex = host.context.getCurrentTexture();
      const id = reg(tex, { width: host.width, height: host.height });
      dbg("getCurrentTexture ok ->", id);
      wrU32(outPtr + f.nextInChain.off, 0);
      wrU32(outPtr + f.texture.off, id);
      wrU32(outPtr + f.status.off, ev("WGPUSurfaceGetCurrentTextureStatus", "SuccessOptimal", 1));
    } catch (e) {
      console.warn("[webgpu] getCurrentTexture failed:", e && e.message ? e.message : e);
      wrU32(outPtr + f.nextInChain.off, 0);
      wrU32(outPtr + f.texture.off, 0);
      wrU32(outPtr + f.status.off, ev("WGPUSurfaceGetCurrentTextureStatus", "Error", 6));
    }
  },

  wgpuSurfacePresent() {
    return ev("WGPUStatus", "Success", 1);
  },

  wgpuSurfaceSetLabel() {},
  wgpuSurfaceRelease(id) { rel(id); },
};

// All WGPU C API imports referenced by bgfx's renderer_webgpu.cpp. Entries
// implemented in webgpu_context_wasi.cpp (waitAny/processEvents/FreeMembers)
// are intentionally absent here: the linker resolves them to the C++ shim.
const WGPU_IMPORT_NAMES = [
  "wgpuCreateInstance", "wgpuGetProcAddress", "wgpuAdapterGetFeatures", "wgpuAdapterGetInfo",
  "wgpuAdapterGetLimits", "wgpuAdapterHasFeature", "wgpuAdapterRequestDevice", "wgpuAdapterRelease",
  "wgpuBindGroupSetLabel", "wgpuBindGroupRelease", "wgpuBindGroupLayoutSetLabel", "wgpuBindGroupLayoutRelease",
  "wgpuBufferDestroy", "wgpuBufferGetConstMappedRange", "wgpuBufferMapAsync", "wgpuBufferSetLabel",
  "wgpuBufferUnmap", "wgpuBufferRelease", "wgpuCommandBufferSetLabel", "wgpuCommandBufferRelease",
  "wgpuCommandEncoderBeginComputePass", "wgpuCommandEncoderBeginRenderPass", "wgpuCommandEncoderClearBuffer",
  "wgpuCommandEncoderCopyBufferToBuffer", "wgpuCommandEncoderCopyBufferToTexture",
  "wgpuCommandEncoderCopyTextureToBuffer", "wgpuCommandEncoderCopyTextureToTexture",
  "wgpuCommandEncoderFinish", "wgpuCommandEncoderInsertDebugMarker", "wgpuCommandEncoderPopDebugGroup",
  "wgpuCommandEncoderPushDebugGroup", "wgpuCommandEncoderResolveQuerySet", "wgpuCommandEncoderSetLabel",
  "wgpuCommandEncoderRelease", "wgpuComputePassEncoderDispatchWorkgroups",
  "wgpuComputePassEncoderDispatchWorkgroupsIndirect", "wgpuComputePassEncoderEnd",
  "wgpuComputePassEncoderInsertDebugMarker", "wgpuComputePassEncoderPopDebugGroup",
  "wgpuComputePassEncoderPushDebugGroup", "wgpuComputePassEncoderSetBindGroup",
  "wgpuComputePassEncoderSetLabel", "wgpuComputePassEncoderSetPipeline", "wgpuComputePassEncoderRelease",
  "wgpuComputePipelineGetBindGroupLayout", "wgpuComputePipelineSetLabel", "wgpuComputePipelineRelease",
  "wgpuDeviceCreateBindGroup", "wgpuDeviceCreateBindGroupLayout", "wgpuDeviceCreateBuffer",
  "wgpuDeviceCreateCommandEncoder", "wgpuDeviceCreateComputePipeline", "wgpuDeviceCreateComputePipelineAsync",
  "wgpuDeviceCreatePipelineLayout", "wgpuDeviceCreateQuerySet", "wgpuDeviceCreateRenderBundleEncoder",
  "wgpuDeviceCreateRenderPipeline", "wgpuDeviceCreateRenderPipelineAsync", "wgpuDeviceCreateSampler",
  "wgpuDeviceCreateShaderModule", "wgpuDeviceCreateTexture", "wgpuDeviceDestroy", "wgpuDeviceGetAdapterInfo",
  "wgpuDeviceGetFeatures", "wgpuDeviceGetLimits", "wgpuDeviceGetLostFuture", "wgpuDeviceGetQueue",
  "wgpuDeviceHasFeature", "wgpuDevicePopErrorScope", "wgpuDevicePushErrorScope", "wgpuDeviceSetLabel",
  "wgpuDeviceRelease", "wgpuInstanceCreateSurface", "wgpuInstanceGetWGSLLanguageFeatures",
  "wgpuInstanceHasWGSLLanguageFeature", "wgpuInstanceRequestAdapter", "wgpuInstanceRelease",
  "wgpuPipelineLayoutSetLabel", "wgpuPipelineLayoutRelease", "wgpuQuerySetDestroy", "wgpuQuerySetGetCount",
  "wgpuQuerySetGetType", "wgpuQuerySetSetLabel", "wgpuQuerySetRelease", "wgpuQueueOnSubmittedWorkDone",
  "wgpuQueueSetLabel", "wgpuQueueSubmit", "wgpuQueueWriteBuffer", "wgpuQueueWriteTexture", "wgpuQueueRelease",
  "wgpuRenderPassEncoderBeginOcclusionQuery", "wgpuRenderPassEncoderDraw", "wgpuRenderPassEncoderDrawIndexed",
  "wgpuRenderPassEncoderDrawIndexedIndirect", "wgpuRenderPassEncoderDrawIndirect", "wgpuRenderPassEncoderEnd",
  "wgpuRenderPassEncoderEndOcclusionQuery", "wgpuRenderPassEncoderInsertDebugMarker",
  "wgpuRenderPassEncoderPopDebugGroup", "wgpuRenderPassEncoderPushDebugGroup",
  "wgpuRenderPassEncoderSetBindGroup", "wgpuRenderPassEncoderSetBlendConstant",
  "wgpuRenderPassEncoderSetIndexBuffer", "wgpuRenderPassEncoderSetLabel",
  "wgpuRenderPassEncoderSetPipeline", "wgpuRenderPassEncoderSetScissorRect",
  "wgpuRenderPassEncoderSetStencilReference", "wgpuRenderPassEncoderSetVertexBuffer",
  "wgpuRenderPassEncoderSetViewport", "wgpuRenderPassEncoderRelease",
  "wgpuRenderPipelineGetBindGroupLayout", "wgpuRenderPipelineSetLabel", "wgpuRenderPipelineAddRef",
  "wgpuRenderPipelineRelease", "wgpuSamplerSetLabel", "wgpuSamplerRelease",
  "wgpuShaderModuleGetCompilationInfo", "wgpuShaderModuleSetLabel", "wgpuShaderModuleRelease",
  "wgpuSurfaceConfigure", "wgpuSurfaceGetCapabilities", "wgpuSurfaceGetCurrentTexture",
  "wgpuSurfacePresent", "wgpuSurfaceSetLabel", "wgpuSurfaceUnconfigure", "wgpuSurfaceRelease",
  "wgpuTextureCreateView", "wgpuTextureDestroy", "wgpuTextureGetHeight", "wgpuTextureGetWidth",
  "wgpuTextureSetLabel", "wgpuTextureRelease", "wgpuTextureViewSetLabel", "wgpuTextureViewRelease",
];

function buildImports(available) {
  const imports = {};
  const stub = () => 0;
  for (const name of WGPU_IMPORT_NAMES) {
    const fn = available ? handlers[name] : undefined;
    if (available && !fn) {
      imports[name] = () => {
        console.warn(`[webgpu] unhandled WGPU call: ${name}`);
        return 0;
      };
    } else if (available) {
      imports[name] = (...args) => {
        dbg("call", name);
        return fn(...args);
      };
    } else {
      imports[name] = stub;
    }
  }
  imports.three_wgpu_create_canvas_surface = available ? () => surfaceHandle() : stub;
  imports.three_wgpu_available = () => (host ? 1 : 0);
  imports.three_wgpu_process_events = available ? () => { hostProcessEvents(); } : () => {};
  imports.three_wgpu_wait_any = available ? (inst, count, ptr, timeout) => hostWaitAny(inst, count, ptr, timeout) : stub;
  imports.three_wgpu_take_callback = available ? (scratchPtr) => hostTakeCallback(scratchPtr) : stub;
  imports.three_wgpu_free_members = available ? (kind, ptr) => { hostFreeMembers(kind, ptr); } : () => {};
  return imports;
}

/**
 * Create the WebGPU host runtime before the Cangjie module is instantiated.
 *
 * Returns null when WebGPU is unavailable (no navigator.gpu / no adapter /
 * device creation failed), so the caller can fall back to the WebGL bridge.
 */
async function createWebgpuRuntime(options) {
  const opts = options || {};
  const canvas = opts.canvas || (typeof document !== "undefined" ? document.createElement("canvas") : null);
  if (!canvas) return null;
  const width = Math.max(1, Number(opts.width) || canvas.width || 640);
  const height = Math.max(1, Number(opts.height) || canvas.height || 360);
  canvas.width = width;
  canvas.height = height;

  DEBUG = !!opts.debug || (typeof location !== "undefined" && new URLSearchParams(location.search).has("webgpuDebug"));

  let state = null;
  if (typeof navigator !== "undefined" && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (adapter) {
        const supported = new Set(adapter.features);
        // timestamp-query is intentionally left disabled: bgfx's GPU timer
        // resolves query results through synchronous readback, which is not
        // available on the browser main thread.
        const wanted = Object.values(FEATURE_STRINGS).filter(
          (f) => f !== "timestamp-query" && supported.has(f));
        const limits = {};
        const adapterLimits = adapter.limits;
        for (const name of Object.keys(fieldMap("WGPULimits"))) {
          if (name === "nextInChain") continue;
          const v = adapterLimits[name];
          if (v !== undefined) limits[name] = v;
        }
        let device = null;
        try {
          device = await adapter.requestDevice({ requiredFeatures: wanted, requiredLimits: limits });
        } catch (error) {
          console.warn("[webgpu] requestDevice with adapter limits failed, retrying with defaults:",
            error && error.message ? error.message : error);
          device = await adapter.requestDevice({ requiredFeatures: wanted });
        }
        const context = canvas.getContext("webgpu");
        dbg("adapter features:", [...supported].join(","), "device features:", [...device.features].join(","), "context:", !!context);
        if (device && context) {
          state = {
            adapter,
            device,
            queue: device.queue,
            context,
            canvas,
            format: "bgra8unorm",
            width,
            height,
            features: new Set(device.features),
            limits,
            adapterInfo: adapter.info || {},
            configured: false,
            lostHooked: false,
            errorHooked: false,
          };
        }
      }
    } catch (error) {
      console.warn("[webgpu] initialization failed, falling back to WebGL:",
        error && error.message ? error.message : error);
    }
  }

  host = state;
  return {
    canvas,
    imports: buildImports(!!state),
    bindMemory,
    available: !!state,
    device: state ? state.device : null,
  };
}

export { createWebgpuRuntime };
