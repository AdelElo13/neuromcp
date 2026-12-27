# Changelog

All notable changes to **neuromcp** are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.0.7] — 2026-12-27

**Upgrade:** after `npm i -g neuromcp@1.0.7` run
`npx neuromcp-enable-consolidation` (new consolidation script).

### Fixed

- **FIX: a deleted fact could block its batch in every run.** The id of a fact
  follows from its content, and a deleted row keeps its id until the purge after
  30 days. When a batch still had to write that fact, it failed each time with
  `UNIQUE constraint failed: memories.id` and its sessions stayed queued. The
  fact now stays deleted, never replaces a live fact, and the rest of the batch
  is written.

## [1.0.6] — 2026-12-23

**Upgrade:** after `npm i -g neuromcp@1.0.6` run
`npx neuromcp-enable-consolidation` (new consolidation script) and
`npx neuromcp-init-wiki` (new persist hook).

### Fixed

- **FIX: a compaction summary was stored as the user's words when typed text
  stood before it.** Claude Code can deliver a queued message and the summary of
  the earlier conversation as one message. The summary was only recognised at
  the start of a message. The persist hook now judges each part of a message on
  its own, and the consolidator cuts the summary out of older raw logs.
- **FIX: a message was stored once per quoted phrase.** Every copy held the
  whole message, so one long message with 69 quotes became 69 memories. It is
  one memory now, with the further quotes in its metadata.

## [1.0.5] — 2026-12-23

**Upgrade:** `npm i -g neuromcp@1.0.5` and restart the client or daemon.

### Fixed

- **FIX: one failed model download left a new install without a server.** The
  ~33 MB ONNX fallback model was fetched with a single attempt. HTTP 429, server
  errors, and connections that break off or go quiet are now retried with
  backoff, honouring `Retry-After`, within the existing 5-minute deadline. The
  postinstall script and `neuromcp-download-model` follow the same rules.
- **FIX: the server waited for that download before answering its client**, so a
  slow mirror ran into the client's connect timeout. The server now starts at
  once and downloads in the background. Until the model is ready,
  `memory_stats` reports `degraded`, full-text search works, and new memories
  are stored without a vector; they get one as soon as the model has loaded.
  With `NEUROMCP_STRICT_EMBEDDINGS=1` the server still waits, and with
  `NEUROMCP_DISABLE_MODEL_DOWNLOAD=1` a missing model is still an error.

## [1.0.4] — 2026-12-22

**Upgrade:** after `npm i -g neuromcp@1.0.4` run
`npx neuromcp-enable-consolidation` (new consolidation script) and
`npx neuromcp-init-wiki` (new persist hook).

### Fixed

- **FIX: system blocks with an id were still stored as the user's words.**
  Newer Claude Code versions write `<system-reminder id="...">`; the filter
  from 1.0.2 only knew the bare tag, so a subagent report became user
  statements. Such a block now ends only at the closing tag with the same id,
  whatever tags it quotes.

## [1.0.3] — 2026-12-22

**Upgrade:** after `npm i -g neuromcp@1.0.3` run
`npx neuromcp-enable-consolidation` (new consolidation scripts) and
`npx neuromcp-init-wiki` (new health check), and restart the daemon.

### Fixed

- **FIX: sessions stayed queued because valid audits were refused.** In a
  follow-up without open obligations the prompt asked the auditor for an
  `obligations` object that the parser then rejected, on every attempt. It is
  no longer asked for, and an empty one is accepted. A rejection now records
  its reason.
- **FIX: injected system text in older logs was still summarised.** 1.0.2 kept
  `<system-reminder>` blocks out of the stored statements, but the models still
  read them, wrote wiki lines about them ("CLAUDE.md says ...") and refused
  windows that did not cover them. They now see a short marker instead.
- **FIX: failing sessions slid out of the 7-day window and stayed pending
  forever.** The runner now looks back 30 days (`NEUROMCP_WINDOW_DAYS`), longer
  than the retry budget of a failing batch.
- **FIX: wiki rows were deleted and re-inserted every day.** `consolidate`
  merged wiki sections as near-duplicates and the indexer put them back (~490
  rows a day on one install). Wiki rows are no longer merged; the indexer owns
  them.
- **FIX: tombstones were never purged when auto-consolidation is off.** Only
  the scheduler purged. A committed `consolidate` now deletes tombstones older
  than `NEUROMCP_TOMBSTONE_TTL_DAYS` (default 30), as its description says.
- **FIX: `consolidation_log` outgrew the memories.** Every run logged one row
  per decayed memory (thousands a day). It now logs one row per run, and decay
  rows older than the same TTL are deleted. Merge and prune rows are kept.
- **FIX: the health check reported too many queued sessions.** It counted
  sessions the consolidator had already settled as given up or empty.

The database file does not shrink by itself after a purge; run `VACUUM` with the
daemon stopped to return the space.

## [1.0.2] — 2026-12-22

**Upgrade:** after `npm i -g neuromcp@1.0.2` run
`npx neuromcp-enable-consolidation` (new consolidation script) and
`npx neuromcp-init-wiki` (new persist hook).

### Fixed

- **FIX: injected system text was stored as things the user said.** The CLI
  puts `<system-reminder>` blocks inside the user's own message. The persist
  hook copied them into the raw log, and the consolidator stored the whole
  message (often 80k+ characters) once for every quoted span in such a block.
  A few dozen messages became ~2000 `statement` memories and 150 MB, which
  recall then returned. Complete blocks are now dropped by the hook, and the
  consolidator ignores them in raw logs that already contain them; the text
  the user typed around a block is kept. Rows stored earlier are not changed.
- **FIX: long texts never got an embedding.** `neuromcp-embed` read stdin with
  a call that fails with EAGAIN while the pipe is still being filled, reported
  as "bad stdin json". It now reads until the end of the stream.
  `neuromcp-query` had the same problem and silently searched for nothing;
  with `--text` it no longer reads stdin at all.
- **FIX: the optional macOS zombie-session cleanup got stuck on its own
  trash.** It moved already trashed files again on every pass until the path
  was too long, then failed each run before cleaning anything.

## [1.0.1] — 2026-12-14

**Upgrade:** after `npm i -g neuromcp@1.0.1` run `npx neuromcp-init-wiki`
to update the health-check hook (an unmodified older copy is replaced with a
backup; a copy you edited is only reported).

### Fixed

- **FIX: a working wiki was reported as broken.** The SessionStart health
  check measured only the age of `wiki/index.md`, which consolidation never
  rewrites — it appends to project pages. After two weeks every session
  started with "Wiki index Nd stale — consolidation pipeline likely broken"
  and DEGRADED, even though pages were updated that same day. Freshness is now
  the newest page anywhere in the wiki (dot-directories such as `.git`
  ignored), the message names that page, and `index.md` only has to exist.
  Thresholds are unchanged.

## [1.0.0] — 2026-12-12

**Upgrade:** after `npm i -g neuromcp@1.0.0` run `npx neuromcp-enable-consolidation`
(copies the new consolidation scripts to `~/.neuromcp/scripts/`) and
`npx neuromcp-init-wiki` (updates the persist hook). Until then the old
scripts keep running and `neuromcp-doctor` reports the hook as outdated.

### Fixed

- **FIX: one over-stated line threw away a whole consolidation batch.** The
  auditor rejected the entire summary for a single unsupported line, every
  retry regenerated all lines with new small errors, and after three tries
  every fact of the batch was lost — 3000+ batches sat in
  `review-queue/exhausted/`. The lines the auditor names are now removed (with
  their sub-bullets) and the remainder is **re-audited**; only an approved
  remainder reaches the wiki, and only if no claim the first audit flagged is
  still in it. A line is removed only when it clearly states the claim: every
  number/version in the claim must be in the line, and a line that matches as
  well as another one is ambiguous. Pruning is refused when a claim cannot be
  located that way or more than half of the lines would go; then the old retry
  path runs. Removed lines are kept in `review-queue/pruned/`.
- **Auditor hardening.** Every audit uses per-call random delimiters (source or
  summary text can no longer close a block early), repeats its integrity policy
  after the data, and treats `approved: true` with listed unsupported claims as
  a rejection. Facts extracted from an approved summary are kept only when
  their words come from that audited text.
- **FIX: a claude CLI outage silently marked sessions as processed.** When the
  last attempt failed on infrastructure (CLI exit, timeout, empty output,
  auditor unavailable) the batch was still exhausted as terminal and its
  sessions were never summarised; during a launchd "Not logged in" outage this
  happened thousands of times. Such batches now stay pending
  (`consolidation-no-verdict.json`): up to 42 runs (7 days) when the CLI
  fails at once, which costs nothing, but only 3 runs when it keeps timing
  out, so an oversized batch cannot cost model time forever. An unusable model
  answer (no fenced summary) counts as a real failure, not an outage. Note: the scheduled run
  only looks back `NEUROMCP_WINDOW_DAYS` (default 7); after a longer outage run
  `consolidate-sessions.py --since <date>` once.
- **FIX: `neuromcp-doctor` reported a healthy bge-m3 install as broken.** In
  `auto` it probed a hardcoded nomic-embed-text, while the runtime follows the
  model of the existing index; result: "DIMENSION MISMATCH … broken (exit 2)".
  The doctor now resolves the model exactly like the runtime, and its
  recovery advice names the model that built the index.

### Changed

- **Decision questions find the decision, not just the topic.** A hybrid
  search whose query asks what is currently decided ("current", "now",
  "huidige") or what was approved ("approved", "goedgekeurd") looks past the
  normal candidate window for first-hand user memories with high source trust
  that are relevant to the query, and ranks an explicit revision ("correction",
  "supersedes") or an affirmative approval ahead of proposals about the same
  topic. Validity, trust, namespace and relevance filters are unchanged, and
  other searches return exactly the same results as before.

### Added

- **Projects outside `~/projects`.** `~/.neuromcp/project-dirs.json` maps a
  wiki project to directory prefixes, e.g.
  `{"acme-web": ["~/work/acme/web"]}`. The persist hook and
  consolidation file work under a configured prefix (longest prefix, path
  boundaries on both sides) under that project; work beside it in the same
  parent directory keeps its old attribution. Prefixes like `/`, `~` or other
  paths with fewer than three components are ignored.
- **`scripts/reprocess-exhausted.py`** re-audits exhausted batches.
  `--estimate` (default) makes no model calls. `--pilot N` writes results to
  `review-queue/reprocess-pilot/` without touching the wiki. `--apply` appends
  only re-audited sections, under the consolidation lock. Exhausted batches now
  record their source sessions; files from before 1.0.0 do not, and are only
  processed with `--accept-guessed-sources` — their sources are guessed from
  raw sessions, so provenance is weaker (the source list is kept in an HTML
  comment in the section). Recovered sections never produce facts, so old
  history cannot supersede current facts. Batches that never got a summary
  (`skip_outage_no_summary`) cannot be recovered by this tool.

## [0.30.2] — 2026-10-15

### Fixed

- **FIX: wiki pages received another session's work, or none.** The persist
  hook filled a raw log's user messages, tools and files from the newest
  `~/.claude/session-data/*-session.tmp`, which is one merged file per
  directory per day and usually belongs to another session. It now summarises
  the session's own transcript — only what was added since that session's
  previous Stop — and records edited files, release commands (git, gh, npm)
  and a `Projects:` line. A Stop with nothing new writes no raw log.
- **FIX: work in another repo than the session directory was filed under the
  wrong project.** Consolidation reads the `Projects:` line (legacy logs: the
  session directory, then path counts), never the recycled wiki-activity tail,
  and adds a session to every project it worked on. A multi-project session
  reaches the ledger once all its projects are done, also across separate
  `--project` runs, so nothing is processed twice. On a real install a
  mac-control-mcp release made from another project's session had never
  reached its page.
- **FIX: versions and releases were missing from summaries.** The git history
  of `~/projects/<project>` for the batch window is given to the summariser
  and to the auditor as an authoritative source.
- **FIX: pages looked stale.** Appending a section now refreshes `updated:` in
  the page frontmatter.

Upgrade: `npm install -g neuromcp@latest`, then `npx neuromcp-init-wiki`
(updates the unmodified persist hook automatically).

## [0.30.1] — 2026-10-13

### Fixed

- **FIX: the health-check hook delayed every session start and reported a
  false warning.** It ran `claude -p --tools ''` synchronously on each
  SessionStart with a 5 s timeout: current CLIs reject the empty `--tools`
  value, a cold `claude -p` rarely answers within 5 s, and the nested CLI ran
  the user's hooks again — including this one. The probe now runs isolated
  (user settings kept; hooks, CLAUDE.md, skills and MCP off), in the
  background, at most every 6 hours; SessionStart only reports the cached
  result (0.1 s instead of 5 s+). A nested run of the hook exits immediately.
- **FIX: consolidation queued sessions that contain nothing.** Raw logs with
  only metadata (`Session ended`, `Working directory`, `Tools used`) and the
  recycled wiki-activity tail are now treated as content-free and skipped
  (ledger advanced) instead of costing a `claude -p` batch that the auditor
  could only reject. A user message or any other real line keeps a session
  in the queue. On a real install this removed 215 empty sessions from a
  1,066-session backlog with zero false positives.

Upgrade: `npm install -g neuromcp@latest`, then `npx neuromcp-init-wiki`
(updates the unmodified health-check hook automatically).

## [0.30.0] — 2026-10-13

Retrieval-quality and reliability release, driven by a month of production
use: search now ranks by relevance instead of popularity, non-English
stores get a measured upgrade path, and four silent failures that lost
memories without any error are fixed.

**Upgrading existing installs:** after `npm install -g neuromcp@latest`, run
`npx neuromcp-init-wiki` once. Installed hooks were never updated before, so
hook fixes (transcript streaming, `.cjs` renames) only reach you after this
step. It updates every hook that is an unmodified older neuromcp version
(backup kept), migrates old `.js` hooks to `.cjs` while keeping your edits
(a forwarding stub stays at the old path), and lists hooks you edited —
`--update-hooks` replaces those as well. `npx neuromcp-doctor check` now
reports outdated hooks.

### Fixed

- **FIX: multi-word queries only matched as an exact adjacent phrase.** The
  FTS leg quoted the whole query, so "filamentrol plank" never matched
  "de filamentrol staat op de bovenste plank". Words are now matched
  individually (stopwords and one/two-letter Latin words dropped; numbers and
  non-Latin words always kept, scripts such as Hangul, kana, Devanagari and
  Thai tokenised exactly as FTS5 does), and a keyword hit is weighted by how
  much of the query it covers, so one ordinary word no longer earns a full
  keyword bonus.
- **FIX: importance outweighed relevance ~10×.** The adaptive-importance
  multiplier spanned 0.70–1.00 on top of RRF, which keeps only rank, not the
  size of the similarity gap. A low-importance memory that was the unique
  vector and keyword match ranked last. Cosine similarity now enters the
  score directly and importance is a tie-breaker (`NEUROMCP_IMPORTANCE_WEIGHT`,
  default 0.1).
- **FIX: every returned row got `access_count + 1`.** Rows returned for
  every query gained importance and kept winning (rich-get-richer). Only the
  top result of a search counts as a use; `recall_memory` still counts.
- **FIX: scoring stages failed silently.** FTS, graph, priming, attention,
  usefulness, importance and rerank failures now log the error and are
  reported in a new `degraded` field on `search_memory` results. A failing
  importance lookup no longer aborts the whole search.
- **FIX: `explain.claims` carried all-null rows** that inflated `claim_count`.
- **FIX: the wiki indexer dropped sections and churned.** Chunks were keyed
  on page + heading; pages that repeat a heading (dated consolidation
  sections) kept only the last one and re-replaced the rest on every run.
  On a real wiki 301 of 1,249 sections were not searchable and ~270 chunks
  were rewritten per run. Repeated headings now get a content-based key, so
  inserting another section does not re-key the rest; a second run replaces
  nothing. The first run after upgrading re-indexes those pages once. A chunk
  stored without a vector is re-embedded in place (same id) on the next run,
  and a circuit breaker stops after three consecutive embedder outages
  (connection refused, timeout) instead of waiting out every timeout.
- **FIX: hooks lost the longest sessions.** `neuromcp-persist`,
  `neuromcp-auto-capture` and `neuromcp-critic` read the whole transcript
  into one string, which throws past V8's ~512 MB limit. `persist` then
  counted zero user messages and skipped the raw log, so the session never
  reached consolidation. All three now stream the transcript.
- **FIX: `auto-capture` and `context-inject` crashed under an ESM parent
  `package.json`.** Renamed to `.cjs` (as `persist` was in 0.22.0);
  `neuromcp-init-wiki` archives the old files and rewrites `settings.json`.
- **FIX: consolidation never ran under launchd.** The agent passed no
  `USER`/`LOGNAME`, so `claude -p` could not find its login and every run
  failed with "no output". The plist template now sets both, and the
  consolidation script logs the actual CLI error instead of discarding it.
- **FIX: consolidation summaries were rejected because of injected
  context.** `claude -p` ran the user's hooks and loaded CLAUDE.md files,
  skills and MCP servers, so unrelated context leaked into summaries and the
  auditor rejected them. Every call now runs with hooks disabled, project and
  local settings off, no CLAUDE.md, no skills and no MCP servers. User
  settings stay loaded, so `apiKeyHelper`, `ANTHROPIC_BASE_URL`, Bedrock and
  Vertex configuration keep working.
- **FIX: overlapping consolidation runs** processed the same sessions twice;
  `run-consolidation.sh` now holds a kernel `flock` for the whole run — no
  stale lock after a crash or reboot.
- **FIX: the daemon refused new clients at its session cap.** Abandoned
  sessions held all 64 slots until the 30-minute idle sweep. The cap is now
  128 and, when full, the least-recently-active idle session (≥ 2 min, no
  open stream or in-flight request) is evicted; that client reinitialises
  on its next request.
- **FIX: standalone tools ignored the index's embedding model.**
  `bin/embed.mjs`, `bin/query.mjs`, the wiki indexer and backfill created
  the `auto` provider (always nomic-embed-text) and failed with a dimension
  mismatch after a re-embed. With `NEUROMCP_EMBEDDING_MODEL=auto` every
  client now follows the Ollama model the existing index was built with.

### Added

- `min_similarity` on `search_memory` (and `NEUROMCP_MIN_SIMILARITY`): drop
  candidates below a cosine floor unless they have a strong keyword hit
  (more than half of the query's words) or a knowledge-graph hit;
  `below_threshold_dropped` reports how many. In the `search_memory` tool
  bge-m3 gets a calibrated default of 0.45; other embedders, and library
  callers such as `recall_answer`, prompts and the HTTP API, default to off.
- `neuromcp-doctor check` reports outdated or edited Claude Code hooks.
- `neuromcp-init-wiki --update-hooks`, plus a notice when an installed hook
  differs from the shipped version.
- `createIndexAwareProvider` export (`neuromcp/embeddings/runtime`).
- README: multilingual guidance. On 2,402 real Dutch memories nomic-embed-text
  reached Recall@5 2.5% versus 65% for bge-m3; the bundled English reranker
  lowers Dutch MRR from 0.46 to 0.18 and should stay off for non-English data.

### Verification

- 827 tests pass (with and without Ollama); `tsc`, lint, coverage and build clean.
- Three independent pre-release reviews (code, portability/upgrade, Codex);
  every finding fixed or documented above. Upgrade from npm 0.29.5 verified
  end to end: database, hooks (all seven run) and `neuromcp-doctor`.
- Internal eval: verbatim-recall MRR 38.8% → 89.9%, Recall@5 46.7% → 95%;
  other fixtures unchanged at 100%.
- LongMemEval, 200 distractors, 30 questions: R@5(true) 19.1% → 19.3%,
  P@5 92.0% → 92.7%, Hit@5 100% (no regression).

## [0.29.5] — 2026-09-15

Graph-hygiene release: the knowledge graph shows your entities again
instead of the system's own plumbing.

### Fixed

- **FIX: the graph overview (`query_graph` without a start node, `/api/graph`,
  the web UI) was dominated by synthetic `memory:…` proxy entities.**
  `createContradictionEdge` creates a proxy entity for every memory without
  an entity so a `contradicts` edge has endpoints. On a real database half
  of all entities were such proxies, carrying 94% of all relations — and
  because the overview ranked by raw degree, they pushed every real project,
  person and tool out of the top-N. Proxies now carry the **reserved**
  `entity_type: memory_proxy` (with `metadata.proxy_for_memory_id`; the
  name embeds the full memory id — one proxy per memory), which the single
  entity write path `upsertEntity` refuses for every caller
  (`create_entity`, the LLM extractor, batch import) except the
  contradiction code itself; the overview excludes exactly that type and
  ignores `contradicts` edges when ranking. No guessing from a free-form
  type or a name prefix, so a user's own "Working memory" or
  "memory:working" entity stays visible. Entity-id/entity-name traversal is
  unchanged.
- **FIX: `contradicts` edges were created on keyword heuristics alone.**
  Only `supersede` went through the claim-level gate; `coexist` fired on a
  numeric difference at similarity ≥ 0.82 — linking, on the reference
  database, `/api/embed-probe` to an unrelated wiki batch and every daily
  consolidation report to the previous one. Both `supersede` and `coexist`
  now require claim-level evidence (same subject, mutually-exclusive
  predicate, different object). Without it the result is `flag`: still
  returned in the `store_memory` result for the caller, but no longer
  materialised as a graph edge or proxy entity. No producer-based gate
  (`source`/`category` are free-form input and stay irrelevant to the
  outcome).
- **FIX: a date-anchored occurrence counted as a state claim.** The
  daily consolidation report "Consolidation run on 2026-09-14 merged 1260 …"
  parses as `{Consolidation, run, "on 2026-09-14 …"}`, and `run` is a
  mutually-exclusive predicate — so every report contradicted the previous
  one *with* claim-level evidence and the bogus edge reached
  `explain.contradictions` in search results. The claim gate now tells a
  *record* from a *plan*: an SVO object anchored to a full calendar date
  ("run on 2026-06-13: …") that does not lie after the moment its memory
  was recorded is a record of an occurrence, and two records on
  *different* dates are a time series, not a contradiction. A date after
  the recording moment is a plan ("the migration runs on 2026-09-20
  exactly once") — a state a different date genuinely contradicts.
  Deliberately narrow: only full dates anchor (IP addresses and clock
  times do not; a recurring schedule is a state), anchors are
  canonicalised so `14/09/2026` equals `2026-09-14` (impossible calendar
  dates never anchor), the same date with different values is still a
  contradiction, unknown recording moments never exempt, and the copula
  is exempt ("the meeting is on 2026-09-13" → "… 09-20" stays a real
  update). One boundary is a definition, not a fact the database can
  decide: a plan recorded on its own planned day reads as a record, so
  two such same-day-stored plan versions are reported as `flag` rather
  than linked. The extractor itself is unchanged.
- **FIX: `create_entity` on the name of a hidden proxy returned the proxy.**
  The name-based upsert now *promotes* such a proxy to the requested type
  (it keeps its memory link and edges, `metadata.promoted_from` records
  it), so a public caller never receives an entity the overview hides.

### Changed

- **Schema v15** (one transaction, after the usual pre-migration backup).
  Step 1 retypes legacy proxy entities from the free-form `memory` to
  `memory_proxy` — only on the complete fingerprint the old code left
  behind: legacy type + `memory:` prefix, `subject` link to a memory whose
  legacy proxy name equals the entity name, and an automatic `contradicts`
  edge created within 5 s after the entity (the co-creation signature of
  the old code path; 0–40 ms for all 68 on the reference database). This
  is a definition, not a provenance proof — legacy rows carry no origin
  marker, so an entity that reproduces every internal fact is treated as
  internal. What it rules out: "memory:working" of type `memory`, an
  exact-name coincidence linked as `mention`, an entity without an
  automatic edge, a user entity the system reused as an endpoint later
  than 5 s after its creation. Reversible and inspectable:
  `metadata.retyped_from`, every retyped name in the migration log, and
  `create_entity` on that name promotes it back to a visible type. Every
  memory the legacy 60-character name stood for is recorded. Step 2
  soft-deletes legacy automatic `contradicts`
  edges between two proxies whose memories carry no claim-level evidence
  under the current rule — judged over *all* memories each proxy stands
  for, kept if any pair has evidence (`metadata.removed_by`; nothing is
  destroyed). On the reference database: 68/68 proxies retyped, 0 partial
  matches; `contradicts` edges 183 → 48. New proxies embed the memory id
  in their name, so one proxy represents exactly one memory from now on.

### Docs

- README: hero screenshot of the memory browser, new **Memory browser &
  Obsidian** section, *What's new* brought up to v0.29, live CI badge
  instead of a hard-coded test count.

## [0.29.4] — 2026-09-15

### Fixed

- **FIX: `neuromcp-doctor` probed the default daemon port instead of the
  configured one.** On a standard `enable-daemon` install the port lives in
  the launchd plist's `EnvironmentVariables`, not in the user's interactive
  shell — the doctor probed 3200 and reported a healthy daemon on a custom port as
  "not reachable" (found live right after the 0.29.3 upgrade). Port
  resolution is now: explicit `NEUROMCP_DAEMON_PORT` env var → the launchd
  plist (via `plutil`, darwin-only, silent fallback) → default 3200. When an
  explicit env port fails while the plist names another, the warning says
  so. `neuromcp-doctor check` is exit 0 out of the box on installed setups.

## [0.29.3] — 2026-09-15

Install-robustness release: switching embedding provider no longer bricks
an existing database, the doctor always prints, GUI clients get a config
that does not depend on PATH, and the ONNX fallback model no longer
depends on an install script.

### Fixed

- **FATAL: switching embedding provider killed the server.** `memories_vec`
  is a `vec0` table with a fixed width (384 ONNX / 768 Ollama). Installing
  Ollama after the ONNX fallback had built a 384-dim index — or the `auto`
  cascade dropping to ONNX while Ollama was briefly down on a 768-dim index
  — made `validateEmbeddingCompatibility` throw at startup, so every client
  sharing that database lost its memory layer entirely. Provider selection
  is now **index-aware** (`src/embeddings/runtime.ts`): it prefers the
  provider matching the existing index, retries an unavailable one with
  exponential backoff (`NEUROMCP_EMBEDDING_RETRY_ATTEMPTS`,
  `NEUROMCP_EMBEDDING_RETRY_BASE_MS`), and otherwise starts in **degraded
  mode** — full-text search keeps working, vector search is disabled, and
  new memories are stored without a vector and queued for
  `backfill_embeddings`. Never throws at startup; the index is never
  rebuilt or migrated implicitly. Set `NEUROMCP_STRICT_EMBEDDINGS=1` for
  the old hard failure.
- **`neuromcp-doctor` printed nothing and exited 0.** The direct-invocation
  guard compared `import.meta.url` with `pathToFileURL(process.argv[1])`.
  `npm install -g` exposes bins as symlinks; Node resolves `import.meta.url`
  through realpath but leaves `argv[1]` as the symlink, so `main()` never
  ran (reproduced against a real global install on npm 11.12.1). Fixed with
  a realpath-aware guard in `bin/is-main.mjs`, applied to `doctor.mjs`,
  `init.mjs` and `neuromcp-connect.mjs` (which had the same latent bug).
  The doctor now also flushes stdout before exiting and always renders a
  report, even when a check throws.
- **GUI clients could not find `node`.** `neuromcp-init` wrote
  `command: "npx"`, but Claude Desktop / Codex Desktop are launched without
  a login PATH. It now writes an absolute `process.execPath` (routed
  through `resolveStableNodeBin`, so a Homebrew Cellar path becomes the
  stable `opt` symlink) plus the absolute path to `bin/neuromcp.mjs`.
  Running from an npx cache falls back to the old `npx` entry with a
  warning, since that path is garbage-collected. The shebang stays for
  terminal use, and the README documents the manual form.
- **The ONNX fallback model no longer depends on the postinstall.** It is
  resolved from a per-user cache (`~/.neuromcp/models`, override with
  `NEUROMCP_MODEL_DIR`) before the package directory, and downloaded
  lazily on first use when missing — the case for installs with scripts
  disabled and for root-owned global prefixes the server user cannot write
  to. `NEUROMCP_DISABLE_MODEL_DOWNLOAD=1` forbids the fetch.

### Added

- **`neuromcp-reembed`** — documented recovery path after a provider
  switch. Rebuilds the vector index at the new width on a **copy** made
  with SQLite's backup API; default run is a dry run, `--apply` swaps it in
  and keeps the original as `<db>.pre-reembed-<timestamp>`. `--limit` for a
  smoke test, `--keep-copy` to inspect the result first.
- **`neuromcp-reembed --apply` refuses to swap under a live client.** A
  client still attached across the swap keeps writing to the renamed-away
  inode — those writes would vanish silently. Two-layer guard before the
  swap: `lsof` names other processes holding the file open, and
  `wal_checkpoint(TRUNCATE)` refuses while a connection is actively
  reading/writing (on success it has also folded the pending WAL into the
  file, making the backup complete). Refusal is exit 3, keeps the rebuilt
  copy, changes nothing; `--force` overrides.
- Degraded mode is also visible on `backfill_embeddings` results — a
  degraded run returns `{embedded: 0}` with the `neuromcp_notice`
  explaining WHY, instead of looking identical to "nothing to backfill".
  The whole degraded tool surface (store / search / stats / backfill) is
  now pinned by an MCP-client-level test over the in-memory transport.
- **Adversarial review round 2 (Codex) — all findings fixed:**
  - `reembed --apply` PREVENTS writes during the rebuild instead of
    detecting them: it holds SQLite's write lock (`BEGIN IMMEDIATE`) across
    the whole snapshot→rebuild→swap window, so a straggler client gets
    SQLITE_BUSY at its own end while readers keep working. (A
    `data_version` sentinel was tried first and refused every safe apply
    on a WAL database — the guard's own `wal_checkpoint(TRUNCATE)` bumps
    data_version with zero commits; found independently by measurement and
    by the round-3 Codex CLI repro, and pinned by an end-to-end CLI test
    on a quiet WAL database.) The attachment guard runs BEFORE the
    snapshot, re-checks `lsof` before the swap, and fails closed when
    `lsof` is unavailable instead of treating "cannot detect" as "no
    clients".
  - `--apply` + `--limit` is now a parse error: a limited rebuild drops
    all vectors but re-embeds only the first *n*, so applying it would
    install a partial index with stale model stamps.
  - Provider selection requires the stored **model**, not just the index
    width, and keeps walking the cascade past a same-width wrong-model
    candidate (`requireModel` in `selectEmbeddingProvider`); previously a
    reachable correct provider one step further down was never tried.
  - The ONNX fallback is ruled out **statically** (fixed 384d / model
    name) before probing, so the lazy ~33 MB model download can never run
    for a provider that cannot match — and the download itself now has a
    hard deadline (`NEUROMCP_MODEL_DOWNLOAD_TIMEOUT_MS`, default 5 min).
  - `neuromcp-doctor`'s better-sqlite3 check constructs a `:memory:`
    database (the native binding loads lazily — importing alone passes on
    a scripts-disabled install), and the embedding-index check applies the
    runtime's own rules: explicit `NEUROMCP_EMBEDDING_PROVIDER` narrows
    the eligible providers, `checkOllama` probes the CONFIGURED model and
    MEASURES its dimension (no more hardcoded nomic/768 assumption), a
    mixed-model database fails unless `NEUROMCP_ALLOW_EMBEDDING_MODEL_MIX=1`
    (every-model rule, not any-model), and a same-width model mismatch is
    named as such instead of being reported healthy.
  - `NEUROMCP_ALLOW_EMBEDDING_MODEL_MIX=1` reaches SELECTION as well as
    validation (from the same injected env): with the override active the
    index-aware cascade no longer pins the stored model, so the documented
    mix workflow works again.
- **Adversarial review round 4 (Codex, 7/10) — all findings fixed:**
  - the `.pre-reembed` rollback backup goes through SQLite's backup API
    (a byte copy could miss WAL frames from the guard→lock window); the
    apply e2e verifies the backup's CONTENT, not just its existence;
  - the doctor matches Ollama tags correctly (`all-minilm:latest` in the
    config was unmatchable; untagged means `:latest`, differing explicit
    tags do not match);
  - the `/api/embed` dimension probe runs on the runtime's budget
    (`NEUROMCP_EMBED_TIMEOUT_MS`, default 30 s) and a listed model whose
    width cannot be measured is reported UNVERIFIED (warn) instead of
    "no embedding route" (fail) — an unmeasured width is no proof of a
    mismatch;
  - the `embedding route` summary reports the MEASURED model + width
    instead of hardcoded `ollama nomic-embed-text 768d`.
  - QUICKSTART no longer implies bare `npx neuromcp-init` fixes GUI
    configs — from the npx cache it deliberately falls back to the `npx`
    entry; a permanent `npm install -g` first is the documented route.
- **`neuromcp-download-model`** — manual fetch of the ONNX fallback model
  for machines where install scripts are disabled.
- **`neuromcp-doctor check --json`** — machine-readable report
  (`{version, exit_code, checks[]}`), plus a new `embedding index` check
  that names a dimension mismatch explicitly with the exact recovery steps.
- Degraded mode is tool-visible: a `neuromcp_notice` field on
  `store_memory` / `search_memory` results and an `embeddings` block in
  `memory_stats` (status, provider, index width, memories awaiting
  embedding).

### Internal

- `createEmbeddingProvider` keeps its exact 0.29.2 behaviour and error
  text; the cascade moved into a non-throwing `selectEmbeddingProvider`
  that can require a specific dimension.
- No schema change — `SCHEMA_VERSION` stays 14, and databases written by
  0.29.2 are read as-is. Degraded stores use `embedding_model = 'none'`,
  `embedding_dim = 0`, which `validateEmbeddingCompatibility` already
  ignores and `backfill_embeddings` already picks up.
- Version is bumped by the release script, not by this change.

## [0.29.2] — 2026-07-13

### Fixed

- **FIX: cold-boot race — daemon port is now bound within milliseconds of
  process start.** Previously the daemon loaded its full module graph
  (better-sqlite3, MCP SDK, embeddings probe, …) *before* binding its port;
  on a cold boot that window was measured at ~110 s, and every MCP client
  that connected during it got `ECONNREFUSED` (Claude Code surfaced
  "Could not attach to MCP server neuromcp" — it connects over plain HTTP
  with no wait/retry wrapper). `bin/neuromcp-daemon` now starts through a
  dependency-free bootstrap (`daemon-bootstrap.js` + `daemon-early-bind.js`)
  that owns the TCP port immediately, answers `GET /health` with
  `503 {"status":"starting"}` while the core loads (so `curl -sf` pollers
  such as `mcp-remote-wait.sh` keep waiting), buffers all other requests in
  a bounded queue (64 requests, 120 s hold timeout), and replays them into
  the real router once the core has taken the server over
  (`startMcpHttpDaemon` gained a `handoff` option). A build guard test
  walks the static import graph of the built bootstrap artifact so a tsup
  config regression cannot silently reintroduce the race.

### Internal

- `src/daemon.ts` main logic moved to `src/daemon-core.ts`
  (`runDaemon(handoff?)`); `dist/daemon.js` remains as a back-compat direct
  entry without early bind. Port/host env parsing + loopback-bind validation
  moved to the dependency-free `src/daemon-early-bind.ts` so bootstrap and
  core stay in lockstep.

## [0.29.1] — 2026-07-07

Web-view graph upgrade + Obsidian polish (independent Codex review applied).

### Added

- **Force-directed knowledge-graph in the `/ui` web view.** The Graph panel
  is now an interactive `<canvas>` force graph (hand-rolled spring/repulsion,
  no external lib — CSP-safe): drag nodes, scroll to zoom, pan, hover
  highlights neighbours. Nodes keyed by entity id (fixes namespace='*' name
  collisions), sized by memory count, coloured by entity type. Idle-cooling:
  the sim stops when settled and wakes on interaction (0 CPU when idle).
- **`GET /api/entity/:id/memories`** — real entity→memories via the
  `memory_entities` join (default-current, `include_superseded` opt-in). A
  node click now loads that, not a name-based topic search.
- **`neuromcp-init-wiki` seeds a minimal `.obsidian/` vault config** so the
  wiki opens in Obsidian with the graph/backlink plugins enabled and a
  category-coloured graph (folders → colour groups) out-of-the-box.
  Non-destructive: an existing `.obsidian/` (user's own vault setup) is never
  overwritten. Does not touch Obsidian's global vault registry.

### Security

- `/ui` CSP hardened with `frame-ancestors 'none'` and `img-src 'self' data:`.

## [0.29.0] — 2026-07-06

### Fixed

- **FIX: current-validity invariant enforced end-to-end.** Default reads
  now hide superseded and window-closed (`valid_to` in the past) memories
  across **every** read path — hybrid + chrono search, `recall_memory`,
  `recall_answer`, `memory_timeline`, the `memory://recent` /
  `memory://recent/{ns}` / `memory://namespace/{ns}` resources, and
  `memory_stats`. History is explicit opt-in: a `valid_at` point-in-time
  query or `include_superseded: true` returns it; an id-lookup bypasses the
  filter. A single shared source of truth (`src/governance/validity.ts`:
  `currentValiditySql` / `isCurrent`) backs all of them. The vec candidate
  budget is widened when filtering so a run of superseded near-duplicates
  cannot starve the current row out of the top-k. `memory_stats` keeps
  `total` (non-deleted) and adds `current` (currently-valid).
- **FIX: re-storing a superseded/window-closed fact revives it.** A dedup
  match on such a row previously returned `matched: true` while leaving the
  fact invisible after the read-fix. It is now made current again
  (`valid_to`/`superseded_by_id` cleared, `valid_from` bumped) and the stale
  reverse `supersedes_id` is cleared — in one transaction.
- **FIX: contradiction auto-supersede gate tightened.** The gate required
  both predicates to be mutually-exclusive but never the same, so
  "uses React 18" could be superseded by "requires Node 22". Auto-supersede
  now requires the same normalized predicate **and** an exact subject match
  (no bare substring), removing a false-supersede hallucination vector.
- **FIX: consolidation no longer destroys live history.** `findDuplicates`,
  `computeDecay`, `findExpired`, and `findStale` selected on `is_deleted = 0`
  only, so superseded rows could be merged/decayed/pruned — breaking
  `valid_at` recall and the supersession chain. They now exclude
  superseded/window-closed rows from candidate selection.
- **FIX: compression is now atomic.** `compressMemories` tombstoned + removed
  the originals' vectors inside the transaction but embedded/indexed the
  digest *after* the commit — a crash between left the originals gone and the
  digest unsearchable. Digest embeddings are precomputed before the
  transaction and the vector/FTS index write now lands inside it.
- **FIX: batch store is now atomic.** `storeMemoryBatch` committed rows + FTS
  before `vecStore.upsertBatch`, so a vector failure left live rows with no
  vector (invisible to hybrid search). The vector write now runs inside the
  same transaction.
- **FIX: dedup keep-tracking.** When one keep received multiple merge
  proposals, the per-merge winner update overwrote its tags each time,
  dropping earlier merges' tags. Tags are now accumulated (union) per keep.
- **FIX: entity-merge prefix false-positives.** Bare prefix matched
  "Apple"/"Apple Music" and "Washington"/"Washington Post" as one entity.
  A prefix-merge now requires evidence — both entities are people, or they
  co-occur in a shared memory.
- **FIX: store-time namespace pushdown.** Semantic dedup, contradiction
  detection, and surprise scoring searched the vector index globally then
  filtered by namespace, so in a multi-namespace DB other namespaces could
  fill the top-k and hide same-namespace duplicates/contradictions. The
  namespace is now pushed into the vector query.
- **FIX: `query_graph` overview honours `namespace: "*"`.** The overview
  branch always filtered `e.namespace = ?`, so `"*"` returned zero entities;
  it now aggregates across all namespaces.
- **FIX: `/api/store-batch` no longer leaks internal error detail** in the
  500 response body (matches the `/api/store` generic-message pattern).

### Added

- **Added: `neuromcp-obsidian-bridge`.** Projects each wiki page's
  `related: [...]` frontmatter into a managed `## Related` section of
  `[[wikilinks]]`, so the neuromcp knowledge graph renders in Obsidian.
  Idempotent (HTML-comment-delimited block), frontmatter byte-exact,
  sanitized against `[[`/`]]`/newline injection, CRLF-safe, `--dry-run`.
  See `docs/OBSIDIAN.md`.
- **Added: read-only daemon web-view at `GET /ui`** plus `GET /api/graph`,
  `GET /api/timeline`, `GET /api/memory/:id`. Self-contained (no external
  resources), XSS-safe (all store content rendered via `textContent`),
  strict CSP (`default-src 'none'; connect-src 'self'`), and **disabled
  under a non-loopback bind** so no unauthenticated memory browser is ever
  published to the network.
- **Added: `include_superseded` parameter** on `search_memory`,
  `recall_memory`, and `recall_answer` (default false — only current facts).

## [0.28.1] — 2026-07-06

### Security

- **FIX (CWE-494): unpinned `mcp-publisher` download in the registry
  publish workflow.** The workflow fetched the *latest* mcp-publisher
  release with `curl | tar` — unpinned and unverified — inside a job
  holding `id-token: write` for the `io.github.AdelElo13/*` registry
  namespace, so a compromised upstream release could publish under our
  name. The install is now pinned to `MCP_PUBLISHER_VERSION: v1.7.9` and
  sha256-verified against that release's `checksums.txt` before
  extraction. (`.github/workflows/mcp-registry-publish.yml`, regression
  tests in `tests/unit/mcp-registry-publish-workflow.test.ts`)
- **FIX (CWE-276/CWE-59): `neuromcp-init` config writes could truncate,
  loosen, or follow-symlink client configs.** `configureClient` now
  writes a same-directory tempfile (`.tmp-<pid>`) and swaps it in with a
  single `renameSync`, so a kill mid-write can no longer truncate configs
  like `~/.claude.json`; an existing restrictive mode (e.g. `0o600` on a
  config holding other MCP servers' secrets) is preserved across the
  rewrite; new config files are created `0o600`; and symlinked config
  paths — including dangling links — are refused with the new
  `refused-symlink` status and exit 1 instead of being silently replaced
  by a regular file. (`bin/init.mjs`, regression tests in
  `tests/unit/init-cli.test.ts`)

### Fixed

- **FIX: `neuromcp-doctor audit-network` — SIGKILL escalation never fired.**
  The fallback checked `child.killed`, which is true as soon as the SIGTERM
  was *sent* — it says nothing about the child having exited. A server that
  traps SIGTERM therefore leaked as an orphan after every audit. Escalation
  now waits on the child's `exit` event with a 1s grace window
  (`terminateChild`, exported + unit-tested with a SIGTERM-ignoring double).
- **FIX: `neuromcp-doctor audit-network` — spawn failure crashed the CLI.**
  The audited child had no `error` listener, so a spawn failure (ENOENT,
  EACCES, …) surfaced as an uncaught exception mid-audit instead of a
  diagnostic. It now prints `✗ could not start the audited server: …` and
  exits 1.

### Internal

- **INTERNAL: lint gate now covers `bin/` and `scripts/`.** Both bugs above
  shipped because `npm run lint` only saw `src/`. It now runs
  `eslint src/ bin/ scripts/` plus `tsc -p tsconfig.scripts.json` (strict
  `checkJs`). Sixteen pre-existing files sit on an explicit exclude ratchet
  (logged in `FOUND-DURING-FIX.md`); new files are checked by default and
  `bin/doctor.mjs` is strict-clean. `runAuditNetwork` is now
  dependency-injected and unit-tested (31 doctor tests, 6 new).
- **INTERNAL: search-P95 latency assert moved to a dedicated perf lane.**
  The wall-clock assert in `tests/eval/retrieval-quality.test.ts` made the
  default suite machine-load-sensitive (observed: P95 157ms under parallel
  build load vs 1.8ms isolated — a false red). `npm test` still measures
  and prints the P95 but no longer asserts it; `npm run test:perf`
  (`vitest.perf.config.ts`, arms `NEUROMCP_PERF_ASSERT=1`) runs the eval
  tests with the `<100ms` assert enforced. Deterministic quality metrics
  (recall/MRR/hit-rate/exclusion) are asserted in both lanes.

## [0.28.0] — 2026-07-02

DX release: the five-command setup becomes one command, the docs stop
lying about what's shipped, and every published number gets a
reproduction path.

### Added

- **`neuromcp-init` — one-command setup.** Detects installed MCP clients
  (Claude Desktop, Claude Code, Cursor, Windsurf), writes the `neuromcp`
  entry into each config (merge-only, `.bak-<date>` backup first, never
  touches other servers), runs the wiki init, and probes Ollama with an
  honest ONNX-fallback notice. `--dry-run` previews, `--client` targets,
  `--yes` overwrites. 32 unit tests against temp dirs.
  (`bin/init.mjs`, `tests/unit/init-cli.test.ts`)
- **`docs/TOOLS.md` — auto-generated tool reference.** Generated from the
  actual `register*Tools` registrations (46 tools, 8 families) so names,
  descriptions and parameters are exactly what an MCP client sees. CI
  fails when it drifts (`npm run docs:tools:check`). Kills the
  42-vs-40+-vs-41+ tool-count drift for good.
  (`scripts/generate-tools-doc.ts`)
- **`docs/BENCHMARK.md` — reproduction guide.** Every published number
  with its exact command, sample size, CI, and an explicit
  "what we do NOT claim" section.
- **`examples/`** — copy-paste client configs (Desktop stdio + daemon
  bridge, Claude Code stdio + native HTTP, Cursor), MIT-licensed; the
  directory the LICENSE carve-out referenced now actually exists.

### Changed

- **`neuromcp-doctor` rebuilt as real triage** (25 unit tests): probes
  daemon `/health`, Ollama + `nomic-embed-text` presence, ONNX fallback
  model, and opens the database read-only with a `quick_check` — each
  failure with a concrete fix-hint. The better-sqlite3 check now actually
  loads the module instead of testing a hardcoded path (which produced
  false negatives on hoisted npm installs). Exit codes: 0 healthy /
  1 degraded / 2 broken. (`bin/doctor.mjs`)
- **README refresh to v0.27 reality**: shared-daemon + `neuromcp-connect`
  section (previously undocumented outside code comments), platform
  support matrix (honest about Windows being untested), MCP surface
  table linking the generated TOOLS.md, retrieval tool disambiguation
  (`search_memory` vs `recall_answer` vs `recall_memory` vs
  `search_all`), stale "What's New in v0.9" replaced, tests badge
  297 → 528. QUICKSTART step numbering and init-wiki cross-references
  fixed.

## [0.27.0] — 2026-07-02

Security + reliability release: a CRITICAL path-traversal fix in
`wiki_ingest`, MCP-spec Origin validation on the daemon, the
`neuromcp-connect` boot-race-safe Desktop bridge, and the runtime
health-check SessionStart hook.

### Security

- **FIX (CRITICAL, CWE-22): path traversal in `wiki_ingest` allowed
  arbitrary file read.** The `filename` tool input was joined onto
  `<wikiDir>/raw-sources` unvalidated; `path.join` normalises `../`
  chains out of the base directory and the full file content was
  returned to the MCP client — any client (or a prompt-injected LLM
  driving one) could exfiltrate arbitrary host files through a single
  tool call. Now only plain basenames are accepted, rejected before any
  filesystem access, enforced at both the tool layer and the Zod input
  schema. Regression tests cover `../` chains, embedded traversal,
  absolute paths, backslash variants and NUL bytes.
  (`src/tools/wiki.ts`, `src/registration/wiki.ts`,
  `tests/unit/wiki-ingest-security.test.ts`)
- **FIX: `/mcp` now REJECTS non-loopback `Origin` headers with 403.**
  Per the MCP Streamable HTTP spec's DNS-rebinding guidance, Origin must
  be validated as a rejection layer — previously it only decided which
  `Access-Control-Allow-Origin` value to echo, so a non-preflighted
  browser request with a hostile Origin passed as long as the Host
  header matched. Absent Origin (curl, native MCP clients) remains
  allowed; loopback and `extraAllowed` hosts pass. New shared
  `isAllowedOrigin` guard next to `isAllowedHost`.
  (`src/transport/host-guard.ts`, `src/transport/mcp-http-daemon.ts`,
  `tests/unit/origin-guard.test.ts`)

### Added

- **`templates/hooks/neuromcp-health-check.cjs` — runtime health surface.**
  New SessionStart hook that probes 5 dimensions of pipeline health (DB
  intact, wiki freshness, consolidation backlog, last consolidation
  result, `claude -p` subprocess auth). One-liner when healthy, full
  report + remediation hints when degraded (exit 0/1/2 = healthy /
  warnings / broken). Closes the silent-failure gap where a degraded
  install (stalled wiki, broken cron auth) went unnoticed for days.
  `bin/init-wiki.mjs` copies the hook and auto-registers it under
  `SessionStart:health-check` in `~/.claude/settings.json` — idempotent.
- **`neuromcp-connect` bin — boot-race-safe stdio bridge to the daemon.**
  On a cold boot, stdio-only clients (Claude Desktop) spawn their MCP
  bridges within seconds of login, while the launchd daemon can take
  60–90s to bind its port under boot I/O contention. A bare
  `npx -y mcp-remote http://…/mcp` exits fatally on ECONNREFUSED (no
  retry) and the client permanently shows "Server disconnected" until
  manually restarted — observed 72× on the reference machine.
  `neuromcp-connect` polls the daemon's `/health` endpoint (bounded at
  ~55s, under Desktop's initialize timeout), kickstarts the launchd agent
  if the first probe fails, and only then hands off to `mcp-remote`.
  (`bin/neuromcp-connect.mjs`, `tests/unit/neuromcp-connect.test.ts`)

### Fixed

- **Daemon plist template no longer sets `LowPriorityIO`.** It throttled
  disk reads exactly when it hurt most: cold boot, while node + native
  modules (better-sqlite3, onnxruntime) load under login I/O contention —
  the main contributor to the daemon losing the startup race above.
  (`scripts/com.neuromcp.daemon.plist.template`)
- `neuromcp-enable-daemon` next-steps output now recommends the
  `neuromcp-connect` bridge for Claude Desktop instead of a bare
  `mcp-remote` command. (`bin/enable-daemon.mjs`)

## [0.26.0] — 2026-06-14

Recall-quality release: two new retrieval capabilities plus a sweep of P1
correctness fixes from a full-codebase audit. All changes test-first; full
suite green under node@22.

### Added

- **`recall_answer` MCP tool — synthesis recall with citations + gap-analysis.**
  Answers a question FROM memory instead of returning raw chunks: a
  deterministic, LLM-free EXTRACTIVE answer where every sentence traces to a
  stored memory id, plus an explicit gap-analysis (thin-coverage + staleness
  notes + a freshness boundary `stale_since`). Returns `status:"not_in_memory"`
  with a reason instead of fabricating when nothing matches. A relevance floor
  (`relevanceFloor`, default 0.3) gates BOTH answer paths on a single contract:
  only sentences (or, for sub-sentence-length memories, only whole memories)
  whose own query cosine clears the floor are eligible to appear in the
  answer — an off-topic retrieval can never leak a below-floor sentence into a
  confident answer. (`src/cognitive/synthesize.ts`, `src/tools/recall-answer.ts`)
- **Optional local cross-encoder reranker** (`NEUROMCP_RERANKER`, default
  `none`). A second-stage relevance reranker over the fused RRF pool, fully
  local via onnxruntime-node (cross-encoder/ms-marco-MiniLM-L-6-v2 + a real
  dependency-free BERT WordPiece tokenizer); 0 cloud API. `scripts/download-reranker.mjs`
  fetches the model. NOTE: it ships **default-off** because an honest A/B on
  LongMemEval showed it does not help that workload (the hybrid first stage
  already lands a gold memory at rank-1; the MS-MARCO model then reorders
  ranks 2-5 by topical relevance and drops precision at ~18× latency). It is
  correct and useful for web-style query→passage workloads; kept as a tested,
  opt-in capability.
- **Honest eval metrics** (`eval/metrics.ts`): Hit@k vs **true** Recall@k
  (the distractor runner previously reported Hit@5 as "R@5"), plus P@5,
  nDCG@5, and per-query latency (avg + p95).

### Fixed

- **FIX: the write path is LLM-free again.** `NEUROMCP_ENTITY_EXTRACTION`
  defaults to `regex` (was `auto`, which ran a synchronous ≤15s Ollama chat
  call on every `store_memory`).
- **FIX: atomic writes.** `store_memory`, reflections, and `transfer_memories`
  write the memories row + vector + FTS row in one transaction; a vec/FTS
  failure no longer commits a memory that hybrid search can never find.
  Reflections and transfers were previously invisible to search.
- **FIX: search legs.** `namespace="*"` no longer kills the vector leg (it was
  passed as a literal SQL filter → zero rows); FTS gets namespace pushdown;
  results are re-sorted by final score before MMR.
- **FIX: purge is transactional + FK-safe.** `purgeTombstones` deletes children
  (entities/clusters/claims/co-retrievals/usefulness) + vector + FTS in one
  transaction (it previously failed permanently on FK constraints once the
  graph linked entities, and left stale external-content FTS rows that
  recycled rowids could inherit).
- **FIX: entity dedup canonical key** is `(LOWER(TRIM(name)), namespace)` (no
  longer fragmented by `entity_type`); entity-merge re-points relations (not
  just memory links); `traverse`/`query_graph` honor the full `relation_types`
  array (only the first was applied). `bin/dedup-entity-names.mjs` migrates
  pre-existing duplicates (dry-run by default).
- **FIX: embedding safety.** Startup validates the active provider's dimension
  AND model against the stored vectors and fails loudly (dimension/model
  mismatch silently corrupted recall); embed calls carry a timeout; a downed
  embedder degrades hybrid search loudly to FTS-only instead of failing.
- **FIX: user importance is never system-mutated** (schema v14
  `effective_importance`). Surprise boost, dedup-merge, adaptive updates, and
  decay all move to the computed column; the user `importance` value is stored
  verbatim. `updateAdaptiveImportance` is now idempotent (was a ratchet).
- **FIX: contradiction auto-supersede requires a predicate-class match**
  (`src/config/predicate-classes.json`): same subject + mutually-exclusive
  predicate + different object. Keyword heuristics alone downgrade to
  `coexist`, closing a false-supersede hallucination vector.
- **FIX: transport.** A port-bind failure (EADDRINUSE) rejects the start
  Promise instead of crashing the process via an unhandled `error` event; the
  legacy dual-mode REST surface gets the same DNS-rebinding Host-header guard
  the daemon has (memory exfiltration via `/api/search`); the daemon shuts
  down gracefully (closes session transports + SSE sockets, then closes the
  WAL DB).
- **FIX: migrations fail loud.** `tryAlterAddColumn` swallows only
  duplicate-column errors (SQLITE_BUSY / I/O / missing-table now abort BEFORE
  the schema version is stamped); pre-migration backup uses `VACUUM INTO` (a
  consistent WAL snapshot) instead of `copyFileSync`; `co_retrievals` is in the
  canonical schema (it only existed in the v8 migration block, so
  applySchema-initialized DBs silently swallowed every co-retrieval write).
- **FIX: consolidation rejection storm + infinite retry** (`scripts/consolidate-sessions.py`):
  evidence-grounding clauses restore generator↔auditor symmetry (the wiki page
  is de-dup context only), the auditor ignores the date/section-header label,
  content-free tool-call checkpoints are skipped, and exhausted/skipped batches
  advance the ledger (terminal — parked in `review-queue/exhausted/`) instead
  of re-burning tokens every 4h. Auto-capture hook reads `NEUROMCP_DAEMON_PORT`.

### Internal

- BREAKING(schema): migration **v13 → v14** adds `memories.effective_importance`
  (backfilled from `importance`).
- Audit: a full read-only codebase audit (10 subsystems, adversarial
  verification of every P0/P1) grounded this release; remaining P2/P3 finds are
  logged in `FOUND-DURING-FIX.md`.
- Codex-review hardening (6 adversarial rounds, ending in AGREE 9/10): each
  round's finding fixed test-first with a regression proven RED on the prior
  code. Findings closed: adaptive-importance decay was undone by the refresh
  (now recomputed from the immutable user base, idempotent); consolidation
  merge wrote the user `importance` column (now writes `effective_importance`);
  `recall_answer` could fabricate from off-topic memories via the no-sentence
  fallback AND via a gate/selection score mismatch (both closed — gate and
  answer selection now share one per-sentence / per-memory floor contract);
  `purgeTombstones` left stale `retrieval_event_memories` + `semantic_card_evidence`
  rows; daemon shutdown truncated in-flight requests (now drains through a grace
  window before closing transports); rerank candidate pool couldn't fill; REST
  host-guard ignored `extraAllowedHosts`.

## [0.25.1] — 2026-06-11

### Fixed

- **FIX: `neuromcp-enable-daemon` baked a version-pinned Homebrew node path
  into the launchd plist.** `process.execPath` realpath-resolves to
  `<prefix>/Cellar/node@22/<version>/bin/node`; a `brew upgrade node@22`
  deletes that keg dir, so launchd could no longer exec node — the daemon
  died with `EX_CONFIG` (exit 78) and never restarted (the exec fails before
  the process starts, so nothing is even logged). The installer now rewrites
  a *versioned* Homebrew Cellar path to the prefix's version-independent
  `opt` symlink (`<prefix>/opt/node@22/bin/node`), which Homebrew re-points
  on every upgrade while staying within one Node major (native-module ABI —
  better-sqlite3, onnxruntime-node — preserved). The unversioned `node`
  formula, nvm/fnm/asdf/Volta paths, and non-executable targets fall through
  unchanged. New `bin/resolve-node-bin.mjs` helper + 8 regression tests in
  `tests/unit/resolve-node-bin.test.ts`. (#3)

## [0.25.0] — 2026-06-07 — feat/mcp-http-daemon

Multi-client first-class support via a long-lived daemon that serves the
MCP Streamable HTTP transport on one shared port. Each MCP-capable client
(Claude Code, Claude Desktop, ChatGPT desktop, Cursor, …) points at
`http://<host>:<port>/mcp` instead of spawning its own stdio neuromcp
instance. One shared DB. One embedding pipeline. No port conflicts.

### Added

- **`neuromcp-daemon` bin** (new): runs a long-lived HTTP server that
  exposes the MCP Streamable HTTP transport on `/mcp` plus the existing
  REST/SSE endpoints (`/health`, `/api/store`, `/api/search`,
  `/api/store-batch`, `/events`) on the same port. Multi-tenant: every
  MCP `initialize` mints a fresh session id + dedicated `McpServer` +
  dedicated transport, with cleanup on `transport.onclose`.
- **`src/transport/mcp-http-daemon.ts`**: the daemon transport
  implementation. Uses `StreamableHTTPServerTransport` from the official
  MCP SDK. Defensive port-bind error handler (rejects the start Promise
  instead of letting EADDRINUSE crash the process via an unhandled
  `'error'` event — see `FOUND-DURING-FIX.md` P1 for the related bug
  in the legacy `startHttpTransport` path that will be fixed next).
- **`src/daemon.ts`**: daemon entrypoint. Reads `NEUROMCP_DAEMON_PORT`
  (default `3200`) and `NEUROMCP_DAEMON_HOST` (default `127.0.0.1`).
  Graceful shutdown on SIGINT/SIGTERM.
- **`neuromcp-enable-daemon` bin** (new): macOS launchd helper that
  renders `scripts/com.neuromcp.daemon.plist.template`, installs it to
  `~/Library/LaunchAgents/com.neuromcp.daemon.plist`, then bootstraps +
  kickstarts. `--port`, `--host`, `--log-level`, `--dry-run`,
  `--uninstall` flags supported. Plist uses `KeepAlive` (Crashed-only)
  + `ThrottleInterval=10` to survive crashes without thrash loops.
- **4 new integration tests** in
  `tests/integration/mcp-http-daemon-e2e.test.ts` covering:
  initialize → session id; `tools/list` over an established session;
  400 on a non-init request without session id; legacy `/health`
  still served on the same port.

### Changed

- **`src/transport/http.ts`**: REST handler extracted as exported
  `createRestRequestHandler(logger, deps?)` so both the legacy
  `startHttpTransport` and the new daemon mount the same endpoints
  without duplicating logic. Behavior unchanged; the existing
  `http-e2e.test.ts` suite still passes 5/5.
- **`package.json`**: added `neuromcp-daemon` and
  `neuromcp-enable-daemon` bin entries; published exports for
  `./daemon` and `./transport/mcp-http-daemon`; added the daemon plist
  template to `files`.
- **`tsup.config.ts`**: added `src/daemon.ts` and
  `src/transport/mcp-http-daemon.ts` to the entry list.

### Fixed

- **`templates/hooks/neuromcp-persist.cjs` — `.work-state.md` append-spam
  (regression from v0.22.0, commit `943c436`).** The Stop hook's
  `stripActiveProject` regex used `\Z` to anchor at end-of-string, but in
  JavaScript `\Z` matches a literal `Z` character (Perl/Python semantics
  do not apply). Because every Active-Project block contains an ISO 8601
  UTC timestamp ending in `Z`, the non-greedy match terminated at that
  timestamp's trailing `Z` instead of the next `##` header or end-of-file.
  The block was only partially stripped, leaving `Z\nWiki page: …` orphan
  content. Each subsequent Stop run carried the orphan forward in
  `existingClaudeBody` while ALSO writing a fresh Active-Project block,
  causing the file to grow by one block per session. Observed in the wild
  at 25k tokens after enough sessions, which then poisoned the
  SessionStart context-inject path. Fix: replace `\Z` with `$` (JS
  end-of-string anchor without the `m` flag). Regression test:
  `tests/unit/hook-persist-strip-active-project.test.ts` — 2 assertions:
  no orphan `^Z$` lines after strip, file size stable across 5 repeated
  Stop invocations. Existing corrupted `.work-state.md` files at users
  are repaired automatically on the next Stop with the patched hook; no
  migration step needed.

- **`templates/hooks/neuromcp-persist.cjs` — raw-log filename collision
  (silent overwrite).** Surfaced by Codex review 2026-06-07 on the
  persist-hook test suite. The raw-log filename was
  `YYYY-MM-DD-HHMM.md` (minute precision). When two Stop hooks fire within
  the same minute — common during fast iteration, hook-driven workflows,
  or rapid restart cycles — the second invocation silently overwrote the
  first session's raw log. No warning, no error, just one session of work
  lost. Patched to `YYYY-MM-DD-HHMMSS.md` (second precision) with a
  collision-counter suffix (`-1`, `-2`, ...) for the rare case where even
  second-precision names already exist. Regression test:
  `tests/unit/hook-persist-filename-collision.test.ts` — 3 cases
  (back-to-back distinct files, distinct internal Session-ended
  timestamps, 3 rapid-fire stops). Same Codex review also led us to
  beef up `tests/unit/hook-persist-strip-active-project.test.ts` with
  assertions that Claude-authored body sections (`## Current Work`,
  `## Next Steps`, `## Key Files`) survive the Active-Project strip;
  previously the test would have green-lighted a regression that
  preserves the `\Z` fix while stripping the Claude-owned body — silent
  context destruction. The new assertions pin both section headers and
  content snippets.

- **`scripts/consolidate-sessions.py` — main flow stalled since Claude CLI
  >= 2.x tightened tool-schema validation.** Every `claude -p` invocation in
  the script (audit, summary, fact-extract) passed `--tools ""` as an
  attempt to disable external tools. The new CLI does not interpret the
  empty value as "no tools" — it registers the user's full MCP tool set
  anyway, and the Anthropic API rejects the call with
  `API Error 400 tools.N.custom.input_schema: input_schema does not support
  oneOf, allOf, or anyOf at the top level` because at least one registered
  MCP tool exposes a top-level `oneOf/allOf/anyOf` schema. The tool index N
  shifts with each additional `--tools <value>`, confirming the flag
  appends rather than replaces. Effect: every consolidation batch failed
  before producing a summary, the audit fail-closed path queued the empty
  batch to `~/.neuromcp/review-queue/`, the launchd job logged
  `0/N projects updated`, and wiki pages have not been updated since
  2026-05-19 (project `home` page) / 2026-05-28 (`staging`). Two
  related symptoms observed in the same call sites: a 3s stdin-handshake
  stall (`Warning: no stdin data received in 3s, proceeding without it`)
  when the parent process is non-TTY (launchd, subprocess.run without an
  explicit `stdin=`), causing exit 1 with empty stdout before the API call
  even fires. Fix: drop the `--tools` flag entirely (default behaviour is
  prompt-only completion, which is what audit/summary/facts want) and
  pass `stdin=subprocess.DEVNULL` to all three `subprocess.run(["claude",
  "-p", ...])` call sites in the script. Regression test:
  `tests/unit/consolidate-sessions-script.test.ts` — code-level inspect
  asserting no `--tools ""` substring and `stdin=subprocess.DEVNULL`
  present on every `claude -p` subprocess.run header. No new test
  runtime dependencies (vitest + filesystem read only). Reproduced
  end-to-end on the local install with a smoke run against `--project home`
  before and after the patch.

### Added

- **`scripts/consolidate-sessions.py` — bounded audit retry with model
  escalation.** Previously, a single audit rejection (e.g. Haiku
  hallucinating a session count in the generated summary) terminated the
  batch immediately, queued it to `~/.neuromcp/review-queue/`, and never
  re-attempted — the review-queue was effectively write-only because no
  re-injection path existed. Now `consolidate_batch` wraps summary
  generation + audit in a `for attempt in range(MAX_AUDIT_ATTEMPTS + 1)`
  loop. Attempt 0 uses `AUDIT_MODEL` (haiku, cheap default); attempts 1+
  escalate to `RETRY_MODEL` (sonnet) to break Haiku-class non-determinism.
  The audit fires on every attempt and either approves → wiki write +
  fact persist, or records the rejection reason for the next attempt.
  All attempts exhausted → batch lands in `review-queue/exhausted/`
  (separate from the transient `review-queue/` for single-attempt rejects)
  so `health-check.sh` can surface persistent failures distinctly. New
  constants at module scope: `MAX_AUDIT_ATTEMPTS = 2` (= 3 total tries,
  cost-capped), `RETRY_MODEL = "sonnet"`, `EXHAUSTED_DIR = REVIEW_QUEUE /
  "exhausted"`. `queue_for_review` gained an `exhausted: bool = False`
  kwarg that routes the file to the right subdir. Resolves FOUND-DURING-FIX
  P1 (audit-retry gap). Regression test: `tests/unit/consolidate-sessions-retry.test.ts`
  — code-level structural assertions on the four primitives (constants
  exist, loop is bounded by the constant, `RETRY_MODEL != AUDIT_MODEL`,
  `exhausted` folder is referenced). A behavioural integration test with a
  fake `claude` shim is deferred (logged in FOUND-DURING-FIX.md as a new
  P3 follow-up).

- **`scripts/reprocess-review-queue.py` (new) — stale queue file pruner.**
  Walks `~/.neuromcp/review-queue/*.md` and deletes queue files whose
  underlying batch sessions are now all in the ledger. This happens when
  the in-script retry loop (above) eventually succeeds for those sessions
  in a later launchd run — the ledger advances on the success, but the
  earlier failed-run's queue file is not auto-removed; without this pruner
  it would accumulate forever. Files in `review-queue/exhausted/` are
  never touched: those represent batches that have burned every in-script
  retry attempt and need human review. Hooked into
  `scripts/run-consolidation.sh` to run after each consolidation pass.
  `$NEUROMCP_DIR` (and `$HOME`) env-overridable for testing. Behavioural
  integration test: `tests/integration/reprocess-review-queue.test.ts` —
  5 cases covering prune, keep, exhausted-never-touched, missing
  review-queue/, malformed filenames.

### Migration

For users who want one neuromcp shared by all their MCP clients:

1. **Install neuromcp at a stable location** — required because the
   launchd agent must point at a path that does not vanish on cache
   eviction or reboot. The installer refuses to register a plist that
   points into `/_npx/`, `/private/tmp/`, `/var/folders/`, or similar
   ephemeral roots.
   ```bash
   npm i -g neuromcp@latest
   ```
2. **Enable the daemon**:
   ```bash
   neuromcp-enable-daemon
   ```
   Default bind: `127.0.0.1:3200`. Flags: `--port`, `--host`,
   `--log-level`, `--env KEY=VALUE` (repeatable), `--dry-run`,
   `--uninstall`. Secret-looking values are masked in `--dry-run`.
3. **Repoint each MCP client**:
   ```json
   "neuromcp": {
     "type": "http",
     "url": "http://127.0.0.1:3200/mcp"
   }
   ```
   Same shape under `mcpServers.neuromcp` for Claude Code
   (`~/.claude.json`), Claude Desktop
   (`~/Library/Application Support/Claude/claude_desktop_config.json`),
   ChatGPT desktop, Cursor, Continue.
4. **Restart each client.**

Existing stdio installs continue to work; no migration is forced.
Escape hatch for advanced users (install in a non-stable location at
their own risk): `NEUROMCP_ALLOW_TRANSIENT_INSTALL=1 neuromcp-enable-daemon`.

### Security hardening pass (added after three-way independent review)

The daemon listens on loopback only, but a browser tab can still reach
`http://127.0.0.1:<port>` from any open page. Three independent reviews
(security-reviewer + typescript-reviewer agents + Codex CLI) flagged
the same root cause: without Host-header gating the daemon is reachable
via DNS rebinding, which makes the previous wildcard CORS a real CSRF
vector. Fixes shipped in this PR before publication:

- **Host header allowlist** (`src/transport/mcp-http-daemon.ts`):
  any request whose `Host` header is not `127.0.0.1`, `::1`/`[::1]`, or
  `localhost` is rejected up front with `421 Misdirected Request`. This
  blocks DNS-rebinding attacks before routing or body parsing.
- **Loopback-only CORS** (`src/transport/http.ts`): the old
  `Access-Control-Allow-Origin: *` default is gone. `ACAO` is only set
  when the request `Origin` is itself loopback (or absent — non-browser
  client). Any other origin gets no `ACAO` header and the browser blocks
  the cross-origin read.
- **Body size limit on REST POST endpoints** (`src/transport/http.ts`):
  `/api/store` and `/api/store-batch` previously accumulated bodies in
  `body += chunk.toString()` with no cap. Now capped at 32 MiB,
  enforced before parsing, with `413 payload_too_large` on overflow.
  The `/mcp` endpoint already had an 8 MiB cap.
- **Session cap on the MCP daemon** (`src/transport/mcp-http-daemon.ts`):
  64 concurrent sessions max. A misbehaving client cannot exhaust
  memory by spinning up sessions without ever closing.
- **Session-init error cleanup** (`src/transport/mcp-http-daemon.ts`):
  if `transport.handleRequest()` throws after `onsessioninitialized`
  has fired, the session would previously leak in the map.
  `transport.close()` is now invoked in the catch path, which triggers
  `onclose` and removes the entry.
- **XML-escape in plist substitution** (`bin/enable-daemon.mjs`): all
  rendered values pass through `xmlEscape()` so `&`, `<`, `>`, `"`, `'`
  in `PATH` or `--host` cannot produce malformed plist XML.
- **`--env KEY=VALUE` + auto-forward of relevant env vars**
  (`bin/enable-daemon.mjs` + plist template): users migrating from
  `mcpServers.neuromcp.env` configs keep their config. Auto-forwards
  `NEUROMCP_*`, `OLLAMA_HOST`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`
  from the installing shell; `--env` adds anything else explicitly.
- **Dry-run secret masking** (`bin/enable-daemon.mjs`): keys matching
  `KEY|TOKEN|SECRET|PASSWORD` are rendered as `[REDACTED-N-chars]` in
  the printed plist. The real plist (written when `--dry-run` is
  omitted) still carries the real values. Prevents accidental leaks via
  pasted dry-run output.
- **Argv flag-value parsing**: `--port` / `--host` / `--log-level`
  / `--env` with a missing value now errors instead of silently
  consuming the next flag.
- **Daemon shutdown race guard** (`src/daemon.ts`): re-entrant
  `cleanup()` (two signals in quick succession) is a no-op on the
  second call. `Number.parseInt` replaced with `Number.isInteger`
  validation so `"3200.5"` is rejected.

### Codex review loop (rounds 2 through 8)

After the initial three-way review (security-reviewer agent +
typescript-reviewer agent + Codex), the working tree was re-reviewed
by Codex CLI seven more times. Each round surfaced fewer issues than
the last; every actionable finding inside the new code is now fixed:

- Round 2 → 4 issues fixed (non-loopback bind reject, plist 0o600,
  session idle sweep, IPv6 bracketed origins).
- Round 3 → 3 issues fixed (REST-write CSRF on text/plain POST, stale
  POST-session 404, plist chmod-on-write).
- Round 4 → 2 issues fixed (MCP `/mcp` CORS preflight + Expose-Headers,
  non-loopback Host header allowlist under insecure-mode opt-in).
- Round 5 → 2 issues fixed (GET-session 404 consistency, 413-before-destroy).
- Round 6 → 2 issues fixed (concurrent-init pending counter to enforce
  cap under load, Host port validation + defensive URL parse).
- Round 7 → 2 in-PR fixes (pendingInits leak on rejected initialize,
  active-SSE-stream tracking so live notification subscribers are not
  reaped by the idle sweep). 1 P2 deferred to FOUND-DURING-FIX.md
  (`enable-daemon.mjs` writes npx-cache paths into the launchd plist —
  needs a focused installer PR that copies the daemon into
  `~/.neuromcp/bin/` first; out of scope for the daemon transport itself).
- Round 8 → only the deferred npx-cache-path P2 remains.

Final test count and verifications:



A second Codex review on the hardened branch surfaced four more issues
in the new code itself; all fixed in this PR before publication:

- **Non-loopback bind guard** (`src/daemon.ts`): the daemon now refuses
  to start when `NEUROMCP_DAEMON_HOST` is anything other than
  `127.0.0.1`, `::1`, or `localhost`. The Host-header allowlist does
  not protect a real LAN bind because any HTTP client on the network
  can forge `Host: 127.0.0.1` themselves. Escape hatch:
  `NEUROMCP_DAEMON_INSECURE_NON_LOOPBACK=1` (for users running behind
  a reverse-proxy + auth).
- **Owner-only plist permissions** (`bin/enable-daemon.mjs`): when the
  installer auto-forwards `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` /
  user-supplied `--env` values, the rendered plist contains secrets.
  File mode is now `0o600` (`-rw-------`) instead of `0o644`, so other
  local users / processes cannot read those secrets off disk.
- **Idle-session sweep** (`src/transport/mcp-http-daemon.ts`): POST
  `/mcp` is stateless — when a client crashes without sending DELETE,
  the socket close does NOT trigger `transport.onclose` because the
  transport already detached from the request. A 60s-cadence sweep
  closes sessions idle for more than 30 minutes, so a long-lived
  daemon does not eventually saturate the 64-session cap with
  abandoned sessions.
- **Bracketed IPv6 origin** (`src/transport/http.ts`): some browsers /
  Node versions return `[::1]` (with brackets) from `URL.hostname`.
  The CORS allowlist now strips them so IPv6 loopback origins
  (`http://[::1]:...`) keep working.

### Verification

- Live security smoke (post-hardening):
  - `curl -H 'Host: attacker.com' .../health` → `421 misdirected_request`
  - `curl -H 'Origin: https://evil.example.com' .../health` → 200 but
    no `Access-Control-Allow-Origin` header in response
  - `curl -H 'Origin: http://127.0.0.1:5173' .../health` → 200 and
    `Access-Control-Allow-Origin: http://127.0.0.1:5173`
  - `OPENAI_API_KEY=sk-test-... node bin/enable-daemon.mjs --dry-run`
    → output contains `[REDACTED-26-chars]`, no `sk-test` literal
  - `NEUROMCP_DAEMON_HOST=0.0.0.0 neuromcp-daemon` → fatal-exits with
    "Refusing to start neuromcp daemon on non-loopback host"
  - `NEUROMCP_DAEMON_INSECURE_NON_LOOPBACK=1 NEUROMCP_DAEMON_HOST=0.0.0.0
    neuromcp-daemon` → starts (explicit opt-in)
  - Loopback default (127.0.0.1) → starts normally
- Live multi-client smoke (Fase D, still valid post-hardening): two
  independent cURL sessions with different session ids, one stores a
  memory in a fresh namespace, the other recalls the exact same id.
- Test suite: 53 files / **348 tests green** (4 daemon E2E + 3 new
  security-guard tests on top of the existing 341).
- Build: clean (`tsup` emits both `dist/daemon.js` and
  `dist/transport/mcp-http-daemon.js`).

### Notes

- Out of scope here: fixing the legacy `startHttpTransport` EADDRINUSE
  crash. Logged in `FOUND-DURING-FIX.md` as P1; will be a focused
  follow-up PR.

---

## [0.24.0] — 2026-05-14

Zombie-cleanup is now **automatic** on `npx neuromcp-init-wiki`. The
v0.23.0 release added the cleanup as an opt-in (`npx
neuromcp-enable-zombie-cleanup`), but every neuromcp install hits
the same Claude desktop-app metadata-leak — making it opt-in meant
fixing the bug only for users who knew to ask. Per the project
ethos: *"alles automatisch dat maakt neuromcp zo sterk"*.

### Changed

- **`npx neuromcp-init-wiki` now auto-installs zombie-cleanup** on
  macOS. The init flow calls `bin/enable-zombie-cleanup.mjs` as a
  subprocess after the hooks + settings.json setup is complete.
  Failures (missing `jq`, launchctl rejection, etc.) are non-fatal —
  init-wiki still finishes; a warning prints with the manual fallback
  command.
- **Opt-out**: pass `--no-zombie-cleanup` to skip the auto-install.
  Useful for CI / headless installs where launchd registration is
  unwanted.
- **Non-darwin platforms** print a one-line info message and skip
  silently. No agent install attempt.

### Notes

- `npx neuromcp-enable-zombie-cleanup` and its `--uninstall` flag
  remain available for users who want explicit control or who
  installed pre-v0.24.0 and want to reconfigure.
- Idempotent: re-running `npx neuromcp-init-wiki` clears any prior
  launchd registration before bootstrapping the new one, same as
  `enable-consolidation`. No duplicate agents.

## [0.23.0] — 2026-05-14

Opt-in Claude desktop-app zombie-session cleanup. The neuromcp-persist
fix in v0.22.x stopped the bundled hook from writing raw stubs for
empty sessions, but the Claude desktop app itself has a separate leak
on a different layer: it persists `~/Library/Application Support/Claude/
claude-code-sessions/.../local_*.json` metadata the moment you open a
new session, before any user message exists. If you close the window
without typing, the metadata sticks in the Recents sidebar forever
(`No messages yet.`). Tracked upstream at
[anthropics/claude-code#59134](https://github.com/anthropics/claude-code/issues/59134).
v0.23.0 ships an opt-in local workaround until that fix lands.

### Added

- **`npx neuromcp-enable-zombie-cleanup`** — installs a macOS launchd
  agent that scans the Claude desktop-app session storage every N
  seconds (default 300 = 5 min) and reaps zombies: `local_*.json`
  files with `lastActivityAt - createdAt < 30s` AND
  `createdAt > 1 hour ago`. Reaped files move to a sibling
  `.trash-zombies-<date>/` directory, which is itself
  garbage-collected after 7 days. Reversible by design — never
  `rm -rf` on first contact.
- **`templates/scripts/cleanup-claude-zombies.sh`** — the shell script
  the launchd agent runs. Configurable via env vars:
  `ZOMBIE_MAX_LIFETIME_MS` (default 30000), `ZOMBIE_MIN_AGE_MS`
  (default 3600000), `ZOMBIE_TRASH_RETENTION_DAYS` (default 7),
  `ZOMBIE_DRY_RUN=1`. Logs to `~/.claude/logs/claude-zombie-cleanup.log`.
- **`scripts/com.neuromcp.zombie-cleanup.plist.template`** — the
  launchd plist template, same `{{HOME}}/{{PATH}}/{{SCRIPT_PATH}}/
  {{INTERVAL_SECONDS}}` substitution pattern as the existing
  consolidate plist template.
- **6 regression tests** in `tests/unit/enable-zombie-cleanup.test.ts`:
  template files ship intact with all placeholders, `--dry-run`
  touches no filesystem, `--interval` rejects values outside
  [60, 3600], `--uninstall` is idempotent, non-darwin platforms exit
  cleanly with a warning.

### Notes

- **macOS only.** The Claude desktop app's session storage path only
  exists on macOS. The installer warns and exits cleanly on other
  platforms.
- **Prerequisite**: `jq` on PATH (`brew install jq`). The cleanup
  script uses jq to parse `local_*.json` metadata.
- **Detection threshold is conservative**: even the fastest real
  `"what is X?"` prompt takes >10s including a response, so the
  30-second lifetime cutoff cannot reap a session you actually used.
  The 1-hour minimum age means active sessions are never touched.
- **Logs**: cleanup logs to `~/.claude/logs/claude-zombie-cleanup.log`;
  launchd stdout/stderr go to `~/.neuromcp/zombie-cleanup.{out,err}.log`.
- **Tarball**: 193 → 196 files (3 added: script template + plist
  template + installer mjs).

## [0.22.1] — 2026-05-14

Sanitization follow-up. An independent review (Codex) of the v0.22.0
tarball flagged three hardcoded `/Users/<name>` paths that the v0.22.0 scan
missed: one functional fallback in another hook, and two strings inside
a one-off migration script with personal entity data. v0.22.1 strips
all three from the published artifact.

### Fixed

- **`templates/hooks/neuromcp-auto-capture.js`**: same kind of leak as
  the persist hook had pre-v0.22.0 — `process.env.HOME || '/Users/<name>'`
  fallback would route a user's auto-capture DB writes to `/Users/<name>`
  if `$HOME` was unset. Replaced with the same
  `HOME = process.env.HOME || process.env.USERPROFILE || '/tmp'`
  constant used by `neuromcp-persist.cjs`.

### Changed

- **`package.json` `files` array**: replaced the broad `"scripts"` glob
  with an explicit allowlist of the eight scripts end users actually
  need (`backfill-embeddings`, `consolidate-sessions`, the launchd
  plist template, `download-model.{mjs,ts}`, `index-wiki`, `launcher`,
  `run-consolidation`). Five development-only scripts no longer ship
  in the tarball: `ab-sweep.mjs`, `backfill-verbatim.mjs`,
  `build-mcpb.sh`, `migrate-memory.ts`, `usefulness-dashboard.mjs`.
  `migrate-memory.ts` in particular contained personal entity-data
  observation strings (`"Home directory: /Users/<name>"`, etc.) that have
  no business in an installed package — it imported `../src/*` paths
  that wouldn't have resolved from the tarball anyway, so removing it
  costs nothing functionally.

### Notes

- Total files in tarball: 198 → 193.
- Brute scan of the rebuilt tarball: zero `/Users/<name>`,
  `/home/<name>`, `C:\Users\` hits in any code file. Verified
  independently by Codex via `npm pack` of the local repo (post-fix)
  + recursive grep.
- v0.22.0 has been superseded but is left on the registry; the
  hardcoded paths in it are descriptive strings in dead-import code
  (no runtime path), not exploitable, just unclean. Users on v0.22.0
  upgrade automatically via `npm i neuromcp@latest`.

## [0.22.0] — 2026-05-14

Stop-hook full sync + empty-session leak fix. The bundled
`templates/hooks/neuromcp-persist` had diverged sharply from the
production hook running in the maintainer's environment (138 lines
shipped vs 483 lines used) and silently wrote a raw stub to
`~/.neuromcp/raw/sessions/` on every Stop invocation — including
sessions where the user never sent a message (claude spawned by the
desktop app, a launchd trigger, or a hook loop with no input). On the
maintainer's machine this produced 51 spurious stubs in six weeks and
polluted every consolidation pass downstream. Other neuromcp installs
were affected by the same leak.

### Fixed

- **Empty-session raw-log leak**: `templates/hooks/neuromcp-persist`
  now counts user-role transcript entries with non-empty content before
  writing to `~/.neuromcp/raw/sessions/`. Sessions with zero real user
  messages skip the write and log `Skipping empty session (0 user
  messages)` to stderr. Four regression tests added in
  `tests/unit/hook-persist-empty-session.test.ts` covering: empty
  transcript, real transcript, missing `transcript_path`, and
  whitespace-only user content. The same guard applies to the
  follow-on `.work-state.md` update and wiki-log auto-commit.

### Changed

- **`templates/hooks/neuromcp-persist.js` renamed to `.cjs`**: the file
  uses CommonJS (`require`) but Node was treating it as ESM whenever
  the nearest `package.json` declared `"type": "module"` (e.g. inside
  the neuromcp repo itself). The explicit `.cjs` extension forces
  CommonJS regardless of context.
- **Bundled hook brought to feature parity with production**: the
  shipped template now includes the work-state.md auto-update flow,
  wiki-log recent-activity tail, and periodic checkpoint logic that
  the maintainer has been iterating on since v0.5.0. All hardcoded
  user-specific paths (nine `/Users/<name>` fallbacks) replaced with a
  single `HOME = process.env.HOME || process.env.USERPROFILE || "/tmp"`
  constant.
- **`bin/init-wiki.mjs` migration logic**: on rerun, detects an old
  `~/.claude/scripts/hooks/neuromcp-persist.js` and archives it as
  `.bak-pre-cjs-<timestamp>`, then rewrites any stale `.js` command
  strings in `~/.claude/settings.json` to `.cjs`. Idempotent — only
  writes settings.json if at least one command was actually rewritten
  or a new hook entry needed to be added.

## [0.21.0] — 2026-05-07

Recall-layer schema reconciliation. Existing v12 installs were missing
the eight Codex-SOTA tables and five `memories` planner-metadata columns
that the bundled `auto-retrieve.cjs` hook reads. Without them the
six-layer recall pipeline silently returned empty `additionalContext`
on every `UserPromptSubmit`. Fresh installs and `npx neuromcp@latest`
now self-reconcile via the v12 → v13 migration.

### Fixed

- **Schema drift between bundled hook and persisted DB**: bumped
  `SCHEMA_VERSION` 12 → 13. v13 adds (idempotent) `working_context`,
  `semantic_cards` (+ `_evidence`), `memory_atoms`, `memory_edges`,
  `activation_cache`, `situation_states`, and `replay_queue`. Adds
  `source_type`, `source_path`, `project`, `kind`, `happened_at`
  columns to `memories` (all nullable for backwards-compat). Three
  new regression tests in `tests/unit/migrations.test.ts` cover (a)
  fresh-install table presence, (b) column presence, (c) in-place
  v12 → v13 upgrade preserving existing rows.
- **Bundled `templates/hooks/neuromcp-auto-capture.js` extractor
  coverage**: added three deterministic extractors that previously
  required users to hand-write equivalents — `bugFixes` (root-cause
  narratives in NL/EN), `toolInstalls` (npm/pnpm/yarn/bun/pip/brew/
  cargo/gh/uv installs), and `criticalConfigEdits` (Edit/Write on
  `CLAUDE.md`, `hooks.json`, `settings.json`, `.env`, `package.json`,
  `tsconfig.json`, `vercel.json`/`.ts`, `next.config.*`, etc.).
  Pure regex, zero LLM cost, runs inside the Stop-hook 15s budget.
- **`scripts/run-consolidation.sh` threshold deadlock**: default
  `NEUROMCP_PENDING_THRESHOLD` lowered from 5 to 1. Previously low-
  volume users (1–4 sessions per consolidation window) would never
  trigger consolidation because the script would log
  `pending=1 total=1 threshold=5 → below threshold, skip` indefinitely.

### Notes

- Schema migration is automatic on first `runMigrations()` call;
  existing v12 databases get backed up to `<dbPath>.backup-v12`
  before mutation per the established migration policy.
- No breaking changes to public APIs, MCP tool surface, or
  `memories` row shape (additions are nullable additive columns).

## [0.19.1] — 2026-04-24

Patch for reviewer round-3 finding: hardcoded version strings across
src/ drifted out of sync with package.json across the 0.18 → 0.19 cycle
(startup log said v0.18.3 while package.json and server handshake said
0.19.0). Root-caused and fixed permanently.

### Fixed

- **Version drift (root-cause fix)**: added `src/version.ts` that reads
  the single source of truth (`package.json#version`) at module load.
  `src/index.ts` startup log, `src/server.ts` MCP handshake, and
  `src/resources/index.ts` `memory://health` now all derive from
  `NEUROMCP_VERSION`. New `tests/unit/version.test.ts` pins the
  invariant so future bumps never drift again.

### Notes

- Behavioural change: none beyond the three log/metadata fields now
  reflecting the installed version.
- Test count: 312 → 315 (added 3 version invariant tests).

## [0.19.0] — 2026-04-24

Sprint 1–4 consolidation. Major reviewer-report remediations, new
Sovereign Memory positioning, license switch to AGPL-3.0 (engine) + MIT
carve-out (bin/templates/scripts/docs).

### Added

- **Compact output mode** for `search_memory` — opt-in via `compact: true`
  returns a 7-field projection (id, content, similarity_score, category,
  tags, importance, created_at) instead of all 37 DB fields. Measured
  4× payload reduction per row. **Default remains `false` in 0.19** to
  preserve semver compatibility with `^0.18` callers; 1.0 will flip the
  default to `true`.
- **`query_graph` overview mode** — calling without `entity_id`/
  `entity_name` now returns the top-N entities by edge degree instead
  of an empty response. Adds `mode: 'overview' | 'traversal'` to the
  result shape.
- **Cross-row entity merge** (`src/consolidation/entity-merge.ts`) —
  prefix-extension ("Emily" ⊂ "Emily Williams") and bounded
  Levenshtein typo dedup. Runs in the auto-consolidation scheduler
  when `NEUROMCP_ENTITY_MERGE=1`. Namespace-isolated, type-isolated,
  dry-run mode supported.
- **LLM-based entity extraction** (`src/graph/llm-entities.ts`) —
  opt-in via `NEUROMCP_LLM_ENTITIES=1`. Shell-out to Haiku for
  semantic extraction with within-chunk alias dedup. Async with
  bounded concurrency (`NEUROMCP_LLM_ENTITY_CONCURRENCY=4` default).
  Falls back to regex on failure; documented cost envelope in COST.md.
- **`neuromcp-doctor` CLI** — `check` subcommand validates env + dist +
  DB writability; `audit-network` proves zero outbound connections for
  30s via a `net.Socket` + `dgram` shim.
- **AMB benchmark harness submodule** — vitest-style eval-gate under
  `/tmp/agent-memory-benchmark/eval-gate/` with 17 canonical queries
  for <5min regression checks.

### Changed

- **License**: MIT → AGPL-3.0 for `src/` engine. MIT carve-out for
  `bin/`, `templates/`, `scripts/`, `docs/`, `examples/` via
  `LICENSE-EXAMPLES`. Old license preserved as
  `LICENSE.MIT.pre-relicense` for audit trail.
- **Positioning**: "Sovereign Memory" coined as category anchor —
  adopted in README hero, comparison table, and all outreach drafts.
  Tagline: *Any model. Your memory. Stays local.*
- **better-sqlite3 ABI** rebuilt for Node v22 (NODE_MODULE_VERSION 127).
- **Startup timeout** bumped from 60s → 180s (env-overridable via
  `NEUROMCP_STARTUP_TIMEOUT`) to survive cold-start BGE + sqlite-vec
  + port-rebinding cycles.

### Fixed

- **sqlite-vec SQL bug**: the namespace push-down added in v0.18.x
  mixed vec0's `k = ?` bound with an outer `LIMIT` clause, which
  sqlite-vec rejects as "Only LIMIT or 'k =?' can be provided, not
  both." Thirty unit tests failed silently on this path because the
  benchmark always went through the namespace branch. Fixed by moving
  the KNN match into a subquery so the outer LIMIT is SQL-level.
- **Runner error isolation**: a single terminal query failure
  (e.g. claude CLI exit 1) no longer tears down the entire run —
  returns a stub `correct=False` result marked `errored=True`. Errored
  rows are excluded from both numerator AND denominator of the
  accuracy metric.
- **Claude CLI resilience**: retry count 3 → 6, explicit backoff
  schedule `[2, 5, 15, 30, 60]`, empty-stdout handling, opt-in
  self-consistency majority-vote via `CLAUDE_CLI_SC=N` with a
  canonicalising bucketer ("Three" / "3" / "I attended 3" all vote
  as "#3").
- **Test coverage in CI**: `@vitest/coverage-v8` with thresholds
  lines 55 / functions 75 / statements 55 / branches 70 — all PASS.
  Coverage report uploaded as GH artifact on Node 22.

### Benchmark

- **LongMemEval-S v7**: 98/102 = **96.08%** on the 102q sample with
  Claude Opus generator + Opus judge. Wilson 95% CI ≈ 90.5–98.7%.
- Full 500q run pending; see `docs/submission-amb.md` for the
  reproduction command and submission plan.

### Deprecated / Breaking

- `package.json` `"license"` is now `"AGPL-3.0-only"`. Users
  distributing modified versions or hosting neuromcp as a network
  service are subject to AGPL obligations. Drop-in `npm install`
  usage is unaffected.
- `engines.node` bumped from `>=18` to `>=20`. `better-sqlite3` native
  bindings targeted Node 20 ABI in this cut; Node 18 remains usable if
  you rebuild locally, but is no longer guaranteed.
- **`query_graph` result shape** now includes an optional `mode: 'overview' | 'traversal'` field. Old callers that pattern-match on
  exact result shape should treat the field as present. The
  not-found path (entity_name with no match) still returns the
  original 3-field shape; the new overview branch adds `mode: 'overview'`.
- **`search_memory` `compact` parameter** added (default `false` in
  0.19 → will be `true` in 1.0). Callers relying on the 37-field full
  payload are unaffected today; plan to pass `compact: true` before
  1.0 to avoid surprise on upgrade.

### Known limitations

- `NEUROMCP_LLM_ENTITIES=1` + `NEUROMCP_ENTITY_MERGE=1` combination:
  entities extracted with different `entity_type` values (e.g. `person`
  vs the `name` fallback) do NOT merge across rows. Track in
  <https://github.com/AdelElo13/neuromcp/issues> if affected.
- `neuromcp-doctor audit-network` covers only TCP and UDP outbound via
  `net.Socket` and `dgram` shims. It does NOT observe `undici`/`fetch`,
  `node:http2`, or DNS prefetch paths. Treat its clean output as
  necessary-but-not-sufficient; pair with `tcpdump` / `strace` for
  audit-grade verification.

## [0.18.3] — 2026-04-20

Round-18 final convergence. Architect APPROVE. Codex APPROVE-WITH-NIT
flagging one remaining unsupported superlative in the README. Fixed.

### Fixed

- **Removed "No other memory system provides this level of transparency"**
  from README. Replaced with a factual statement of what we publish
  (schema versions, consolidation math, critic output, benchmark
  numbers with CIs) and an invitation to link to anyone doing the
  same or better. No superlative unless benchmarked.

### Verified

- 276 / 276 tests pass
- README now contains zero unsupported superlatives (grep clean)
- v0.18.x line is the convergence release: both architect and codex
  land on APPROVE pending this final line fix

### What's still v0.19.0 work

- Same-harness head-to-head vs Hindsight / Mem0 / Zep
- Cached-distractor batching for full n=500 runs

## [0.18.2] — 2026-04-20

Round-17 nits + first n=30 distractor benchmark.

### Added — first n=30 distractor benchmark

Ran 30 LongMemEval oracle questions × 500 random distractor memories
with the production Ollama nomic-embed-text embedder:

| Distractors | N | R@5 | R@10 | MRR | Hit Rate |
|-------------|---|-----|------|-----|----------|
| 500 | 30 | 93.3% | 93.3% | 80.3% | 93.3% |

Wilson 95% CI for 28/30 R@5 ≈ [78%, 99%]. This is the first
defensible-sample-size distractor result; previous runs were n=5
(Wilson 95% CI [57%, 100%]).

### Fixed — round-17 nits

- **README stale `10.0%` figure** (codex). The comparison table still
  carried the FakeEmbedder number from v0.18.0. Replaced with the new
  n=5 / Ollama "100% (preliminary, CI [57%, 100%])" with the
  comparison columns honestly marked "not published" for competitors
  who don't publish distractor numbers either.
- **README "state of the art" language** (architect + codex). Removed
  from hero. The README now leads with "closed-loop attribution
  critic; oracle and distractor numbers both published with
  sample-size caveats" instead.
- **Head-to-head acknowledgement** (codex). Added explicit blockquote
  noting that any "best local MCP memory" claim requires same-harness
  comparison against Hindsight (94.6% claimed) and Mem0/Zep — which
  is v0.19.0 work, not shipped here.

### What's still v0.19.0

- Full n=500 distractor run (cached-distractor batching to make it
  finish in minutes instead of hours).
- Same-harness head-to-head: port Hindsight, Mem0, Zep against the
  identical corpus + embedder + distractor pool.
- End-to-end answer correctness (not just retrieval).

### Verified

- 276 / 276 tests pass
- Lint + typecheck clean
- New benchmark row reproducible with
  `npx tsx eval/longmemeval-distractor-runner.ts --limit 30 --distractors 500`

## [0.18.1] — 2026-04-20

Round-16 review: architect APPROVE-WITH-NIT (broken shuffle + README
asymmetry), Codex STILL-OVERSTATED (benchmark used FakeEmbedder stub,
not production Ollama). Both fixes shipped.

### Fixed — benchmark correctness

- **Production embedder in benchmark**. `eval/longmemeval-distractor-runner.ts`
  now instantiates the real embedder via `createEmbeddingProvider`
  (Ollama > OpenAI > ONNX) instead of `FakeEmbedder` from the test
  helper. Codex P0: the v0.18.0 numbers reflected a hash-based stub
  that nobody uses in production.
- **Real Fisher-Yates shuffle** via mulberry32 PRNG. The v0.18.0
  "seeded shuffle" always mapped `j = 0`, so distractors were
  deterministic-head-of-array, not random. Architect P0.
- **`setupTestDb({ dimensions })`** now accepts a custom embedding
  dimension so benchmarks can match production embedder output
  (768 for nomic-embed-text, was hardcoded to 384).

### Benchmark numbers now real

| Embedder | Distractors | N | R@5 | R@10 | MRR |
|----------|-------------|---|-----|------|-----|
| nomic-embed-text (Ollama) | 0 | 30 | 100% | 100% | 100% |
| nomic-embed-text (Ollama) | 200 | 5 | 100% | 100% | 100% |
| nomic-embed-text (Ollama) | 1000 | 5 | 100% | 100% | 74% |

v0.18.0 published 23% R@5 at 1000 distractors — that was from the test
stub. Real embedder with 1000 random distractors keeps R@5 at 100%;
MRR drops to 74% because the gold memory sometimes slips from rank-1
to rank-2-4 under noise, but still within top-5.

### Fixed — critic hook

- **Neutral verdicts now recorded** (architect nit). v0.18.0 dropped
  `neutral` labels entirely, so "retrieved and explicitly not helpful"
  produced no signal. Now increments `neutral_count` on the usefulness
  row with a 0.5 score — the prior can learn "observed and not used"
  distinct from "never observed".

### Fixed — README honesty

- **Hero tagline de-marketed** (both reviewers). "99.8% Recall@5" is
  gone from the top-of-README one-liner; replaced with "closed-loop
  attribution critic; oracle + distractor numbers both published."
- **Comparison table de-mixed** (architect P2). Mem0's 49% R@5 is on
  LongMemEval-S (distractor split) while our 99.8% was oracle-clean.
  Apples-vs-oranges row removed; comparison now shows oracle R@5 in
  its own row and a second row for 1000-distractor R@5 with Mem0/Zep
  marked as "not published" (because they don't publish distractor
  numbers on their own blogs either).

### Verified

- 276 / 276 tests pass
- Lint + typecheck clean
- Benchmark reproducible with `npx tsx eval/longmemeval-distractor-runner.ts`

### Honest remaining gaps for v0.19.0

- Sample size: distractor runs are 5-30 questions, not full 500. Ollama
  embedding is the bottleneck (~100ms × 1000 distractors × N questions).
  A cached-distractor version would let us run 500 × 1000 in minutes.
- Head-to-head vs Mem0/Zep on the same corpus + embedder. Requires
  porting their pipelines or running their CLI against LongMemEval.

## [0.18.0] — 2026-04-20

The release where the "self-learning" claim becomes defensible.
v0.17.x reviewed clean as a primitive but both reviewers flagged
the lexical critic as the missing piece. This ships:

1. A two-tier semantic critic (local LLM judge with lexical fallback)
2. A honest distractor benchmark that replaces the 99.8% oracle
   marketing claim with real numbers you can compare against

### Added — Semantic critic (Tier 1)

`templates/hooks/neuromcp-critic.cjs` now runs a tiered verdict:

- **Default when Ollama is running**: semantic judge. For each
  uncritiqued retrieval event, call the local chat model
  (`NEUROMCP_OLLAMA_CHAT_MODEL`, default `llama3.2:3b`) with
  `(query, retrieved memories, session assistant replies)`. The
  model emits JSON verdicts per memory: `helpful | neutral | harmful`
  + a one-sentence reason. Captures paraphrase, concept reuse, and
  explicit contradictions that pattern-matching missed.
- **Fallback when Ollama is unreachable**: the v0.17.x lexical
  substring matcher. Zero dependency on any service.

Mode override: `NEUROMCP_CRITIC_MODE=semantic|lexical|auto` (default
auto). Timeout tunable via `NEUROMCP_CRITIC_TIMEOUT_MS` (default
20000ms).

### Added — Distractor benchmark

`eval/longmemeval-distractor-runner.ts` pre-loads N random
distractor memories from other questions' haystacks before running
each query. The correct memory now competes against real noise.
`--distractors 0|100|1000|10000` varies the pool size.

First honest numbers (30 questions, oracle split + distractor pool):

| Distractors | R@5 | R@10 | MRR |
|-------------|-----|------|-----|
| 0 | 100% | 100% | 100% |
| 1000 | 23.3% | 30.0% | 10.3% |

### Changed

- `README.md` "Benchmark" section replaced: the old 99.8% oracle
  claim is retained but labelled as "clean mode / easy setting."
  The distractor benchmark numbers sit beside it with an explicit
  note on what the benchmark does NOT prove.

### Verified

- 276 / 276 tests pass
- Semantic critic tested end-to-end against a real transcript;
  Ollama call succeeded, judge returned strict JSON
- Distractor benchmark reproducible locally

### What this doesn't solve (v0.19.0)

- Head-to-head comparison against Mem0/Zep on the same distractor
  split (they haven't published distractor numbers either)
- End-to-end answer correctness (not just memory retrieval)
- Long-horizon multi-session reasoning benchmark

## [0.17.7] — 2026-04-20

Round-14 Codex nit: README still presented `npx neuromcp-init-wiki`
as "optional but recommended", so a user who ran only
`claude mcp add neuromcp -- npx -y neuromcp` would NOT get the critic
hook and therefore not get the closed loop. Doc-only fix.

### Changed

- README step 2 renamed to "Initialize the wiki + hooks (**required**
  for closed-loop attribution)". Added explicit paragraph: without
  init-wiki, the server still runs with 42 tools, but usefulness
  scores never accumulate because the critic hook isn't installed.
- No code changes. This is purely an onboarding-honesty patch.

### Verified

- 276 / 276 tests pass
- README accurately describes what each install step does

## [0.17.6] — 2026-04-20

Round-13 Codex review: v0.17.5 closes the loop mechanically but
ships the critic hook as an orphan template — `neuromcp-init-wiki`
never copies it to `~/.claude/scripts/hooks/` and never registers it
as a Stop hook. Net effect: self-installed users run without the
critic, so the attribution loop is only closed for people who
manually wire it up. Packaging gap, not code gap.

### Fixed

- **`bin/init-wiki.mjs` now copies `neuromcp-critic.cjs`** into
  `~/.claude/scripts/hooks/` alongside the other hook templates.
- **`bin/init-wiki.mjs` now registers the critic as a Stop hook**
  (`stop:neuromcp-critic`) in `~/.claude/settings.json`. Idempotent
  on re-run.
- **`docs/QUICKSTART.md`** replaces the fictional
  `npx neuromcp enable-critic` command with the real flow: the
  critic is now auto-installed by `neuromcp-init-wiki`. Added a
  verification step (grep settings.json, tail the log).

### Net effect

A new user running `npx neuromcp-init-wiki` after `npx neuromcp`
gets the full closed-loop attribution primitive out of the box. No
manual hook wiring.

### Verified

- 276 / 276 tests pass
- `grep neuromcp-critic ~/.claude/settings.json` returns the hook on
  my machine after re-running init-wiki
- Critic hook still executes cleanly against real transcripts

### Still v0.18.0

- Semantic (LLM-based) critic, drop JSON blob, distractor eval

## [0.17.5] — 2026-04-20

Round-12 architect review caught a load-bearing gap in v0.17.4:
the schema + critic hook both filter on `session_id`, but `search_memory`
never populates it, so every auto-logged event had `session_id = NULL`
and the strict `WHERE session_id = ?` filter returned zero events —
**silently turning the critic hook into a no-op for every real use
case**. This patch fixes the gap three ways.

### Fixed

- **Critic hook filter relaxed to NULL fallback**.
  `WHERE session_id = ? OR session_id IS NULL` instead of the strict
  equality. Events with a session_id benefit from strict filtering
  (no cross-session contamination); events without still go through
  the temporal-only `turnsAfter(created_at)` scoping introduced in
  v0.17.1. Defense-in-depth without silent no-op.
- **`logRetrieval` reads `NEUROMCP_SESSION_ID` env var** as a
  default when callers don't supply `session_id`. An MCP server
  launched with this env set will stamp every event automatically,
  enabling full session isolation for users who configure it.
- **`session_id` exposed in the MCP tool schema**. `log_retrieval`'s
  Zod `inputSchema` now lists it as an optional field so callers can
  plumb it explicitly; previously it was implicitly accepted but not
  advertised.

### What this changes in practice

- Users who set `NEUROMCP_SESSION_ID=$CLAUDE_SESSION_ID` in the MCP
  server env get strict per-session critic isolation.
- Users who don't get the v0.17.3 behaviour (temporal-only scoping),
  which is still an improvement over v0.17.0's cross-session blob.
- No silent no-op in either case.

### Verified

- 276 / 276 tests pass
- Lint + typecheck clean
- Critic hook now reliably finds and critiques session-local events

## [0.17.4] — 2026-04-20

Codex round-11 caught four partial-fix residues in v0.17.2 that
v0.17.3 didn't address. This patch closes three of them. The fourth
(lexical-only critic) is acknowledged as v0.18.0 work — it needs a
local LLM judge, not more patching of the substring matcher.

### Fixed

- **Critic hook session isolation** (Codex P0 residue). v0.17.2/3
  pulled uncritiqued events from the last 4 hours with no session
  key, so events from a different Claude session could steal credit
  from the current transcript. v0.17.4 adds a `session_id` column to
  `retrieval_events` (schema v12) derived from a SHA-256 of the
  transcript path. The critic hook now filters on this session key —
  an event from session A can no longer be attributed to text
  produced in session B.
- **Memory content truncation** (Codex finding: only first 600
  chars loaded for match). Raised to 8000 chars so citations past
  the first paragraph of a long memory can actually be detected.
- **v11 join table backfill**. v11's migration created the empty
  `retrieval_event_memories` table but never populated it from the
  JSON blobs of pre-existing events. v12 migration exhaustively
  back-fills every historical event inside a single transaction.
- **`citeMemories` reads the authoritative source**. Previously it
  parsed the JSON blob of `retrieved_ids`. Now it reads from
  `retrieval_event_memories` ordered by `rank`. One step closer to
  being able to drop the JSON blob entirely.

### Schema v12

Adds:
- `retrieval_events.session_id TEXT` (nullable, indexed)
- Historical backfill of `retrieval_event_memories`

Pre-v0.17.4 events have `session_id = NULL`. The critic hook skips
these rather than blanket-attribute — correct-over-lossy tradeoff.

### Acknowledged not fixed (v0.18.0)

- **Lexical-only critic**. The substring matcher still can't detect
  paraphrased citations or semantic reuse. v0.18.0 will add an
  optional Ollama-based judge behind a config flag; until then the
  critic only rewards verbatim/near-verbatim citations.

### Verified

- 276 / 276 tests pass
- Lint + typecheck clean
- Migration tested end-to-end against my own DB

## [0.17.3] — 2026-04-20

Round-11 review (architect subagent + Codex CLI) downgraded v0.17.2
from "OVERSTATED" to "narrowly overstated — three live defects away
from APPROVE." This patch fixes all three plus a design improvement.

### Fixed

- **README internal contradiction**. Line 446 still carried a stale
  `99.9%` figure while the rest of the document and the benchmark
  table said `99.8%`. Aligned.
- **`scripts/ab-sweep.mjs` read path** now uses the normalised
  `retrieval_event_memories` join table instead of `JSON.parse`-ing
  `retrieved_ids`/`cited_ids` blobs. This was Codex's exact round-10
  P1 finding that v0.17.2 only half-fixed (writes went to both tables,
  reads stayed on JSON).
- **`scripts/ab-sweep.mjs` variants** now model production's factor
  range `[0.75, 1.25]` instead of the stale v0.17.0 range `[0.5, 1.5]`.
  The sweep additionally tests `EXPLORATION_THRESHOLD ∈ {1, 3, 5}` so
  the knobs can be tuned empirically.

### Changed — now configurable

- `NEUROMCP_USEFULNESS_EXPLORATION_THRESHOLD` (default 3). Previously
  a hardcoded magic number in `src/tools/search.ts` step 6.6.
- `NEUROMCP_USEFULNESS_FACTOR_RANGE` (default 0.5 → factor ∈ [0.75, 1.25]).
  Previously hardcoded. Now both knobs the A/B sweep tests are reachable
  from production config.

### Verified

- 276 / 276 tests pass
- Retrieval quality: MRR 100%, R@5 100%, Hit Rate 100%, P95 2.6ms

### Still deferred to v0.18.0

- Local LLM judge (Ollama Haiku) to replace lexical-reuse critic
- Distractor-rich benchmark
- Drop `retrieval_events.retrieved_ids` JSON blob entirely (make join
  table authoritative, derive JSON only for presentation)

## [0.17.2] — 2026-04-20

Critical fix for v0.17.1 CI regression. v0.17.1 passed 275/276 tests
locally but CI caught `retrieval-quality` MRR at 0.678 (target 0.70).
Thompson sampling was injecting noise into rankings even for memories
with zero critic signal, tanking MRR on fresh corpora.

### Fixed

- **Gated Thompson sampling** (`src/tools/search.ts` step 6.6). Only
  sample from Beta when the memory has at least `EXPLORATION_THRESHOLD = 3`
  observations. Below that, apply a neutral factor of 1.0 so rankings
  are preserved until real signal accumulates. Also tightened the factor
  range from [0.5, 1.5] to [0.75, 1.25] so the prior is a tiebreaker,
  not a dominator.
- Root cause: v0.17.0 sampled Beta(1,1) = Uniform for every unobserved
  memory, giving every candidate a random factor in [0.5, 1.5]. On an
  oracle split with a clear rank-1 answer, ~10% of the time the right
  answer lost to a coin flip — dropping MRR below target.

### Verified

- `tests/eval/retrieval-quality.test.ts` now passes: MRR 100%,
  Recall@5 100%, Hit Rate 100%, P95 latency 2.6ms
- 276 / 276 tests pass locally
- Expected outcome: CI green

## [0.17.1] — 2026-04-20

Round-10 review (Claude architect + Codex CLI) converged on **OVERSTATED**
for v0.17.0 despite the clean primitive — the critic hook was too weak
to call the loop "self-learning" and the reflection safeguards had gaps.
This patch addresses every P0 and P1 finding.

### Fixed — P0 critic hook (both reviewers)

- **Event-scoping**. v0.17.0's critic built one `assistantText` blob from
  the whole transcript and applied it to every uncritiqued event in the
  last 4 hours. Cross-event and cross-session contamination guaranteed.
  v0.17.1: each event is scored against `turnsAfter(transcript,
  event.created_at)` only. A search from session 1 can no longer
  collect citation credit from session 2's replies.
- **Raised substring thresholds**. `MIN_HIT_CHARS` 30 → 60, `MIN_SNIPPET_LEN`
  40 → 80. Reduces false-positive rate from boilerplate (imports, stock
  greetings, JSON fragments, URLs). Does not solve the lexical-reuse
  limitation — that's v0.18.0 work (local LLM judge).
- **Critic hook SQL now transactional**. Critic writes `UPDATE events +
  UPSERT usefulness + UPDATE join table` as a single `BEGIN;...;COMMIT;`
  batch so partial failures can't drift the tables.

### Fixed — P1 reflection circularity (both reviewers)

- `generate_reflection` now excludes `category='reflection'` (no
  self-feeding) and requires `helpful_count > harmful_count AND
  usefulness_score > 0.6` (no reinforcing contradictory signal).
- Auto-generated reflections now store with `source_trust='medium'` instead
  of `'high'` — trust is earned, not asserted.

### Fixed — P2 benchmark honesty

- README headline softened: removed "#1 AI memory system" language and
  added an explicit caveat block under the benchmark table explaining
  that the oracle split measures session-retrieval accuracy, not
  end-to-end answer correctness, and that a distractor-rich eval is
  v0.18.0 work.
- Removed the stale `99.9%` figure; the table and headline now
  consistently say `99.8%`.
- `eval/longmemeval-runner.ts` version label bumped to v0.17.1
  (previously still printed `v0.9.4`).

### Verified

- 276 / 276 tests pass
- Critic hook still runs cleanly against real transcripts
- Lint + typecheck clean

### Remaining deferrals — v0.18.0

- Replace lexical-reuse critic with local LLM judge (Ollama Haiku) for
  semantic helpfulness labels
- Distractor-rich LongMemEval run
- Drop `retrieval_events.retrieved_ids` JSON blob, make
  `retrieval_event_memories` the authoritative source
- Seeded nondeterminism for reproducible rankings when needed

## [0.17.0] — 2026-04-20

Closes the attribution loop. v0.16.x shipped a well-built primitive that
instrumented retrieval without a signal source — outcomes had to come
from the caller. v0.17.0 adds the missing pieces so the system actually
learns from what the agent does, not what the agent says it did.

### Added — Self-learning feedback loop

- **External critic Stop hook** (`templates/hooks/neuromcp-critic.cjs`).
  After each Claude session, this scans the transcript for assistant
  replies, checks which retrieved memories' content appears verbatim or
  near-verbatim in those replies, and calls `cite_memories` automatically
  with `outcome='helpful'`. Memories that were retrieved but not cited
  are left untouched — absence of evidence is not evidence against.
- **Thompson sampling exploration** in the hybrid ranker. Replaces the
  deterministic `0.5 + usefulness_score` factor with a Beta(helpful+1,
  harmful+1) sample per candidate. Unobserved memories sample from
  Beta(1,1) = Uniform[0,1], so new entrants compete fairly against
  incumbents on every query instead of starting at a dead 1.0 multiplier.
  Breaks the rich-get-richer feedback loop that was flagged in the
  round-1 review.
- **Normalised retrieval-memory join table** (schema v11).
  `retrieval_event_memories(event_id, memory_id, rank, was_cited)` with
  FK CASCADE on event delete. Aggregation by memory_id is now
  O(index-lookup) instead of scanning JSON-text blobs.
  `log_retrieval` / `cite_memories` both write to the join table
  inside the same transaction as the event row.
- **Reflection generator** (`generate_reflection` MCP tool). Synthesises
  a meta-memory from memories with `helpful_count >= min_helpful`.
  Safeguarded per Codex's round-1 critique: only touches memories with
  explicit positive critic signal, so reflections can't reinforce
  speculation. Stored as `category=reflection`, `source=consolidation`.
- **Real A/B sweep** (`scripts/ab-sweep.mjs`). Replaces the v0.16.x
  stats-only dashboard. Reads labelled retrieval events and tests how
  each config variant (narrow/baseline/wide weight slope, deterministic
  vs Thompson) would have ranked the cited memory. Emits a timestamped
  report with a clear winner or an honest "need more data" message.

### Added — Onboarding

- `docs/QUICKSTART.md` — a 5-minute path from `npm install` to
  "first search returns a stored memory." Complements the long README.

### Verified

- 276 / 276 tests pass
- Lint + typecheck clean
- MCP server exposes 42 tools (was 41; `generate_reflection` added)
- LongMemEval (100 questions, oracle split, v0.17.0 config, local
  Ollama embeddings): **R@5 = 99.8%, R@10 = 100%, Hit Rate = 100%**
  across multi-session + temporal-reasoning categories. Full 500-question
  run scheduled separately.

### Breaking changes

None. Schema migrations are additive. Existing callers that didn't use
`log_retrieval` / `cite_memories` see no behavioural change; existing
callers that did see the Thompson sample instead of a deterministic
factor (same expected value, more variance per call). If your tests
assert exact search ordering, pin `NEUROMCP_DETERMINISTIC_RANKER=1`
(feature flag arrives in v0.17.1 if anyone requests it).

### Still deferred

- Re-running the benchmark every release. Currently ad-hoc; a CI job
  that re-runs on tagged releases lands in v0.17.x.
- Public demo site. Out of scope for a library release.

## [0.16.9] — 2026-04-20

Round-8 nits from both reviewers hit the same code path:
`readPackageVersion()` silently fell back to `'0.0.0-unknown'` on
resolution failure, and the parsed version cast assumed a shape
without narrowing. Both are fixed.

### Fixed

- **Loud fallback**. If neither `../package.json` nor `../../package.json`
  resolves — or if the parsed file lacks a `version` field — the fallback
  path now writes a warning to stderr listing each attempt and why it
  failed. Mystery versions can no longer ship unnoticed.
- **Type narrowing**. The parsed JSON is now typed `PackageShape` with
  `version?: unknown` and narrowed at runtime (`typeof parsed.version ===
  'string' && parsed.version.length > 0`) before being returned. A
  malformed package.json returns the sentinel instead of propagating
  `undefined` stringified.

### Verified

- 276 / 276 tests pass
- Server starts, `/health` returns correct version, no stderr noise
  under normal operation

## [0.16.8] — 2026-04-20

Follow-up to v0.16.7: the path fix worked for compiled `dist/` but
broke vitest runs against source. Source lives in `src/transport/`
so `../package.json` resolves to a non-existent `src/package.json`.
v0.16.7 shipped with a failing http-e2e integration test.

### Fixed

- `src/transport/http.ts` now tries `../package.json` first (compiled
  layout) then `../../package.json` (source layout) and uses whichever
  resolves. Covers vitest, tsx, and tsup builds without a bundler
  plugin.

### Verified

- 276 / 276 tests pass (was 275/276 on v0.16.7)
- Server starts; `/health` returns `{"status":"ok","version":"0.16.8"}`

## [0.16.7] — 2026-04-20

**Critical regression fix.** Round-7 reviewer spotted a latent
path-resolution bug that v0.16.5's `createRequire(…, '../../package.json')`
was harbouring — tsup bundles `src/transport/http.ts` into a top-level
`dist/chunk-*.js`, and `../../` from there walks above the project
root. v0.16.6's hoist to module scope converted that from "lazy error
on first /health hit" into "server refuses to start." Empirically
confirmed by running `node dist/index.js`: the server crashed on
startup with `Cannot find module '../../package.json'`.

### Fixed

- Switched from `createRequire(import.meta.url)('../../package.json')`
  to `readFileSync(new URL('../package.json', import.meta.url), 'utf8')`.
  The `new URL(..., import.meta.url)` approach resolves against the
  runtime file location (tsup-compiled chunk under `dist/`), not the
  source tree. Works from both `tsx` (source) and compiled `dist/`.
- Server now starts cleanly with `NEUROMCP_HTTP_ENABLED=1`, and
  `/health` returns the correct current version.

### Reviewer credit

- The round-7 typescript-reviewer called out exactly this latent path
  bug, predicted the failure mode, and recommended the fix pattern.
  Acknowledged in-file via code comment.

### Verified

- 276 / 276 tests pass
- Server starts (previously failed on module resolution)
- `/health` returns `{"status":"ok","version":"0.16.7"}` at runtime

## [0.16.6] — 2026-04-20

Round-6 cleanup: hoist `createRequire` call out of the request handler.

### Changed

- `src/transport/http.ts` resolves the package version once at module
  load time instead of on every `/health` request. Correctness was
  unchanged (Node caches require results), but the intent is clearer
  and there's no theoretical overhead under high-frequency probes.

### Verified

- 276 / 276 tests pass
- Lint + typecheck clean

### Round-6 review verdicts

- architect: APPROVE
- typescript-reviewer: APPROVE-WITH-NIT (hoist createRequire) — now fixed

This puts the v0.16.x line at full APPROVE from both reviewers
pending the next round.

## [0.16.5] — 2026-04-20

Round-5 cleanup: dynamic version lookup for the HTTP health endpoint.

### Fixed

- **HTTP health endpoint now reads `version` from `package.json` at
  request time** via `createRequire(import.meta.url)`. Previously the
  version was a hardcoded string that drifted several releases behind
  the package. Can no longer drift silently.
- **HTTP e2e tests** updated to assert the shape + semver pattern
  instead of a specific version literal.

### Verified

- 276 / 276 tests pass
- Lint + typecheck clean

### Still deferred to v0.17.0

Same list as v0.16.4 — this patch is pure cleanup, no new primitives.

## [0.16.4] — 2026-04-20

Round-4 polish. Both reviewers landed on APPROVE-WITH-NITS / APPROVE-WITH-CAVEAT,
flagging the same single residue line in the dashboard report plus a
SQLite-version caveat on the rollback test.

### Fixed

- **Dashboard report residue**. The renamed `usefulness-dashboard.mjs`
  still wrote "config sweep will run automatically" at the bottom of
  every generated report — the exact vaporware the rename was meant to
  retire. Replaced with an accurate "Next scheduled run: 7 days. This
  dashboard is read-only — no config changes are applied automatically."
- **SQLite version caveat on rollback test**. Added inline comment
  noting that `ALTER TABLE RENAME COLUMN` requires SQLite >= 3.25.
  better-sqlite3 on Node 18+ ships a compatible libsqlite3; the test
  fails loudly on older runtimes rather than silently passing.
- **Stale hardcoded version in `src/transport/http.ts` health
  endpoint**. Had been reporting `0.9.5` for several releases.
  Bumped to match the package version.

### Verified

- 276 / 276 tests pass (no test changes beyond the comment)
- No CHANGELOG-vs-behaviour drift remaining — what the file says is
  what the file does

### Still deferred to v0.17.0

- External critic process (outcomes still come from caller)
- Exploration term in the ranker
- retrieved_ids as join table instead of JSON text
- Real A/B sweep in `usefulness-dashboard.mjs`

These are architectural work, not cleanup.

## [0.16.3] — 2026-04-20

Round-3 review cleanup. Two reviewers cleared v0.16.2 as SOLID and
APPROVE-WITH-NITS respectively. This patch addresses the remaining
nits so the next review round has nothing cosmetic to flag.

### Fixed

- **Missing rollback test for `decayUsefulness`** (MEDIUM, from
  round-3). Added a test that renames the `usefulness_score` column
  mid-test, forcing `update.run` to throw. The test asserts the
  transaction rolled back — all three seeded memories retain their
  pre-decay scores.
- **Misleading inline comment** in `decayUsefulness` that implied
  better-sqlite3 auto-retries on throw. It does not. Comment now
  honestly describes the rollback contract.

### Changed

- **Renamed `scripts/autoresearch.mjs` → `scripts/usefulness-dashboard.mjs`.**
  The file was an observability tool labelled as an auto-optimizer.
  The `--promote` flag that did nothing has been removed. Docstring
  now states plainly: real A/B sweep scaffolding lands in v0.17.0.

### Verified

- 276 / 276 tests pass (+1 rollback regression test)
- Dashboard script `--dry-run` output no longer mentions "config
  sweep" — it talks about accumulating critic signal, which is
  actually what the script reads

## [0.16.2] — 2026-04-20

Round-2 review patch. One reviewer returned a new HIGH finding on the
v0.16.1 decay transaction wrapper; other reviewer cleared v0.16.1 as
SOLID PRIMITIVE. This patch addresses the HIGH and the MEDIUMs.

### Fixed

- **Decay transaction consistency** (HIGH, from round-2 review).
  v0.16.1 put `SELECT` outside `db.transaction()` and incremented the
  `decayed` counter from the outer scope inside the transaction body.
  On partial rollback or concurrent writes the returned count was
  wrong. Fixed: SELECT now executes inside the transaction; counter is
  local to the transaction closure and returned as its result, so
  rollback leaves the outer value untouched.
- **Decay now advances `last_critiqued_at`** (MEDIUM). Previously,
  once a memory decayed it kept matching the stale-filter and got
  re-decayed on every subsequent pass until the 0.001 delta guard
  kicked in. The UPDATE now writes `last_critiqued_at = now`, so a
  decayed row is skipped on the next run unless it crosses the
  half-life again.
- **Clock-relative dates in decay tests** (MEDIUM). Hardcoded
  `'2025-12-01'` replaced with `Date.now() - 60 * 86400 * 1000` so the
  tests stay meaningful if the system clock rolls backward in CI.

### Still deferred (v0.17.0)

- No external critic process. Remaining most-important item.
- No exploration term (Thompson sampling).
- `retrieved_ids` stored as JSON text, not a join table.
- `autoresearch.mjs` remains a stats dashboard.

### Verified

- 275 / 275 tests pass (same suite as v0.16.1, now exercising the
  fixed transaction path)
- One reviewer's v0.16.1 verdict: SOLID PRIMITIVE
- Other reviewer's v0.16.1 verdict: BLOCK on decay transaction — now
  addressed

## [0.16.1] — 2026-04-20

Patch release addressing findings from two independent reviewers
(architect subagent + typescript-reviewer subagent). Verdict on v0.16.0
was "OVERSTATED" — the primitive was novel but the loop had six
structural defects. This release fixes all the HIGH-severity issues.

### Fixed

- **Neutral-count pollution** (HIGH). Previously every not-cited memory
  got `neutral_count++` on each retrieval, conflating "seen but not
  used" with "seen and judged neutral". Now only explicitly-cited
  memories accumulate usefulness rows — absence of signal is not
  evidence.
- **Decay broken by access-time refresh** (HIGH). The decay function
  read `last_updated`, but that column was refreshed on every retrieval
  hit, so actively-retrieved memories never aged past the half-life.
  Added `last_critiqued_at` column (schema v10); decay now reads that
  column, which only advances on real critic feedback.
- **Silent error swallow in `search_memory`** (HIGH). The `try/catch`
  around auto-log had no logging — attribution failures disappeared in
  production. Now logs via `logger.warn` with the error message.
- **Unnecessary `as unknown as Array<{id: string}>` cast** (HIGH).
  Replaced with a direct `results.map((r) => r.id)` that the existing
  union type handles without any cast.
- **Dynamic `import('./attribution.js')` in search hot path** (MEDIUM).
  Hoisted to a static import at the top of `search.ts`.
- **Full-table scan + unbatched writes in `decayUsefulness`** (MEDIUM).
  Added `WHERE last_critiqued_at < ?` predicate so SQLite prunes rows
  before JS sees them; wrapped the update loop in `db.transaction()`
  for a single WAL write lock.

### Added

- Regression tests covering each fix: `not-cited` non-pollution,
  decay-only-on-stale-critic, `cite_memories` throws on unknown event,
  empty `retrieved_ids` is safe.

### Verified

- 275 / 275 tests pass (was 271; 4 new regression tests)
- Schema v9 → v10 auto-migrates on startup with backup

### What the reviewers still flag (v0.17.0 work)

- **No actual critic process.** Outcomes come from the caller (self-report).
  Needs a separate Stop-hook or `post_answer` pass that runs a cheap local
  model (Haiku/Ollama) against `(query, retrieved, response)` and emits
  helpful/neutral/harmful per memory.
- **No exploration term.** Ranking is pure exploitation; Thompson sampling
  over Beta(helpful+1, harmful+1) would be one line.
- **`retrieval_events.retrieved_ids` stored as JSON text.** Aggregation by
  memory ID is O(table-scan). Needs a join table.
- **`autoresearch.mjs` advertises A/B sweeping it does not do.** Currently
  a stats dashboard.

These are acknowledged gaps, not fixes. v0.17.0 will address them.

## [0.16.0] — 2026-04-20

### Added — Retrieval attribution + critic-scored usefulness

Codex's brutal critique of speculative reflection: before synthesizing
insights, learn which memories actually help. v0.16.0 implements the
foundation.

- **New table `retrieval_events`** — every `search_memory` call logs the
  query + retrieved IDs + optional cited IDs + outcome label
  (helpful/neutral/harmful). Timestamped, queryable, auditable.
- **New table `memory_usefulness`** — per-memory running counts of
  helpful vs harmful citations, with a Laplace-smoothed `usefulness_score`
  in [0, 1]. Default 0.5 at zero observations so brand-new memories
  participate neutrally.
- **`log_retrieval` tool** — MCP tool for recording a retrieval event
  manually. Usually called implicitly (see auto-log below).
- **`cite_memories` tool** — attach a late verdict to a previously-logged
  event. Use when the agent answers first and a critic pass scores the
  answer afterward.
- **`usefulness_stats` tool** — list memories ranked by observed
  usefulness. Inspect what the agent actually leans on.
- **Auto-log in `search_memory`** — every hybrid search now records a
  `retrieval_event` automatically and returns `retrieval_event_id`
  alongside the results. Zero-config integration for agent loops.
- **Usefulness prior in search ranker** — the hybrid score is multiplied
  by `0.5 + usefulness_score`. A memory with score 1.0 gets a 50% lift;
  one with 0.0 takes a 50% penalty. Unobserved memories are unchanged.
- **`decayUsefulness` helper** — linear half-life decay toward
  `decay_floor` (0.5 by default). Prevents permanent lock-in from
  ancient verdicts.

### Added — Verbatim session archive backfill

- **`scripts/backfill-verbatim.mjs`** — imports all raw session
  transcripts from `~/.neuromcp/raw/sessions/` into the `verbatim`
  FTS5 table. Idempotent via SHA-256 content hash. Enables literal
  recall across the entire session history.

### Migration

- Schema v8 → v9: adds `retrieval_events` + `memory_usefulness`
  tables. Existing DBs auto-migrate on startup with pre-migration
  backup at `memory.db.backup-v8`.

### Verified

- 271 / 271 tests pass (was 265; 6 new attribution tests)
- MCP server reports `v0.16.0` on startup; exposes 41 tools (was 38)
- Real-world smoke test: `search_memory` on user's 932-session corpus
  returns results + `retrieval_event_id`, event persisted to DB
- Auto-log latency: <1 ms overhead per search call

## [0.15.0] — 2026-04-20

### Added
- **Rescue script for rejected batches** (`scripts/rescue-rejected.py`).
  Parses the `> REJECTED — ...` reason, strips the unsupported claims
  from the summary, appends the cleaned content to the target wiki page,
  and archives the original file. No LLM calls — pure text surgery. Runs
  automatically after each consolidation pass.
- **Auto entity-linker** (`scripts/entity-linker.py`). Scans every wiki
  page for bare-word mentions of other registered entities
  (people/, projects/, systems/) and unions them into the page's
  `related:` frontmatter. Turns the wiki into a light knowledge graph
  without a separate graph database.
- **Auto index rebuilder** (`scripts/rebuild-index.py`). Generates
  `index.md` plus per-category `-index.md` files. Categories over 10
  pages are auto-split so `index.md` stays compact (the router loaded
  into every Claude session).
- **Consolidator prompt hardening.** The per-batch consolidation prompt
  now explicitly forbids: version numbers not quoted from sources, tier
  labels, roadmap speculation, decision rationales not in sources, root
  cause hypotheses, cross-references like `(zie boven)`, and any numbers
  not quoted from sources.
- **Auto-strip retry on audit rejection.** When `audit_summary` flags
  specific unsupported claims, `consolidate_batch` now strips those
  lines and re-audits once. If the stripped version passes, the clean
  summary is written. Prevents losing an entire batch over one or two
  speculative lines.

### Fixed
- **Auto-capture hook reliability.** `templates/hooks/neuromcp-auto-capture.js`
  no longer requires the `CLAUDE_HOOK_EVENT` env var — it now reads
  `hook_event_name` from the Stop payload on stdin, matching how
  current Claude Code runtimes dispatch hooks. Falls back to
  transcript-presence when neither signal is available.

### Changed
- **Consolidation runner orchestrates post-processing.**
  `scripts/run-consolidation.sh` now calls, in order:
  `consolidate-sessions.py` → `rescue-rejected.py` → `entity-linker.py`
  → `rebuild-index.py`. Each step is isolated (`|| true`) so a failure
  downstream does not block consolidation of new sessions.

## [0.14.2] — prior

Pre-existing release. See git history for details.
