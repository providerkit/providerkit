Entry point for AI agents working on this repo.

# providerkit

**`@providerkit/core` is the layer under an LLM agent loop.** It handles provider calls and failures,
not agent orchestration, prompts, memory or graphs.

`agents/` is the separate, experimental `@providerkit/agents` package. It uses core's public exports
for agent execution and workflows. Application prompts, authorization and retention stay with
the app; durable execution uses the host's existing run service, not a new scheduler.

`react/` is the separate, experimental `@providerkit/react` package. It
provides browser state, React hooks and optional chat components. The display protocol is
React-free; the server projector exposes only allowlisted display data. Components receive plain
data and callbacks, so an app can keep its existing state owner. Tailwind is not required.

`native/` is the separate, experimental `@providerkit/native` package, for React Native apps on
`@providerkit/react`'s client. The app passes in its stream reader, its API client, its
AsyncStorage, AppState and NetInfo, so the package depends on none of them.

MIT · open source · `providerkit.dev`

> **Before touching anything under `site/`, read [`site/DESIGN.md`](site/DESIGN.md).**
>
> It is the built design system, written from the shipped pages rather than ahead of them. Its
> last two sections, Landing and Decisions behind the site, hold the committed direction, what
> must **not** come back, and the agent-channel decisions: read them for _why_ a rule exists,
> and the rest for _what_ the rule is.

## Why it exists

Extracted from five private production codebases that had each independently grown the same
layer — roughly **9,100 lines solving one ~2,000-line problem**, spanning three generations of
the same idea: abstract classes with per-vendor subclasses (3,266 lines, the oldest), two
seams typed against OpenAI's own parameter types, and two newer ones — a provider-neutral
seam, and a fetch-only transport built to survive MV3.

The duplication was actively expensive. On one day in September 2026 two of them shipped the
same five fixes independently (idle watchdog, `AbortSignal.any` bridging, TTFT, OpenRouter
route pin, per-call effort). Three separate 60-second idle watchdogs existed, identical to the
constant. Five error classifiers existed, **each holding knowledge none of the others had** —
which is the single highest-value merge in the package.

The source repos are private and are not named here; nothing about the package depends on
knowing which they were.

## Layout

```
providerkit/            ← repo root (this folder), git root
├── core/               ← the npm package `providerkit`
│   ├── src/
│   └── test/
├── agents/             ← separate experimental `@providerkit/agents`, using core's public API
├── react/              ← experimental chat hooks, display protocol and optional components
├── native/             ← experimental React Native transport, storage and app state, on react's client
├── site/               ← providerkit.dev — Astro + Starlight, open source
│   └── src/content/docs/  ← the docs, as plain markdown (guides/ is hand-written,
│                             reference/ is TypeDoc output and gitignored)
├── brand/              ← the mark, the OG card, and generate.ts — see brand/README.md
├── .github/workflows/  ← CI, and Cloudflare Pages deploy for providerkit.dev
├── README.md           ← the pitch; single source of truth, copied into core/ on publish
└── LICENSE             ← same
```

`core/` names its ROLE in the repo, not an npm scope. If adapters ever split for bundle
size they become `@providerkit/gemini` siblings; `core/` stays put.

## Commands

```bash
bun install                  # workspace root

cd core
bun run test                 # vitest, 1,644 tests
bun run typecheck
bun run lint
bun run build                # tsc → dist/, ESM only

cd site
bun run dev                  # needs `cd ../core && bun run build` first
bun run build
```

Root shortcuts: `bun run test`, `bun run build`, `bun run dev:site`.

`core` compiles with TypeScript 7 (`tsc`), and lint is oxlint: one `.oxlintrc.json` at the root, which every
`lint` script reads (`oxlint -c ../.oxlintrc.json`, since oxlint does not look for a config upward).
`site` keeps `typescript` 5.9.3 on purpose: `astro check` and TypeDoc call the TypeScript compiler API, which
TypeScript 7 does not ship. Move it when both do.

## Naming and publishing — decided

- **npm: `@providerkit/core`.** The bare name is permanently unavailable — npm rejects it
  with a 403, "too similar to existing package provider-kit". That check normalizes
  punctuation, so `providerkit` and `provider-kit` are the same name to the registry and
  no appeal changes that. The scope was already reserved, so this costs nothing but the
  extra characters. Scoped packages publish restricted by default; `publishConfig.access`
  is set to `public` so a release can't silently go private.
- **`core/` is the role, not the identity.** If adapters ever split for bundle size they
  become `@providerkit/gemini` siblings — same scope, no rename, no broken links.
- **One core package, many entry points, decided (v1).** `@providerkit/core` serves chat from `.`,
  and the rest from subpaths: `./zod`, `./decisions`, `./speech`, `./transcription`, `./auth`. Within the
  provider layer, a new capability is an entry point first, never a package. The reasons are measured or recorded: an app that only
  chats pays 1.46 KB for the speech preset rows and nothing for the speech code; a capability in
  its own package could only reach the shared transport, `ProviderError`, error classification
  and preset table by making them public API that core could never change again; every extra
  package is another version an adopter must move in step (the kit's AGENTS.md describes the
  second copy that appears when two carets drift); and renaming `core` breaks every adopter.
  A subpath can be marked experimental while `.` stays stable, so v1 is one semver surface.
- **When a capability becomes its own package.** Only when one of these is true: it needs a
  dependency core must not carry (a native or WASM library; React bindings, which are already
  reserved for `@providerkit/react`); its release cadence or owner differs; or an unused copy of
  it costs a chat-only bundle more than about 12 KB minified. Then it follows the rule above:
  a sibling in the same scope that imports core's PUBLIC exports only, so whatever it needs
  becomes public API first. `core/` stays put.
- **Keep each capability split-ready.** Speech, transcription, decisions, zod and auth import the shared modules
  (types, errors, transport, presets, attribution) and never each other's files. oxlint
  enforces it (`no-restricted-imports` in `.oxlintrc.json`), so a split stays a folder move.
- **The agent layer is separate.** `@providerkit/agents` composes core's public API; it does not
  split any provider capability. Its main entry stays portable. The optional durable-run binding
  stays on its own export and uses a host-supplied run service. Build and release the standalone
  SDK before any app migration; app-specific adoption is separate work.
- **The React layer is separate.** Hook imports load no styles, Markdown parser or agent engine.
  `/protocol` contains portable display data and reduction; `/agents` projects trusted server
  state into that data. Do not send raw execution snapshots, reasoning or tool arguments to a
  browser. The app still owns authorization, uploads, retention and approval decisions. UI CSS
  is scoped and opt-in, with no global reset or required Tailwind setup.
- **The native layer is separate.** `@providerkit/native` imports `@providerkit/react`'s root
  entry and `/protocol`, and nothing else from providerkit: `/sse` reads fetch streams React
  Native lacks, `/ui`, `/markdown` and `styles.css` need the DOM, and agents cannot run on Hermes.
  It takes no `@gusnips`, AsyncStorage, NetInfo, react-native-css or Tailwind dependency: the app
  passes in its storage, its network state and its stream reader, and the kit may depend on
  providerkit, never the reverse. It adds no reconnect loop: the client already reattaches from
  its cursor. React Native 0.86's `AbortSignal` is a polyfill with `aborted` and the abort event
  only, so do not use `reason`, `throwIfAborted` or `AbortSignal.any`. A file with tested logic
  imports no `react-native`, because Node cannot load React Native's Flow source. `.oxlintrc.json`
  holds the import and global rules.
- **GitHub: org `providerkit`, repo `providerkit/providerkit`.** An org rather than a personal
  repo, so maintainers can be added later without a transfer.
- Release scripts match the other packages in `dev/packages`:
  `bun run release:patch|minor|major`. They live in `core/` (that is where the version and
  publish happen) and the root mirrors them as `bun run --filter @providerkit/core …`
  passthroughs, so a release never needs `cd core`. `prepublishOnly` runs lint → typecheck →
  build → `sync:docs` (which copies the root README and LICENSE into `core/`, so they
  are tracked once and `.gitignore`d inside `core/`).

- **Site deploys to Cloudflare Pages** on push to `main`, project `providerkit`. Needs
  `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repo secrets. providerkit.dev is
  pointed at it and serving.
- **The repo must be public.** A free npm org can only host public packages, and a free
  GitHub org only gets unlimited Actions minutes on public repos. It is MIT anyway.

## State

**Built and tested** (1,644 tests; typecheck, lint, build, and the MV3 guard all clean):

| Module                         | What it holds                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `types.ts`                     | the seam — messages, tools, chunks, usage, `stripReasoning`                                 |
| `turn.ts`                      | `collectTurn`: a stream into the message to append; `drainStream` on it                     |
| `hosted.ts`                    | tools the vendor runs: neutral types, the refusal check, citations, replay fit              |
| `errors.ts`                    | **the merged classifier** — 13 kinds named by what fixes them                               |
| `retry.ts`                     | full-jitter backoff, Retry-After, stream retry, backup-model walker                         |
| `watchdog.ts`                  | 60s idle on bytes, 300s progress on chunks; `withWatchdog`                                  |
| `gate.ts`                      | at most N calls at once per connection, first in first out; `withGate`                      |
| `usage.ts`                     | cost arithmetic (rates stay with the caller)                                                |
| `transport.ts`                 | fetch + the error envelope, `parseSseStream`, and the no-replay rule for paid calls         |
| `tool-args.ts`                 | truncation salvage + double-escape healing                                                  |
| `tool-markup.ts`               | tool calls a model wrote into its text, stripped as the stream arrives                      |
| `tools.ts`                     | validated, cancellable, time-bounded tool calls + registry                                  |
| `schema.ts`                    | clamp overflow to advertised bounds                                                         |
| `context.ts`                   | `needsCompaction`, `pickCut`, `applyCompaction`, and `repairHistory`                        |
| `providers/anthropic.ts`       | Anthropic shape                                                                             |
| `providers/openai.ts`          | OpenAI shape (serves OpenRouter, DeepSeek, GLM, Kimi, Groq, …)                              |
| `providers/responses.ts`       | OpenAI Responses shape, incl. the ChatGPT subscription backend                              |
| `providers/gemini.ts`          | Gemini REST/SSE — no SDK, thought signatures, thoughts billed as output                     |
| `key-pool.ts`                  | rotating keys — free round-robin then paid, `withKeyPool` decorator                         |
| `registry.ts`                  | providers and keys set up once; `get(ref)` builds gated, watched chains                     |
| `rate-limit.ts`                | which subscription window bound (5h / weekly / monthly) and when it resets                  |
| `zod.ts`                       | `@providerkit/core/zod` — optional peer, typed tools                                        |
| `decisions.ts`                 | `@providerkit/core/decisions`: typed questions, five hosts and live model discovery         |
| `speech.ts`                    | `@providerkit/core/speech`: text to one audio clip, on its own entry point                  |
| `speech-core.ts`               | the speech types, `SpeechError`, and the byte checks (`readWav`)                            |
| `providers/*-speech.ts`        | the OpenAI-shaped, Gemini, ElevenLabs and Deepgram speech wires, and `createSpeechProvider` |
| `transcription.ts`             | `@providerkit/core/transcription`: one recording to its text, on its own entry point        |
| `transcription-core.ts`        | the transcription types, `TranscriptionError`, the pre-request checks, audio codes          |
| `providers/*-transcription.ts` | the Deepgram and OpenAI-shaped wires, and `createTranscriptionProvider`                     |
| `auth/`                        | `@providerkit/core/auth` — sign-in flows and `tokenSource`, fetch only                      |

Scope of `auth/`: it signs in and refreshes. Token storage and sign-in screens stay in the app.

Plus `test/golden.test.ts` — the cross-vendor conformance matrix. Not a module: the one place
the four adapters are asked the same question, on recorded wire bytes, and have to agree.

**Not built yet:** nothing in the extraction's scope. Every concern the plan named is in,
verification included.

## Invariants — do not regress these

Each cost someone a production incident. The tests pin them; if one fails, a lesson is being
un-learned.

1. **Retry a stream only while nothing has been emitted.** Past the first chunk the stream is
   committed — a retry replays tokens the reader already saw. Same rule governs the
   backup-model walker (the oldest of the five did _not_ have this, and would restart an answer in
   another model's voice mid-render).
2. **The watchdog aborts its OWN controller**, bridging the caller's via `AbortSignal.any`.
   That is what keeps a user's Stop (never retried) distinguishable from our timeout (retried,
   with the one exception below). `AbortSignal.any` also catches the already-aborted race no
   listener can. It runs **two clocks**, and neither can stand in for the other: idle (60s)
   counts any byte once the response started, keep-alives included, so a provider that pings
   while it buffers a long tool call lives; progress (300s) counts chunks from the POST, so a
   route that only pings still dies, and a backend that withholds its headers while it thinks
   (the ChatGPT backend, for minutes) is not re-sent into the same deadline. One clock on chunks
   killed the first; one clock on bytes never kills the second. **A progress timeout that fires
   before the response started is not replayed**: it carries `shouldRetry: false`. That wait is
   a backend thinking with its headers held back, so a replay sends the same prompt into the
   same 300s and pays for the reasoning again, up to three times; cc-proxy never replays slow
   headers. Its kind stays `timeout`, so a fallback pool still moves on to the next candidate.
   Once the response started (`sawActivity`: the headers, a keep-alive, a chunk), a timeout is
   retried as before, while nothing was emitted.
3. **Body outranks status for the 4xx family**, and within it context › entitlement › quota ›
   auth. Each earlier fix is useless for the later ones. Swap two and the suite fails.
4. **Anthropic usage must be reconciled.** Its `input_tokens` EXCLUDES cache reads/writes;
   the OpenAI shapes report a cached subset INSIDE the prompt count. Unreconciled, an
   Anthropic prompt reads ~10× small — wrong in the ledger and wrong again in compaction.
5. **`stream_options.include_usage` is not optional** on the OpenAI shape. Without it no
   usage arrives and every call silently costs zero.
6. **`pickCut` never splits a tool call from its result** (providers 400 on the orphan — the
   exact failure compaction was called to avoid), never cuts into the system prompt, and
   always keeps the newest message.
7. **A failing tool is data, not an exception.** `invoke` returns an outcome the loop feeds
   back so the model can self-correct. Only a caller's abort escapes.
8. **No Node built-ins, no `process`, no `Buffer`, no vendor SDKs** anywhere in `core/src`.
   That is what keeps MV3, Workers and Deno working. Guard:
   `grep -rE 'from "node:|require\(|\bprocess\.env|\bBuffer\b' core/src`
9. **Price tables never ship here.** Volatile data on a vendor's schedule; a wrong number in
   a library is a wrong number in everyone's ledger. Callers pass `ModelRate`.
10. **Four adapters, one answer.** The same turn on four wires assembles into the same text,
    reasoning, tool calls, usage and finish reason; the same failure classifies the same way.
    `test/golden.test.ts` is that check — a divergence passes four green per-adapter suites and
    breaks the app that switches provider. It is also the only suite fed BYTES the way a socket
    delivers them (mid-frame reads, CRLF split across a read, keep-alives, `[DONE]`), which is
    where three of its four findings came from.
11. **A failure inside a 200 is still a failure.** An SSE response commits to 200 at its headers,
    so a throttle landing after them arrives as a body payload. Unread, the turn ends as a
    successful zero-token completion: nothing retries, nothing logs, no key rotates. One
    `streamError` for all four shapes. Its sibling: **a stream that closes before its turn
    did is a failure too** — no finish, no terminal event, no `[DONE]` throws `streamCut`
    (`network`) after what was delivered, on all four. A quiet null finish is honest, and no
    caller reads it.
12. **A value the caller set must not produce the request they'd get by saying nothing.**
    `effort: "none"` was a no-op on the OpenAI dialect and on Responses: both emitted the field
    only for graded levels, so "do not think" and "I never asked" were the same bytes — and the
    model's own default is `medium` on everything older than GPT-5.1. The caller then caps
    `maxTokens`, the turn spends its whole allowance on invisible reasoning, and it comes back
    empty with a length finish that reads as a model failure. This is the sibling of the lesson
    below about an adapter ignoring an option, and the harder one to see: nothing is ignored,
    the mapping is just silently lossy. `golden.test.ts` now asks all four shapes to refuse
    thinking and checks that silence does NOT refuse it, on all four. Anthropic was the exception
    while its models defaulted to off. From Claude 5 on they think unless told not to, and some
    cannot be told at all, so the adapter spells `none` per model id (documented, Anthropic's
    per-model table, read 2026-09-27) — `disabled`, nothing, or the lowest effort.
13. **Reasoning is not an answer.** `requireContent` counts text or a tool call, never thinking
    alone. It counted reasoning until 0.17.0, so a review capped at 2,048 tokens on a
    high-effort model thought for all 2,048, answered `""`, and passed as a success 22 times in
    a row in production; the app's JSON parse failed with nothing to say why. Reasoning still
    streams live, so a reader watches the model think. An empty turn with a `length` finish is
    `invalid`, not `overload`: the cap is the caller's, so a retry or a backup model meets the
    same cap and fails the same way, and cooling a model down for it punishes the wrong party.
14. **History repair has no side effects and never moves an earlier byte.** All four adapters
    run `repairHistory` on every request they send. The same input gives the same bytes, an id
    depends only on the messages before it, and repair never makes up a random id, so a longer
    history repairs into the shorter one's bytes plus what is new. The prompt cache is a prefix
    cache: one earlier byte that changes between sends, and every turn after it re-bills the
    whole conversation. Claude Code minted new ids on every resume, and its transcripts grew
    exponentially. That is why an empty id becomes `call_{message}_{call}` rather than
    `normalizeToolId`'s random fallback, and why a reused id is renamed against the ids before
    it, never the ones after. `golden.test.ts` sends one broken history twice on all four wires
    and wants the same bytes both times.
15. **A gate slot is taken on the first read and released exactly once**, when the stream ends,
    throws or is returned, or when its signal aborts. A slot leaked by an abandoned stream starves
    its connection for the life of the process, with no error anywhere: it serves one call fewer,
    then none. The abort is the case a `finally` cannot cover, because a consumer that holds a
    stream and stops reading never reaches it. Released twice, a slot lets one call in past the
    cap. `gate.test.ts` ends a stream every way a stream can end and checks the count after each.

16. **A paid synthesis or transcription is never replayed.** A chat stream retries only while
    nothing was emitted, because a failed stream has cost nothing. A speech or transcription reply
    arrives whole, so that rule has nothing to hold on to: a timeout or a dead socket can land
    after the vendor started billing. `synthesize()` and `transcribe()` each send one HTTP request.
    A timeout, a lost socket, a 5xx and anything unclassified carry `shouldRetry: false`
    (`noReplay` in `transport.ts`, applied in one place for both, so a new failure path or a new
    capability cannot forget it). The vendor's own `x-should-retry: true` does not undo that: it
    says a resend is fine for the vendor, not that the first call went unbilled. A 429 stays
    retryable because it refused before doing any work, and the header is believed there. No
    fallback model, no second key, no token-renewal replay. `speech.test.ts` and
    `transcription.test.ts` count the fetches on every failure.
17. **Audio is labelled by its bytes, not by the request.** Servers ignore `response_format`, so
    `format` comes from the signature (WAV, FLAC, Ogg Opus, mp3, ADTS AAC), and an empty body, a
    JSON body or bytes nobody recognises is an error. Rate, channels and duration are stated only
    when a header or the request states them, never estimated. Raw PCM has no signature, so it is
    accepted only when PCM was asked for. A WAV whose header does not check out is still `wav`,
    with no numbers.
18. **A speech error keeps no vendor words.** A vendor error can echo the text that was sent, and
    sometimes the key. The error is classified from the status and the body (invariant 3 still
    holds), then the body and message are dropped: it keeps `kind`, `status`, `code` and the retry
    hints. A reply that arrived but is unusable keeps the usage the provider billed for it
    (`SpeechError.usage`), because the charge happened. A failed send keeps no `cause` and names
    only the host: a runtime that refuses a header quotes its value, key included. A key outside
    printable ASCII is refused before any request (`key_invalid`).
    A transcription error is the exception, and keeps the vendor's words: what was sent is audio,
    which no error repeats, and the words name the fix ("Invalid file format"). The key rule holds.
19. **A hosted tool is the vendor's work, never ours.** Each `hostedTools` entry is sent or refused
    before any request, never dropped: a gateway that ignores a tool it doesn't know answers
    unsearched, on the happy path, the failure `fileRefused` exists for. A field the wire can't
    apply (a domain filter, a use cap) is refused too, because the tool sent without it does more
    than the caller allowed; `optional` drops the whole tool, never one field. `none` sends none,
    a forced choice beside hosted tools is refused on every wire (Anthropic's `any` can be met by
    a vendor tool, Gemini's `ANY` cannot), and a host runs none until `servesHostedTools` says it
    does. A hosted call is never a function call: never in `toolCalls`, never a `tool_calls`
    finish, never answered with a `tool` message, and a failed one is data. The first hosted
    delta commits the stream, because a retry past it reruns and rebills the vendor's tool. A
    search alone is not an answer (invariant 13); a generated image is. `hostedItems` goes back
    only to the provider that made it, and only while its recorded text lengths and calls still
    match the message, so an edited answer goes back as text; Responses sends none back, since
    `store` is off. A citation span is converted from the vendor's unit (UTF-8 bytes on Gemini,
    code points on OpenAI) and dropped when it doesn't check out against the text, never guessed.
    `golden.test.ts` asks all four wires the same nine hosted questions.

## Next

`0.24.0` is on npm. **Four of the five source codebases have migrated**, and every one of them
came out smaller:

| Migration                           | Runtime                                   |    Net |
| ----------------------------------- | ----------------------------------------- | -----: |
| 1 — Chrome MV3 extension            | the hardest runtime this package promises |   −452 |
| 2 — server, provider-neutral seam   | validated Gemini, key pool, tool kernel   | −1,621 |
| 3 — server, OpenAI-param seam       | −357 in production code alone             |   −197 |
| 5 — a published npm agent framework | dropped three vendor SDKs                 | −5,697 |

The fifth is the one worth reading twice: a public package whose own users install it, where
the layer this replaces was 3,521 lines across six provider classes. It is now 915, its three
vendor SDK dependencies are gone, and its test suite lost eleven files — the wire transcripts
and retry suites were testing what is now this package's job, and tested here against recorded
bytes it is tested harder.

The fourth is not done: its migration was started and **backed out**, because another agent had
uncommitted work across the tree it touches. The audit it produced is complete and its findings
all landed here, so what remains is mechanical and needs only a free tree.

Every migration is tracked in `ROADMAP.local.md`, deliberately not in this repo because it is a
map of codebases that are not open.

**The fleet is on `^0.24` from the registry** — every adopter, including the one whose migration
was backed out but whose newest module was already written against the package. No `link:`, no
`file:`, nothing that resolves only on one machine. Each bump is verified against the adopter's
own gates, not just installed. On the first flip, to `^0.4.0`, the two that were on a `bun link`
were already running that exact code — the published `dist/` was byte-identical to what the link
served — so for them it was a resolution change and nothing more; the two on `^0.1.0`/`^0.2.0`
gained the round that inverted
invariant 2 (`classify` re-deriving a `ProviderError` it had already classified, landing on
`unknown`, so the watchdog's own idle timeout was never retried).

A `file:` dependency is worse than a stale pin, and that is the lesson to keep: `@falai/agent` is
a **published** package, so `file:../../providerkit/core` would have resolved for its own users
nowhere. It also dragged this package's devDependencies — vitest, rolldown, every platform
binding — into the adopter's lockfile, 141 lines of them.

**Every migration must be net-negative in lines.** If an adopting repo grows, the cut line was
drawn in the wrong place and the fix belongs here, not in the adopter.

### How to migrate a repo — the check that is not optional

**Read the code you are deleting against the code replacing it, function by
function. Its tests are not enough.** Migrations two and three surfaced six
things this package did not know. Three were named by a test in the donor repo
and were easy. The other three had no test anywhere, broke nothing when
deleted, and would have shipped: Anthropic's system prompt silently uncached
(the largest stable prefix in an agent loop, re-billed in full every turn), a
tool's images silently dropped on the OpenAI dialect, and `json_schema` sent to
gateways that answer 400 to it.

A green suite after a migration means the donor's tests still pass. It says
nothing about the donor behaviour nobody wrote a test for, which is most of what
an adapter does. So for every file being deleted: list what it does, and find
each one here. What is missing comes UP into the package before the delete
lands — that is the whole point, and it is how the other four repos get it.

### What the migrations taught

- **The audit finds bugs in THIS package, not just gaps.** The fifth migration's best finding
  was not something the donor knew and this did not — it was `classify` re-deriving errors it
  had already classified itself. A `ProviderError` carries its kind and usually no HTTP status,
  so re-deriving landed on `unknown`, which is not transient, so **the watchdog's own idle
  timeout was never retried** — invariant 2 inverted, in every consumer, including what was on
  npm. Nothing in the donor repo pointed at it. Reading one implementation against another is
  what surfaced it, which is the argument for doing this even when the donor is the older code.
- **An adapter that ignores an option is worse than one that lacks it.** The Anthropic adapter
  never read `opts.json`. A caller asking for a schema got a request with nothing in it, the
  model answered in prose, and the parse failed — on the happy path, where no retry looks and
  no error is recorded. Every field the seam declares must be honoured by every adapter or
  explicitly refused; silence is the one option that is never right.
- **A vendor constraint has a shelf life.** The oldest codebase refused to send a response
  schema alongside tools on Gemini, correctly, in 2024. A newer one runs that exact combination
  in production today. When two donors disagree, the newer one is usually reporting the current
  API and the older one is carrying a workaround nobody re-tested — check, then take the newer
  behaviour and say so in the commit.
- **Enforcement modes need a way to be declined.** `strict: true` was hardcoded on the two
  OpenAI shapes. Strict demands more than JSON Schema does — every property required, every
  object closed — and an agent's response schema grows an optional field the moment a flow has
  a `data` block. Enforcement the caller cannot decline is a 400 they cannot fix.
- **Split the envelope from the framing wherever both exist.** The adopter could take
  `streamSse`'s SSE reader but not its error envelope: its failure line is translated, and its
  log level splits on whether the kind is one its own UI already explains. That is not one app
  being odd — an app with its own copy, log levels or auth refresh is the normal case.
  `parseSseStream` is exported beside `streamSse` for exactly that. Expect the same shape
  elsewhere and cut there **before** an adopter has to keep a copy.
- **A proxy in daily use is a donor too, and its changelog is the audit.** cc-proxy serves
  Claude Code over Codex, Kimi, Grok and OpenCode Go, and every release note is an incident.
  Read against this package, that changelog found a preset that 404'd on every call, a spent
  window retried as a throttle, Anthropic cache writes billed twice, a watchdog that killed
  healthy streams, and streams that ended early read as finished — none of it named by any
  test here. Its fixes were already measured on live traffic, so they came up with their
  evidence. Where its behaviour could not be checked here (Codex `max` effort on older
  models, Kimi's effort scale), it stayed out until someone measures it.
- **A bump is an audit too, and it breaks where an adopter rebuilt a composition.** Taking 0.16
  across nine repos found three that had assembled the watchdog or the error envelope by hand.
  Two built `streamWatch` without `onActivity`, so keep-alives never counted and the new idle
  clock would cut a long tool-call buffer at 60s. One re-derived a core `ProviderError` from its
  status and landed on `unknown` — `classify`'s old bug, one layer up. And the new progress clock
  ignored the `idleMs` callers had already raised, which cut `@falai/agent`'s 30-minute outer
  watch at five (0.16.1). Hand adopters `withWatchdog` and the error's `kind`, not the parts; and
  a new knob takes its default from the one it constrains.
- **Not everything should migrate.** The adopter's context-window ladder stayed put: it learns
  the real ceiling from a provider's own length rejection instead of guessing from a model
  name, which is better than the regex ladder here, and it is tied to that app's storage. A
  worse shared version is not a win — leaving a module behind is a valid outcome.
- **Widening a union is a breaking change downstream even when nothing throws.** The merged
  classifier answers 13 kinds where the adopter's answered eight-or-`undefined`, so its
  kind→copy map needed two new strings in every locale it ships. Keep such maps exhaustive
  (`satisfies Record<ErrorKind, …>`) so a 14th kind fails the build rather than silently
  falling through to a status code.

## House rules

- 2-space, printWidth 100, double quotes (matches `.oxfmtrc.json`).
- Source imports keep real `.ts` extensions; `rewriteRelativeImportExtensions` emits `.js`.
- No `as any` / `as unknown as T`. Fix the type.
- Comments explain **why**, especially the non-obvious production reason. That is most of the
  value being preserved here — a rule without its reason gets "simplified" away next quarter.
