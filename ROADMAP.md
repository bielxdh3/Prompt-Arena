# Prompt Arena roadmap

This document is the current product truth. Implementation and acceptance are tracked separately: code existing in `main` does not automatically mean a feature has passed its full native/user acceptance criteria.

Current canonical version: **0.1.4 beta**.

## Product invariants

- Local-first, single-user desktop product.
- Windows and Linux are supported targets; macOS is out of scope.
- No required Prompt Arena cloud account or hosted inference service.
- External providers are optional BYOK paths with explicit network/cost boundaries.
- Benchmark versions, profile revisions, run evidence, evaluations, ratings, and exported evidence must remain auditable.
- Imported prompts and model outputs are untrusted content.
- Docker-required execution must never silently fall back to the host.
- Missing telemetry is reported as unavailable, not fabricated as zero.

## Next product direction — local model experimentation

**Proposed scope:** evolve Prompt Arena into a local LLM experimentation workstation, optimized for models below 100 billion total parameters that can realistically run on consumer hardware. Report total and active parameters separately for MoE models and any separately stored learned tables. This is a focus, not a promise that every model below 100B fits every machine. Optional BYOK remains a clearly separate reference path; no cloud inference, account or paid API should be necessary for the core workflow.

The aim is an LM Studio-style model library and side-by-side workspace coupled with reproducible evaluation, not another proprietary benchmark or inference engine. Reuse maintained open-source components rather than spending development effort rebuilding them. The existing release and acceptance ledger below remain valid; the direction here is proposed work, not a statement of shipped features.

### 1. Local model and runtime laboratory

- Discover already-installed models and download compatible artifacts directly from Hugging Face with explicit user consent, revision selection, disk-space estimation, progress, cancellation/resume, integrity checks where published, and license visibility. Support model variants, external embeddings, projectors and draft models without assuming that every file is interchangeable.
- Compare two models or two configurations of the same model in a split-pane chat/terminal workspace. Display streamed reasoning and answer text, tool calls, per-side status, actual context and progress. Support simultaneous inference only when the active runtime and available memory allow it; sequential comparison must be a first-class mode with identical inputs and independent sessions. Preserve an explicitly blind workflow without premature identity or performance disclosure.
- Prefer existing inference engines through documented, typed adapters: retain Ollama, LM Studio and llama.cpp as applicable, evaluate additional local engines on real hardware (e.g. KVMem/PolyStrata and Strata), and expose an explicit compatible local endpoint option. Do not build a new inference engine. Discover what a particular engine, version, architecture and hardware combination supports before enabling controls.
- Expose effective weight quantization, KV key/value precision, context length, output cap, reasoning effort, temperature, top-p, top-k, min-p, seed, MTP/draft settings, GPU/CPU/SSD placement, batch/prefill settings and image input where supported. Requested and actually applied settings must be recorded separately; unsupported controls are disabled or rejected rather than silently ignored. Model-specific context sizes (e.g. 192K or larger) must be possible without removing resource safeguards indiscriminately.

### 2. Minimal, reusable agent harness

- Prefer the [Pi agent toolkit](https://github.com/earendil-works/pi) (MIT), via its version-pinned SDK or bounded RPC process, or reusable components if those interfaces do not fit. First assess the actual dependency, license, packaging footprint and Windows/Linux compatibility. Preserve upstream notices and avoid a bespoke general-purpose agent loop unless a documented gap requires it.
- Establish a fixed, minimal system prompt, toolset and tool schemas for each comparative agentic track. Use equivalent workspace access, task prompts, token/time limits, tool results and compaction policy; record exact harness version, prompt, tool definitions and all effective settings. Measure harness overhead rather than assume zero bias.
- Keep direct generation (no agent) and tool-enabled tasks distinct. Honor each external benchmark's official harness/protocol for comparable scores; Pi-based alternative-harness measurements must be labelled separately.
- Execute agents and untrusted generated code only in scoped, isolated workspaces/environments with bounded file, process and network access; do not expose host credentials, arbitrary host shell access or test answers. The application must retain ownership of cancellation, persistence and trust boundaries.

### 3. Benchmarks: integrate before inventing

Prioritize existing, independently comparable, machine-graded suites. Pin upstream dataset revision, exact task IDs, evaluator, prompt template, language, scoring rules, sampling, output budget and harness. Audit the licenses of benchmark code **and** datasets individually; download on demand rather than redistributing restricted problem content. Preserve existing bundled packs and evaluate their methodology before using them as authoritative comparisons.

- **Direct coding:** integrate [LiveCodeBench](https://github.com/LiveCodeBench/LiveCodeBench) code generation and its official verifier. A fixed small subset can be useful for quick screening, but must be named and scored as a subset, never represented as the full upstream leaderboard.
- **Agentic coding and automation:** assess suitable public, executable subsets of [Terminal-Bench](https://www.tbench.ai/) or repository-based tasks with deterministic tests. Investigate AutomationBench availability, licensing and reproducibility; prioritize it as an optional deeper capability track only if a usable protocol and task data are available. Do not equate algorithmic problem solving with modifying a real repository.
- **Existing internal tests:** evaluate reusing Executor V2 and current official packs as short sanity checks or custom tracks, not as substitutes for externally validated scores.
- Use the [OpenEvals Local LLM Leaderboard](https://huggingface.co/spaces/OpenEvals/local-llm-leaderboard) as a reference for local-model comparisons, not as interchangeable ground truth. Only compare matching task versions, harnesses, budgets and configurations; distinguish BF16, FP8 and quantized runs.

| Run mode | Target end-to-end time | Purpose |
|---|---|---|
| Quick comparison | At most 20 minutes per model/profile | Screening on a fixed, calibrated subset of tasks (or a lightweight existing suite) |
| Deep comparison | At most 12 hours total for two profiles (approximately 6 hours each when run sequentially) | Higher-confidence, broader coding and bounded agentic evaluation |
| Full upstream suite | Explicit opt-in, estimate shown before execution | Research/reproduction; outside the normal budget if required |

These are product targets to validate, not measured guarantees. At 50 generated tokens/s, 20 minutes allow at most 60,000 generated tokens before loading, prefill, tools and verification; six hours allow at most 1.08 million. Large reasoning traces can exhaust these budgets quickly. Calibrate task selection on representative local hardware and multiple model families; publish fixed subsets, difficulty mix, seeds and limits before comparisons. Report attempted/completed/timeout/failed cases, scores and uncertainty; do not rank cherry-picked completed tasks as if they were a full run. Persist each task outcome atomically and resume only unfinished work after interruption, with explicit labels for retries. Estimate duration using measured output lengths and throughput, not nominal context alone.

### 4. Performance and evidence

Keep quality scores distinct from performance. Reuse the Performance Lab, immutable profiles, run history and reproduction bundles to capture model revision/artifact hashes, engine/harness versions, quantization, KV settings, context configured and actually used, cached/uncached input, output/reasoning tokens, prefill and decode TPS, TTFT, end-to-end time, timeouts, RAM/VRAM, GPU utilization and power when available. Distinguish cold/warm cache and single/parallel sessions; separate model/harness/evaluator failures from infrastructure errors. Store enough evidence to reproduce a result without retaining unnecessary sensitive material. Use measured provenance or an explicit unavailable state, never invented telemetry.

### 5. First implementation milestone

Aim for a usable beta slice within roughly two weeks, subject to repository and runtime acceptance rather than a guaranteed release date. Prioritize vertical end-to-end success over a full rewrite:

1. Validate one real local reasoning-model run, preserve the immutable evidence flow, and replace the current fixed 32,768-token limits with capability- and resource-aware bounds in both Rust and TypeScript. Support reasoning and final answer accounting.
2. Implement a first additional runtime adapter or compatible local endpoint with negotiated capabilities; demonstrate a two-profile comparison (sequential first) and measured prefill/decode for Qwen and Muse Glimmer.
3. Integrate one pinned public coding evaluator and quick subset; prove isolated execution, cancellation and interruption/resume without rerunning completed tasks. Calibrate the 20-minute target and label the subset correctly.
4. Prototype Pi integration for bounded repository tasks, pinning its prompts/tools/version and preserving the Rust trust boundary. Add deeper benchmark tracks, advanced model downloads, further runtimes and parameter coverage incrementally.
5. Verify the installed Windows path and Linux portable path as applicable; keep existing acceptance, test and packaging gates open until evidence exists. Avoid expanding the release scope to every feature listed above before the first useful comparison works.

Current constraints to address: the existing worker handles one bounded generation per process; agent loops require a separate controlled lifecycle rather than unrestricted shell access. The current evaluator supports a narrow fixed Python function contract, not arbitrary general code evaluation. Runtime discovery covers Ollama, LM Studio and llama.cpp, context overrides are Ollama-only, and the current UI/backend profile caps are 32,768. See [architecture](docs/ARCHITECTURE.md), [delivery matrix](docs/DELIVERY_MATRIX.md), [runtime contract](src-tauri/src/runtime.rs) and [run-plan validation](src/run-plan.ts). Existing beta acceptance gaps, provider safeguards and release gates remain in force.

## Phase state

| Phase | Implementation | Native / release acceptance | State |
|---|---|---|---|
| P0 Foundation & trust boundary | Complete | Automated boundary validation established | **COMPLETE** |
| P1 Core multi-model Arena | Core flow, persistence, blind evaluation, result/export paths implemented; pre-reveal live telemetry is aggregate-only and blind response order changes per presentation | Full installed 2–3 competitor flow, live streaming/recovery and reopen/export evidence still incomplete | **IN PROGRESS** |
| P2 Verification, packs & statistics | Official packs, verifier policies, deterministic materialization, repetition statistics, two fixed Docker text contracts, and one fixed Python function contract implemented | The earlier pinned-image smoke report is not bound to this candidate SHA; the local Docker daemon is unavailable, so live pinned-image execution remains unverified for this tree. Installed-app execution and user-triggered verifier cancellation also remain unproven. The Python challenge is limited to one allowlisted function and AST subset, not general code execution. | **IN PROGRESS** |
| P3 Full Model Library | Ollama, LM Studio and llama.cpp/GGUF discovery/profile boundaries implemented; managed operations exist | llama.cpp live smoke and full native manage/download/import/removal matrix remain | **IN PROGRESS** |
| P4 Advanced Arena | comparison, rating, single-model, robustness and repro feature slices integrated | deeper acceptance/statistical completeness remains | **IN PROGRESS** |
| P5 External BYOK | provider/cost/credential/network boundaries and adapters integrated | broader real-provider acceptance and publication security review remain | **IN PROGRESS** |
| P6 Product polish | responsive UI, i18n, accessibility controls, themes, motion, keyboard-focusable scroll tables, and human-readable IDs | physical changed-DPI check, rendered native-screen-reader review and final accessibility closeout remain | **IN PROGRESS** |
| P7 Packaging & release | Windows MSI/NSIS and Linux DEB/AppImage pipelines exist; a clean Windows MSI lifecycle passed in prior QA | latest PR-candidate MSI smoke timed out during install after 600 seconds without a diagnostic identifying the cause; NSIS smoke was not reached; signed production distribution is not guaranteed | **IN PROGRESS** |

## Open feature acceptance issues

### #36 — Single-model benchmark

Implemented in `main`: single-case execution, suite execution, immutable benchmark/performance records and UI surfaces. This branch bounds output-token and context-window profile controls to 32,768 and carries them into the run plan; the context-window override is accepted only by Ollama. Discovered profiles also retain provider model digests and content hashes when supplied.

Remaining acceptance:
- prove successful user-visible generation through the current real runtime contract;
- verify partial-failure summaries against real installed-app execution;
- verify installed-app end-to-end benchmark flow with real models.

### #37 — Performance Lab

Implemented: runtime token counts, wall-clock/load/generation time, streamed first-visible-text TTFT, and derived generation throughput. Prompt/prefill tokens per second is derived only when the runtime reports both prompt-token count and prompt-evaluation duration. Local host-wide CPU counters and physical RAM snapshots are sampled during generation at a one-second target interval. Records retain the bounded raw series (up to 8,192 points with an explicit truncation flag), exact CPU counter strings, source, scope, sampling and aggregation methods, sample/interval counts, and aggregate values. CPU utilization is weighted by counter deltas; RAM mean and peak describe sampled host physical memory, not the model process. Provenance and unavailable states are explicit.

Remaining:
- thinking/reasoning time, VRAM, GPU utilization, and energy/power where trustworthy;
- model-process resource attribution, cold/warm sampling policy, and native charts/history acceptance.

### #38 — Historical regression

Implemented in this branch: immutable comparisons can use saved single-model records or Arena summaries; comparisons label source kind, changed conditions, absolute/percentage deltas, and can export the derived result with source IDs and content hashes. Blind Arena sources remain unavailable to comparison until locked evaluation records cover each completed source attempt; legacy summaries without a blind marker use the same fail-closed check. Repeated single-model runs use Bonferroni-adjusted Welch intervals for continuous metrics and conservative Bonferroni-combined Wilson intervals for binary quality, targeting at least 95% family-wise coverage across the seven reported metrics. They require at least five samples per group, reject overlapping or inconsistent samples, and report missing control dimensions and profile-group differences. Legacy saved pointwise records remain readable with their original method labels.

Remaining:
- calibrated hardware/runtime comparability and stronger baseline-management UX;
- native desktop acceptance for the full history, repeated-comparison, and export flow.

### #39 — Persistent ratings

Implemented in this branch: deterministic global and taxonomy-specific Elo v1 and regularized Bradley–Terry v1 snapshots from eligible immutable Arena outcomes. New Arena summaries retain a blind marker and task category only when it matches the stored benchmark's category tree; blind and legacy-unknown summaries enter ratings only after locked evaluation records cover their completed attempts. Older and uncategorized summaries contribute to the global population only. Bradley–Terry comparison groups are separated by connected component. Outcomes from the same summary content hash now use CR1 cluster-robust standard errors; the UI exposes distinct source-cluster counts, and persisted rating snapshots retain contributing Arena summary IDs/content hashes, but distinct saved summaries do not prove statistical independence. A one-cluster component reports prior-only standard deviations, and legacy outcomes without cluster IDs retain Laplace standard errors. These are not calibrated confidence intervals.

Remaining:
- broader history filtering/version selection and calibrated uncertainty for correlated evidence;
- acceptance on larger mixed evidence sets.

### #40 — Robustness Arena

Implemented: versioned deterministic perturbation generation, no-op variants marked unavailable after effective-plan
validation, same-profile execution with per-variant failure isolation, immutable base/variant run links, and visible
score, variance and failure clusters. A deterministic arithmetic fixture checks that every transform retains its expected
answer and provenance. Each variant uses the normal `execute_run_once` command, so stored Docker-required cases bind and
apply the same fixed-function verifier as the baseline. A separate `software-engineering@3` official pack adds a bounded
Python function challenge with fixed hidden cases in the restricted Docker harness. Saved robustness records can also be
compared by benchmark version, task/case, immutable profile, and transformation set. The comparison keeps base-task
outcomes separate from robustness score/variance and exports both source records with their local content hashes and a
bounded SHA-256 integrity envelope.

Remaining:
- stronger semantic-preservation guarantees and broader curated fixtures; the current fixture is not a semantic guarantee for arbitrary prompts;
- benchmark-version governance for published perturbations;
- broader transform validation;
- live Docker variant and native UI acceptance.

### #41 — Repro Bundle

Implemented in this branch: bounded JSON export with a version-3 envelope, SHA-256 checksum and byte-count validation,
exact Rust-canonical benchmark bytes preserved in bounded base64 chunks, and explicit seed/runtime/model identity reporting.
When the saved attempt has a response artifact, export now reads it through the verified local response command and includes
its exact UTF-8 text, run/attempt linkage, byte count, and SHA-256 (maximum 4 MiB). Import revalidates this metadata, and
older bundles without the optional response snapshot remain valid. The complete serialized envelope including integrity
metadata is capped at 8 MiB. Re-run reads the current Ollama model digest at the saved loopback endpoint before and after
generation, and after generation requires `/api/ps` to report one matching loaded-model digest; these checks do not write
catalog rows. Changed or mismatched digests block the reproduced-run record. Providers without live model digests remain
read-only, and the UI disables Re-run before execution for unsupported runtimes.
Version-1 and version-2 envelopes are integrity-checked before their payloads are preserved by a read-only envelope
migration; legacy single-model payloads without a complete portable snapshot remain read-only. Re-run validates the
imported benchmark locally and saves a missing version only after the user explicitly selects Re-run, then rereads and
checks its exact version and hash. The saved profile must match local records, and the current Ollama digest is compared
before and after generation while the loaded-model digest is checked after generation. This is a best-effort check and
does not atomically pin a digest to the generation request. Reproduced-run links are created only when the source
single-model record is also locally verified. Provider-reported hashes do not attest which weights a runtime loaded. Prompt
and saved response text may contain private information; the UI warns users to review the bundle before sharing. The
checksum does not authenticate bundle creators.

Remaining:
- authenticated external provenance (the self-contained checksum detects changes but does not verify who created the bundle);
- further schema evolution beyond the envelope normalization and native rerun acceptance.

## Immediate priorities

1. Fix/validate the real generation contract for reasoning models so successful visible text is proven through Ollama and LM Studio.
2. Run a full installed multi-model Arena acceptance cycle with deliberate failure isolation, blind lock/reveal, history reopen and export.
3. Validate llama.cpp/GGUF and Docker-required paths on real environments.
4. Close the measurable gaps in #37–#41 rather than marking merged code as finished prematurely.
5. Keep release notes, changelog, delivery matrix and GitHub issues synchronized with `main`.
6. Move from beta prereleases to a signed production release only after release checklist gates are satisfied.

## Version direction

- **0.1.x** — beta hardening, acceptance evidence, packaging/release discipline.
- **0.2.0** — target for materially complete single-model/performance/regression/ratings/robustness/repro workflows.
- **1.0.0** — reserved for a production-ready desktop product with validated supported-runtime paths, stable evidence schema/migrations, release signing policy, and documented support/security commitments.
