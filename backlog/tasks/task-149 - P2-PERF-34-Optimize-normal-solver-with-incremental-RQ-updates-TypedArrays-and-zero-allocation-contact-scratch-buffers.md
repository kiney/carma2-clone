---
id: TASK-149
title: >-
  [P2] PERF-34: Optimize normal-solver with incremental RQ updates, TypedArrays,
  and zero-allocation contact scratch buffers
status: backlog
assignee: []
created_date: '2026-12-06 23:46'
updated_date: '2026-12-11 21:16'
labels:
  - PERF-34
  - priority-2
  - perf-phase-2
  - topic-performance
  - topic-physics
dependencies: []
references:
  - src/physics/normal-solver.ts
  - src/physics/contact.ts
  - tests/runaway-contact-regression.test.mjs
  - tests/shallow-seam-contact.test.mjs
  - tests/contact.test.mjs
  - tests/deferred-friction.test.mjs
priority: high
ordinal: 2007
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Large contact/joint islands (multi-car crashes, pileups, resting vehicle stacks) trigger severe solver spikes and heavy per-contact GC churn:

1. O(M * K^3) full Givens RQ refactorization & O(N^3) duplicate scan in src/physics/normal-solver.ts:
   - In solveDistinctNormalConstraints() (L177-275), on EVERY active-set transition (up to MAX_TRANSITIONS = 50, L25), factorRQ() (L34-70, called at L181) constructs and factors the ENTIRE k x k active submatrix from scratch using O(k^3) Givens rotations with Math.hypot (L45) and allocates 3 full k x k 2D JS arrays (submatrix, lower, orthogonal).
   - Cycle detection calls activeKey(active.filter(...)) (L180, L208, L239, L270) allocating sorted comma-joined strings inside .find() loops (O(M^2 log M) string allocations per transition).
   - solveNormalConstraints() (L285-322) groups identical unilateral rows in O(N^3) time (L302-320): for every row i, it scans all existing groups; because almost all resting contacts share rhs === NORMAL_BIAS (0.01), the inner loop scans j = 0..N-1 for every pair. Input finiteness validation is also run TWICE (L294-298 and again at L101-105).

2. Per-contact Vector3 allocation churn & duplicate symmetric coupling math in src/physics/contact.ts:
   - contact.ts:660 computes rows.map((a) => rows.map((b) => coupling(a, b))) over all N^2 entries instead of exploiting symmetry K[i][j] === K[j][i] (half the dot products).
   - Across resolveContacts(), restingRhs(), row(), DeferredContactFriction.flush(), and resolveFriction() (L173-648), each contact allocates ~25-35 short-lived THREE.Vector3 instances, driving continuous minor GC pauses on busy frames.

Scope and constraints:
- MUST preserve exact native-informed C2 normal-solver semantics (HW 0x4c3900): DEPENDENCE_RATIO = 100000, protected bilateral prefix, last-Q-row dependence removal order, failure reasons (dependent-prefix, unresponsive-row, nonfinite, physical-residual, iteration-overflow), exact duplicate unilateral load sharing, and double precision.
- Do NOT introduce compliance/regularization, velocity clamps, or energy clamps. All frozen runaway-contact and shallow-seam regressions must pass unchanged.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 solveDistinctNormalConstraints uses flat Float64Array storage, incremental O(K^2) Givens RQ updates (or verified equivalent fast factorization), and non-string visited-set keys (e.g., BigInt bitmask).
- [ ] #2 solveNormalConstraints avoids O(N^3) duplicate scans on resting contacts via bucketing/hashing and validates input finiteness once.
- [ ] #3 src/physics/contact.ts exploits coupling symmetry (where verified symmetric) and eliminates hot-loop Vector3 scratch allocations without aliasing stored impacts or deferred friction rows.
- [ ] #4 All frozen runaway-contact, shallow-seam, world-joint-phase, contact, and deferred-friction tests, plus full npm test and npm run build pass with numerically matching results.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read src/physics/normal-solver.ts, src/physics/contact.ts, tests/runaway-contact-regression.test.mjs, tests/shallow-seam-contact.test.mjs, tests/contact.test.mjs, and tests/deferred-friction.test.mjs.
2. Optimize src/physics/normal-solver.ts:
   - Replace number[][] 2D arrays with flat row-major Float64Array buffers (lower, orthogonal, matrix) to eliminate nested heap allocations and improve cache locality.
   - Replace O(K^3) full factorRQ() per transition with incremental Givens RQ updates:
     * Row/column append (activating 1 constraint): extend lower & orthogonal by 1 row/column and apply O(K^2) right Givens rotations to zero the new superdiagonal entries.
     * Row/column deletion (removing 1 constraint at position p): remove row/column p and apply O(K^2) Givens rotations to restore lower-triangular form.
     * Verify numerical equivalence (within double precision tolerance) against full factorRQ on all edge cases, including nearly-dependent rows (DEPENDENCE_RATIO = 1e5) and protected bilateral prefixes. Keep a direct comparison unit test against the reference full factorRQ!
   - Replace string activeKey() allocations with a BigInt bitmask (since active row indices are small integers, e.g., 1n << BigInt(row)) or sorted hash key, avoiding array.filter().sort().join(",") inside inner loops.
   - Speed up solveNormalConstraints() duplicate-row grouping: compute a fast bucket hash from (rhs[i], matrix[i][i], rowSum) before performing exact row/column comparison, turning O(N^3) on resting contacts into O(N) in the common distinct case while retaining exact bit-identical grouping. Remove the redundant second finiteness scan.
3. Optimize src/physics/contact.ts:
   - Exploit symmetry in coupling matrix construction (L660): compute upper triangle (j >= i) and mirror K[j][i] = K[i][j] (verify whether coupling(a, b) is strictly symmetric for all body types including unilateral/bilateral rows first!).
   - Replace temporary THREE.Vector3 allocations in row(), restingRhs(), frictionGeometry(), and resolveFriction() with reusable module-level scratch Vector3s (carefully ensuring no returned ContactImpact or stored DeferredContactFriction record aliases a scratch vector).
4. Validate against ALL frozen and existing solver/contact tests:
   - node --import tsx tests/runaway-contact-regression.test.mjs
   - node --import tsx tests/shallow-seam-contact.test.mjs
   - node --import tsx tests/world-joint-phase-admission.test.mjs
   - node --import tsx tests/contact.test.mjs
   - node --import tsx tests/deferred-friction.test.mjs
   - Add a micro-benchmark/unit test with 40-60 coupled contacts verifying identical impulses and lower solve time.
   - Run full npm test and npm run build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-11. Select only on evidence of costly matrix sizes and active-set transitions. Record group dimensions, retries and factorization time. Many small solves can instead indicate repeated local refresh work under PERF-41. Preserve dependence handling and the frozen contact regressions.
<!-- SECTION:NOTES:END -->
