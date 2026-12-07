---
id: TASK-142
title: >-
  [P1] PERF-27: Eliminate 5-second PlaytestCapture keyframe spikes and Old-Space
  GC pressure
status: done
assignee: []
created_date: '2026-12-06 23:44'
updated_date: '2026-12-07 00:02'
labels:
  - PERF-27
  - priority-1
  - perf-phase-1
  - topic-performance
  - topic-quality
dependencies: []
references:
  - src/bug-capture/runtime.ts
  - src/bug-capture/ring.ts
  - src/bug-capture/format.ts
  - docs/bug-captures.md
  - tests/bug-capture-runtime.test.mjs
  - tests/bug-capture-ring.test.mjs
  - tests/bug-capture-cli.test.mjs
priority: high
ordinal: 1201
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
PlaytestCapture runs automatically on every build with a 180-second / 512 MiB rolling history. Currently it causes periodic 5-second FPS spikes inside physics ticks and sustained V8 Old-Space GC pressure:

1. Periodic 5-second keyframe stall in src/bug-capture/runtime.ts:
   - startStep() (L523-533) checks (this.timeMs - this.lastKeyframe >= 5000) and synchronously calls keyframe(sim, bodies) (L634-731) in the middle of VehicleSimulation.step().
   - keyframe() builds nested JS objects/arrays for up to 128 bodies (up to 16,384 vertices, 16,384 faces, 32,768 edges, 65,536 indices) and passes them to json() (L270-329).
   - json() recursively traverses up to 160,000 nodes calling Object.getOwnPropertyDescriptor(v, String(i)) for EVERY array index (L294-298) and every object key (L307), then executes JSON.stringify (up to 2 MiB), TextEncoder.encode (up to 4 MiB), and ring.push() (full copy).
   - endFrame() (L490-499) runs the same json() descriptor walker every 5000 ms for context snapshots (and main.ts:410 calls document.querySelector inside readContext()).

2. Continuous Old-Space heap churn in src/bug-capture/ring.ts and runtime.ts:
   - ring.push() (ring.ts L169-175) allocates a fresh new Uint8Array(bytes) and a fresh record wrapper object on every endFrame(), startStep(), finishStep(), contacts() (twice per solve), and joints() (~150-300+ allocations/sec).
   - Every binary record call also allocates temporary JS arrays via .set([...]) (runtime.ts L384-442, L473-489, L556-631).
   - Because records stay alive for 180 seconds (up to 262,144 entries / 248 MiB), all these small objects promote to V8 Old Space and lengthen major GC mark-sweep pauses.
   - On export, createCaptureBlob() (src/bug-capture/format.ts L107-147) allocates one ArrayBuffer + DataView per record (up to 262,144 allocations).

Scope and constraints:
- Preserve the automatic 3-minute rolling capture, 512 MiB memory budget, window.carma.bugCapture.status, exportBlob(), and full .c2bug decode compatibility (see docs/bug-captures.md and tools/decode-bug-capture.mjs if present).
- Do NOT disable automatic bug capture by default and do NOT break untrusted-provider safety checks on external diagnostic context objects.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Internal keyframe recording no longer invokes Object.getOwnPropertyDescriptor per array element on engine-generated hull arrays; strict validation remains active for untrusted/external diagnostic context and event payloads.
- [x] #2 Unchanged body hulls are not redundantly JSON-serialized in full every 5 seconds inside a single physics tick while preserving complete geometry availability for any exported 3-minute capture.
- [x] #3 CaptureRing stores record payloads in pooled/slab byte buffers with typed-array metadata instead of allocating a new Uint8Array + object wrapper per push, and runtime binary writers avoid temporary .set([...]) arrays.
- [x] #4 Existing bug capture tests (npm run test:bug-capture, tests/bug-capture-*.test.mjs) and new regression tests covering rolling-window keyframe availability and reduced per-keyframe CPU time pass without regressions; npm run build passes.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Inspect src/bug-capture/runtime.ts, ring.ts, format.ts, and all tests/bug-capture-*.test.mjs plus docs/bug-captures.md to understand the exact .c2bug binary format and decoder expectations.
2. Eliminate the Object.getOwnPropertyDescriptor traversal on trusted engine-constructed keyframe payloads:
   - Keep the strict descriptor/getter/cycle validator in json() ONLY for untrusted/custom readContext() or external event() inputs (kind 4 / kind 5).
   - For internal geometry keyframes (kind 3 / keyframe()), either encode trusted internal structures directly without descriptor checks OR emit a compact binary/delta geometry record (keeping format version/decoder compatibility).
3. Avoid redundant full-hull re-serialization every 5 seconds:
   - Track per-body hull identity/revision (e.g., WeakMap<RigidBody, { revision, hullRefs }>) and only emit hull geometry for bodies that were added or structurally modified since the last keyframe (while ensuring a rolling window always retains at least one base definition for every currently active body within the 180s ring, e.g., re-emitting stale definitions lazily when their ring entry ages out rather than dumping all 128 bodies in one tick).
   - Cache static DOM/build info outside main.ts readContext() so it does not run querySelector every 5s.
4. Eliminate per-record small Uint8Array and JS object allocation in CaptureRing (src/bug-capture/ring.ts):
   - Replace per-record new Uint8Array(bytes) + wrapper objects with a circular slab/chunk byte buffer (e.g., fixed-size 1-4 MiB ArrayBuffer slabs) plus parallel typed arrays (Float64Array times, Uint8Array kinds, Uint32Array slabIndex/offset/length) indexed by head/tail ring pointers.
   - In runtime.ts state()/endFrame()/contacts()/joints(), write directly into reusable Float64Array/Int32Array/Uint8Array scratch views using scalar indexed writes (view[0] = ...; view[1] = ...) instead of view.set([...]).
5. Optimize createCaptureBlob() in src/bug-capture/format.ts to reuse a single header scratch buffer or batch record headers into contiguous chunks instead of allocating 262k individual ArrayBuffers.
6. Verify with npm run test:bug-capture, npm test, npm run build, and a short benchmark comparing keyframe CPU time and allocation rate before vs. after.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented PERF-27: pooled 1 MiB slab byte storage + typed-array metadata + zero-copy exportSnapshot() in BoundedCaptureRing; contiguous record-header buffer in createCaptureBlob(); direct trusted JSON encoding for internal keyframes (skipping Object.getOwnPropertyDescriptor walk while retaining strict validation on external context/event providers); incremental & rolling-window-safe keyframe emission (zero redundant 5s dumps for unchanged hulls, staggered refresh before 180s eviction); scalar scratch writes without temporary .set([...]) arrays; cached build script URL in main.ts. Validated with bug-capture unit tests, full npm test (3803 pass, 0 fail, 1 skip), npm run build, and Chromium tests/browser-bug-capture.mjs (PASS).
<!-- SECTION:NOTES:END -->
