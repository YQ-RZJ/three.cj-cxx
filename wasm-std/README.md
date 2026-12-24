# WASI std shims

This directory owns the std packages that the cjcj `wasm32-wasi` distribution
does not provide. It is intentionally kept next to the native WASI dependencies
in `three.cj-cxx-hub`.

## Layout

```text
wasm-std/
├── three_regex.cpp                         # C ABI backed by std::regex
└── std/
    ├── net/net.cj                          # compile-only socket stubs
    ├── regex/regex.cj                      # Cangjie binding to three_regex.cpp
    └── collection/concurrent/concurrent.cj # mutex-backed compatibility types
```

## Capability boundaries

- `std.regex` is a real implementation. It is the only package here that
  provides browser-runtime behaviour through a native WASI C++ bridge.
- `std.net` is not a TCP/UDP implementation. Browser WASI has no raw socket
  capability; DNS, TCP server, TCP client and UDP operations throw
  `SocketException`. Browser networking must use `../webnet/webnet.js` and, for
  realtime traffic, a WebSocket/WebRTC adapter in the engine network layer.
- `std.collection.concurrent` is a mutex-backed compatibility implementation.
  It preserves the API and is safe for the single-thread WASI runtime, but it
  does not create cross-thread concurrency where the WASI runtime has no
  threads.

## Build

From `three.cj-cxx-hub`:

```bash
python .github/scripts/std_wasi_build.py
```

The command writes `libstd.*.a`, `libthree_regex.a` and the corresponding
`.cjo` files into this repository's `dist/`. A published or synchronized copy
is placed in `three.cj/libs-wasm/` for engine compilation; there is no
engine-side std build entry point.
