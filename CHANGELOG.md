# Changelog

All notable changes to `@providerkit/core` will be documented in this file.

## [0.39.4] - 2026-12-22

- `createDeepgramSpeechProvider` now sends Flux voices (`flux-bianca-pt`) to `POST /v2/speak`, the only route that serves them. Aura and Aura-2 stay on `/v1/speak`. The voice id decides, so a call's `voice` can switch between them.
- `listDeepgramVoices` now lists Flux voices too (`GET /v2/models`, 349 on this date, 18 in Portuguese), after the Aura ones it already listed (`GET /v1/models`). A reply that is not JSON, such as a proxy's HTML page, is now an `invalid` `ProviderError` instead of a raw `SyntaxError` that quotes the page. A server that answers 404 for the v2 catalog lists what v1 holds, as before. The catalogs were read live; the Flux speech route is built from Deepgram's documentation, not from a live call.

## [0.39.3] - 2026-12-21

- On OpenCode Zen's free models, every caller tool outside the CLI manifest now travels under a snake_case alias (`run_command` for `terminal` names, `<snake>_tool` otherwise, `_2` and up on collisions, 64 characters at most) and is restored in replies, so names that differ from a manifest tool only by case or combine in ways the gate refuses no longer get the request rejected. A caller tool with the same exact name as a manifest tool keeps the manifest's schema, a pinned `toolChoice` follows its tool's alias, and manifest calls still map back to the caller's matching tool with remapped arguments.
- `opencode-go` now sends OpenCode 2's `/inference/go` bases: chat completions at `https://opencode.ai/inference/go/openai/v1/chat/completions`, Anthropic messages for the rest of `minimax-`, `qwen` and `claude-` at `https://opencode.ai/inference/go/anthropic/v1/messages` (`minimax-m2.7`, `minimax-m3.1-flash` and `minimax-m4` stay on chat completions), Responses for `gpt-`, `grok-`, `muse-` and `subq-` at `https://opencode.ai/inference/go/openai/v1/responses` (`grok-4.5` stays on chat completions), and Gemini models at `https://opencode.ai/inference/go/google/v1beta` (`:streamGenerateContent?alt=sse`). The old `/zen/go` bases are no longer used.
- `listModels({ preset: "opencode-go" })` now filters Go's `/models` catalog by `type` and `recommended_api` the way `opencode-zen` does, dropping its decision and embedding entries.

## [0.39.2] - 2026-12-21

- On OpenCode Go, `deepseek-v4.1-flash-fast` now gets `reasoning_effort: "none"` for `none`, like `deepseek-v4.1-flash`, instead of being raised to `low`. The fast id accepts every level and gives 0 reasoning tokens at `none` (measured 2026-12-21).

## [0.39.1] - 2026-12-20

- `createAuthFlow("opencode-zen", host)` now sends the OpenCode CLI User-Agent (`opencode/latest/2.6.4/cli`) on the Console device code, token poll and refresh requests, matching the OpenCode CLI and cc-proxy. `postToken` and `DeviceEndpoint` accept extra headers, and `OPENCODE_CLI_USER_AGENT` is exported from its own module so the auth entry does not load the OpenCode harness capture.

## [0.39.0] - 2026-12-20

- `createDeepgramSpeechProvider` and `listDeepgramVoices` in `@providerkit/core/speech`: Deepgram text-to-speech (`POST /v1/speak`) as its own constructor, not a preset. `model` is required (Deepgram names voices as model ids such as `aura-2-thalia-en`), and `listDeepgramVoices` reads the live `tts` catalog from `GET /v1/models`. All six formats are sent with explicit encoding settings; `maxInputChars` defaults to 2,000 and a 413 past it is named `text_too_long`.
- `antigravity` now matches the current Antigravity Cloud Code client: the Hub User-Agent and client headers, project discovery through onboarding with the production then daily hosts and `rising-fact-p41fc` as the fallback project, the caller's system prompt moved into the first user turn under `<system-instructions>` with CLI identity mentions scrubbed, and a `-<hex>` machine session header. Model discovery reads `tieredModelIds` and hides disabled and pre-3.5 Gemini entries. Gemini thinking budgets follow the model's limit and unsigned function calls carry `skip_thought_signature_validator`. Google Gemini `responseSchema` is an uppercase subset; a schema outside it rides in the prompt. `ANTIGRAVITY_CLI_USER_AGENT` and `ANTIGRAVITY_IDE_USER_AGENT` are replaced by `ANTIGRAVITY_USER_AGENT`, `ANTIGRAVITY_SYSTEM_INSTRUCTION`, `antigravityHeaders`, `antigravityUserAgent`, `antigravitySessionId` and `resolveAntigravityWireModel`.
- `opencode-zen` now follows OpenCode 2's `/inference` bases: `/inference/openai/v1` for chat and responses, `/inference/anthropic/v1/messages` for the Claude and Qwen families, and `/inference/google/v1beta` for Gemini. The preset ships no default model or rotation; pass a model or read `listModels({ preset: "opencode-zen" })`, which sends the OpenCode CLI User-Agent and filters the live catalog by `type` and `recommended_api`. Free models get the OpenCode CLI framing the gate checks: the CLI User-Agent, a `ses_` session and project pair rotated every 30 minutes, `b3` and `traceparent` headers, the captured harness preamble and full tool manifest ahead of the caller's, `terminal`-named tools aliased as `run_command`, and replies filtered back to the caller's tools with manifest arguments mapped. Anonymous free calls need Bun's fetch TLS fingerprint; Node's fetch is answered `429 FreeUsageLimitError` unless an OpenCode key is set.

## [0.38.1] - 2026-12-18

- `listElevenLabsVoices` now returns `previewUrl` for each voice that has a sample, so a page can play it in `<audio src>`. Only `https:` URLs up to 2,048 characters with no user name or password are kept; anything else is left out.

## [0.38.0] - 2026-12-17

### Changed

- The `opencode-go` preset now asks `deepseek-v4.1-flash` (DeepSeek V4.1 Flash 1214) alone, instead of rotating `mimo-v2.6-flash`, `glm-5.3-flash`, `qwen3.8-flash` and `longcat-2.0`. `defaultModel` changed the same way. On two Go accounts it answered plain text, automatic and forced tool calls, a tool-result round trip, strict `json_schema`, `json_object`, an image input and six parallel calls, all with HTTP 200. Go needs the workspace's Global regions privacy setting for it (a workspace with no saved settings already allows it). To keep the old models, pass `models: [...]`.
- `reasoning_effort: "none"` now reaches Go as `none` for `deepseek-v4.1-flash`, which gives 0 reasoning tokens. Other DeepSeek V4 ids still get `low` for `none`.
- On OpenRouter, `none` is now sent as `reasoning.effort: "none"` for `deepseek/deepseek-v4.1-flash-1214`. Without it the model thinks 28 to 75 tokens on a short classify call.

## [0.37.1] - 2026-12-12

- `listChatGPTModels(credential)` now looks up the latest stable Codex version on npm before asking for models. Models such as `gpt-6.3-astra` no longer need a providerkit update to show up. The lookup does not send your ChatGPT sign-in to npm.

## [0.37.0] - 2026-12-08

### Added

- `listModels(config)` fetches live model catalogs across every wire shape: ChatGPT Codex (`GET /models`), Google Antigravity (`POST /v1internal:fetchAvailableModels`), Anthropic and Claude OAuth (`GET /v1/models` with pagination), native Gemini (`GET /v1beta/models` with pagination and modality filtering), GitHub Copilot (`GET /models` with tool-call and picker policy filters), and OpenAI-compatible hosted or local endpoints. It never falls back to static model ids.
- `listAntigravityModels(credential, options)` in `@providerkit/core/auth` queries Google Antigravity's Cloud Code Assist catalog (`daily` with fallback to `prod` on 403/404/5xx or transport errors, never on 401 or cancellation) and returns the account's exact wire model ids. `ANTIGRAVITY_CLI_USER_AGENT` and `ANTIGRAVITY_IDE_USER_AGENT` are exported from `@providerkit/core` for hosts (such as MV3 extensions) that stamp `User-Agent` through browser network rules.
- `listElevenLabsModels(config)` in `@providerkit/core/speech` fetches the live text-to-speech models available to an ElevenLabs API key via `GET /v1/models`.

### Changed

- Removed hardcoded `models` arrays from `PROVIDER_PRESETS` (including `speech.models` and `transcription.models`) and removed `defaultModel` and the static wire-model alias map from `antigravity`. Pass live wire model ids returned by `listModels` or `listAntigravityModels` instead. `antigravityUserAgent` now picks the CLI user agent for any `gemini-*-argon*` wire id instead of one pinned name.

## [0.36.7] - 2026-11-26

- On Gemini, set `jsonMode: true` to ask for JSON without a schema when no tools are offered. Set `reportModelVersion: true` to read the model version Gemini reports from the finish chunk's `source`. Both options are off by default.

## [0.36.6] - 2026-11-26

- On OpenRouter Images, `outputFormat: "svg"` requests a vector image, `size: "provider"` leaves the resolution to the model and `recraft` sets the palette and background of a Recraft image. The defaults are still PNG and 1K.
- Gemini image results skip thought parts and expose `modelVersion`, `usage.cachedInputTokens` and `usage.reasoningTokens`. `usage.outputTokens` still counts candidate tokens only.
- Image errors distinguish a finished call with no image (`image_empty`), a Gemini refusal (`image_refused`), an unreadable JSON reply (`image_invalid_json`) and bad image data (`image_invalid_data`). An OpenRouter moderation rejection keeps its HTTP status and has kind `content`.

## [0.36.5] - 2026-11-26

- The README now shows how to classify a provider error without an API key, then stream a reply with your own key. The API and runtime behavior are unchanged.

## [0.36.4] - 2026-11-26

- `@providerkit/core/images` generates and edits images with Gemini, OpenAI or OpenRouter. The adapters return image bytes, token counts when available and the cost in USD when OpenRouter reports it. Chat imports do not load the image adapters.

## [0.36.3] - 2026-11-26

- `@providerkit/core/video` reads a video with Gemini's Files API. It uploads the bytes in chunks, waits for the file, reads it once and attempts deletion even if the read fails or is cancelled. The result includes text and token usage.

## [0.36.2] - 2026-11-23

- The `@providerkit/core/embeddings` entry point turns one text or an ordered list into Gemini vectors. It checks the vector count and width, reports token counts when available and never retries or starts a Google Batch job. Chat imports do not load it.

## [0.36.1] - 2026-11-23

- Gemini callers can override the thinking settings for a pinned model without changing Core's defaults.
- Gemini usage exposes tool prompt tokens separately when Google reports them. They are still included in total input tokens.

## [0.36.0] - 2026-11-23

- OpenRouter callers can require a fixed list of upstream hosts and opt into the gateway's explicit reasoning-off setting. Callers that track BYOK inference separately can report only the OpenRouter charge.
- Gemini callers on pinned older models can opt into sending temperature and topP. They can also collect trailing usage on terminal errors without treating the response as successful. The defaults are unchanged.

## [0.35.1] - 2026-11-20

### Fixed

- On OpenRouter's Responses API, `usage.reportedCostUsd` now includes the bill for a completed call or one cut short by its output limit. If you bring your own key, it includes both OpenRouter's fee and the upstream charge. Both chat adapters fall back to your own rate when either part of that bill is missing or when another host reports `cost` in unknown units.
- Retry delays now follow one order across HTTP responses, streamed errors and wrapped SDK errors: HTTP headers and structured fields such as `RetryInfo` always beat prose in the message, and echoed prompt fields are not read as wait times. When Gemini gives a wait only in the error text, Core reads `Please retry in 3.365734019s.` as 3,366 ms, including across multiline error text.
- On the OpenAI chat adapter, `effort: "none"` now sends `reasoning_effort: "minimal"` for `gpt-5-mini`, which refuses `"none"`. Leaving `effort` unset still omits the field, and other models keep `"none"`.
- `requireContent` now yields its held usage and finish chunks before throwing `ProviderError` with code `output_cap_before_answer` when a turn hits `length` with no answer, so callers handling the cut still see the finish reason and billed usage even when no reasoning streamed. On Responses, confirmed usage is also yielded before throwing on a nameless tool call.

## [0.35.0] - 2026-11-19

### Added

- `describeIssues` on `zodTool` writes the problems zod found in your own words, for the input check and the `output` check. zod's message can list every value a field accepts (`expected one of "post"|"carousel"|"story"`) and quote key names the model sent, which an app that saves tool replies or shows them to people may not want to keep. It gets zod's error, with every issue, and which value failed (`input` or `result`). On input it words the same parse `invoke` and `accepts` decide by, after the repairs, so you no longer need a second parse of your own, which could disagree with the tool. Only the default wording stops at five problems. When a check throws, the model still reads what it threw. Without `describeIssues`, every message is the same as before.
- A rejected `zodTool` call keeps zod's error as the `cause` of the error it throws, so `outcome.cause.cause` holds every issue for your logs. A failed `output` check does the same. When a check throws, or `describeIssues` does, `outcome.cause.cause` holds what was thrown instead.

### Changed

- The Anthropic adapter caches the conversation, not only the system prompt. Before, only tools and the system prompt came from cache, so every turn billed the whole conversation again at the full input rate. Now each turn reads the earlier turns from cache and writes only what it added. A request that declares tools, or whose messages already hold an assistant turn, carries a cache marker on its newest message. Once the conversation has an assistant turn, a second marker goes on the message just before the newest assistant message, where the previous request ended. A read looks back at most 20 blocks for an entry an earlier request wrote, so without that second marker a turn that adds more would miss. A one-shot call (no tools and no assistant turn) marks no message, because nothing would read the entry it pays to write. On Anthropic a 5-minute write bills 1.25 times the input rate and a read a tenth of it, or less on the newest models ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), read 2026-11-19). So a call that declares tools but is never followed, like a one-off forced tool call, now pays for a write that nothing reads. A prefix shorter than the model's minimum (512 tokens on the newest models, up to 4,096 on older ones) is not cached and not billed as a write. A marker goes on the last block that can carry one: thinking blocks and blank text can't, so it moves back within the same message, or that message gets none. Markers go on blocks only, never on the top-level `cache_control` field, which the legacy Bedrock integration answers with a 400. A request carries three at most, under the API's cap of four. The request that continues a paused hosted turn is marked the same way, with the paused turn as its newest message. Every Anthropic-shape endpoint gets the markers; how Kimi, Z.ai, Qwen and OpenCode's Claude routes cache them has not been checked.
- The Anthropic adapter sends one system block per system message, in order, with the cache marker on the last, instead of joining them with a blank line into one block. A line you add first, for example from a decorator over a `Provider`, now stays the first block. A blank system message is left out, because Anthropic answers a blank block with a 400. Each message's words reach the model unchanged. If you send two or more system messages, the request's prefix changes once, so your first call after the upgrade writes its cache again. `toAnthropicMessages` returns the same blocks.
- When a `zodTool` input check throws, such as a transform that calls `new URL` on a bad link, `outcome.cause` is now the tool's own error, and what the check threw is its `cause`. An `output` check that throws already worked this way. Before, what the check threw was `outcome.cause` itself, so read it at `outcome.cause.cause` now. The model reads the same words, and the kind is still `invalid_input`.

### Fixed

- A 400 from Google that says `Please pass a valid API key` is now `auth`. Google's OpenAI-compatible endpoint sends it for a bad key, and it read as `invalid`, so a key pool threw instead of trying its next key and a fallback chain stopped on it. A body that says `API key is required` or `API key is missing` is `auth` too.
- Google's `Multiturn chat is not enabled` is now `model`. Google sends it as a 400 when a conversation reaches its second turn on a model that answers one turn only. As `invalid`, a fallback chain stopped there; now it rests that model for an hour and tries the next.
- Z.ai's plan gate is now `entitlement`. Z.ai answers a model your plan does not include with a 403 and code 1311 (`[1311][当前订阅套餐暂未开放GLM-5.3-FlashX权限]`). It read as `auth`, so a key pool benched a working key for 12 hours, and inside a stream it read as `overload` and was retried. Only the code as Z.ai writes it counts, so `messages[1311]` in another vendor's error stays `invalid`.

## [0.34.0] - 2026-11-19

### Breaking

- `Tool` has a new required method, `accepts`. Tools from `defineTool` and `zodTool` have it. A `Tool` object you build by hand needs one too.
- The `openrouter` preset sends an output ceiling: a caller who sets no `maxTokens` now gets `max_tokens: 32000`. Without one, OpenRouter prices each paid call before it starts as if the answer could run to a cap of its own, and a low balance answers 402. On 2026-09-10 one adopter's call with no `max_tokens` on `z-ai/glm-5.3-flash` was refused with `You requested up to 131072 tokens`, that model's whole window at the time, for an answer of a few thousand. [OpenRouter's limits page](https://openrouter.ai/docs/api-reference/limits) (read 2026-11-19) now says it counts "a fixed per-request cap" when `max_tokens` is not set, and gives no value, so the ceiling shrinks the estimate only while that cap is above 32,000. It stops a runaway either way: one of that adopter's calls over 60 days returned 131,072 tokens. 32,000 is about twice that adopter's p99 (16,389 tokens on GLM 5.3 Flash). Its longest real answer was 33,429 tokens, which now stops at 32,000 with a `length` finish, so give long work its own `maxTokens`. A `maxTokens` on the provider, a registry view or the call still wins, and `createOpenAIProvider` pointed at OpenRouter is unchanged.
- Some calls OpenRouter answered before now fail on the `openrouter` preset, for one of two reasons. A lower `maxTokens` fixes both. The ceiling has to fit in the model's context window beside the prompt ([parameters](https://openrouter.ai/docs/api-reference/parameters)), on every model. On `google/gemini-omni-1.2-flash`, with a 131,072-token window, a prompt over about 99,000 tokens now fails as `context`, and a `models` chain or a `fallbacks` list rethrows that kind instead of trying its next model. OpenRouter also sends a call only to hosts that can write a reply that long ([provider routing](https://openrouter.ai/docs/features/provider-routing)). On 2026-11-19, 57 of the 479 models it listed had no such host, `openai/gpt-4o-mini` (16,384) among them. That day the preset's own models had windows of 500,000 tokens or more, and every host of each writes 65,536 or more. Thinking shares the ceiling, and with `effort` set OpenRouter sizes some models' thinking budget from it.

### Added

- `stripLeakedToolMarkup(stream)` removes tool calls a model wrote into its text instead of calling the tool. It drops a DeepSeek special token and the rest of the turn's text after it, and a made-up tag whose snake_case name is followed by an attribute or `/>`, like `<save_note title="x" />`. When it drops an opening tag, it drops the matching closing tag too. The text around a tag keeps streaming, and so does a snake_case name followed by anything but an attribute, like `sort <in_file >out_file`. A call written as plain tags with no attributes, the way GLM writes one, stays whole. A tag split across chunks is caught, because text that could still become one waits for the next chunk. Held text goes out before the finish. Reasoning, tool calls and usage pass unchanged, and a citation whose span reaches removed text keeps its source and loses its span. `onStrip` reports each leak once, a pair included, with the markup that gave it away.
- `zodTool` repairs two mistakes models make, then checks the call again: an array or object sent as a JSON string where the schema wants one, and a string sent as an object with only a `text` key. It touches only a value zod rejected for its type, at any depth, so a string the schema accepts stays as sent, and `"42"` or `"[3]"` sent for a number stays a string. If the call still fails, the model reads what the second check found. A value repaired under `clampOverflow` is clamped too.
- `output` on `zodTool` checks each result. `run` returns what the schema takes, even `unknown`, and the tool returns the schema's type, after any transform. A result that fails, or a check that throws, is a `failed` outcome the model reads, and `invoke` still never throws. A tool not marked `isReadOnly` also tells the model to check the call's effect before calling it again, because the call already ran. A result that passes is the parsed value, so keys the schema doesn't list never reach the model. `output` also fills `outputSchema`; a type JSON Schema can't express, such as a `Date`, reads as any value there.
- `accepts(rawArgs)` on every `Tool` runs the same check as `invoke` without running the tool. Ask it before you open an approval, so nobody approves a call that would come back `invalid_input`.
- `gateImages` takes options. `toolResultsOnly` checks and counts only the images in tool results, so the person's own images stay as they are. `reason` puts one reason in every note, such as `this model reads text only` with `maxImages: 0`. Without options it gates exactly as before, so the `grok` preset is unchanged.
- `redactErrors` leaves the provider's words out of chat errors when you turn it on. A vendor's error can quote what you sent, and `message` (500 characters of it), `body` (2,000) and `cause` carry it into logs and into every run an agent saves. Pass `redactErrors: true` to any of the four adapters, `createPresetProvider` or a registry connection. Each error the provider throws then keeps its `kind`, `status`, a `code` that is one short word, and the retry hints, which is all retries, fallback pools and key pools read. A context overflow keeps its token counts too, so `parseContextOverflow` still reads them. The message says what failed and that the text was left out: `openrouter: the model call failed (rate, HTTP 429). The error text is left out because redactErrors is on.` A `models` chain and `fallbacks` specs inherit it; a provider you built yourself keeps its own setting. Off by default, because the words usually name the fix. Speech already works this way. Transcription still keeps the vendor's words: what you send there is audio, which no error repeats, and the words name the fix.

### Changed

- On OpenCode Go's Muse Contributor, a named `toolChoice` is now sent as that tool alone, with no `tool_choice` field. Muse answers any choice but `auto` with a 400 that classifies as `invalid`, so no retry or fallback chain got past it, and a run that forced its last step lost the turn. Offered alone, the tool is the only call the model can make, though it can still answer in text. On Muse, a named tool that is not one of the call's tools now fails with `invalid` before any request. `"required"` still goes out as `tool_choice`, and Muse still refuses it. So does a named tool that is already the call's only tool: offered alone, it would be the same request as leaving the choice out.
- A rejected `zodTool` call shows the model at most five problems, each with its path, then how many more there are (`and 35 more`). A sheet with a bad value in every row used to list every one.

## [0.33.1] - 2026-11-17

### Fixed

- `parseToolArgs` now keeps `__proto__` fields instead of changing the returned object's prototype or dropping the field. This also applies to nested values and string fields recovered from truncated JSON. Unicode repair is unchanged.

## [0.33.0] - 2026-11-16

### Added

- Optional `outputSchema` on `ToolSpec` and `Tool`, kept by `defineTool`, lets consumers generate types for tool results. It accepts JSON Schema objects for any result shape, including non-object results.
- This is metadata only: core does not validate results against it. Tool execution, `ToolDefinition`, `definition()` and provider payloads stay unchanged.

## [0.32.0] - 2026-11-16

### Added

- Optional chat tracing through `@providerkit/core/otel`: `withProviderTracing(provider)` returns a provider with the same call interface. It starts one OpenTelemetry span when you read the stream. Wrap the final provider, outside its retries, fallbacks and gate.
- Traces record selected usage counts, finish reasons, timing and error kinds. They do not capture prompts, answers, tool data, credentials or vendor error text. Missing usage stays unknown; partial usage is not a final bill.
- Pass your host's tracer and parent context when needed. The adapter preserves lazy reads, iterator results, errors and cancellation, even when instrumentation fails. Wrapping an owned tracing adapter again replaces its tracing settings instead of adding another span.
- Normal imports remain telemetry-free. Only `/otel` needs the optional `@opentelemetry/api` peer; no SDK, exporter or context manager is included.

Only chat Providers are covered. Speech, transcription, decisions and standalone auth are not traced. Agent dispatch binding remains pending, so combined agent/core tracing is not yet automatically parented.

## [0.31.0] - 2026-11-16

### Added

- Provider-hosted tools: tools the provider runs during its answer, such as web search, web fetch, code execution, file search and image generation. The Anthropic, Responses, Gemini and Chat Completions adapters each support the tools their endpoint can run. Support differs by provider; the [tools guide](https://providerkit.dev/guides/tools/) lists the supported combinations.
- Opt in through `@providerkit/core/hosted`. Import provider constructors, `createRegistry` or `presetAdapter` from that entry, then pass `hostedTools` in the stream options. Keep `collectTurn` and the shared types on `@providerkit/core`. Preset model chains, nested fallbacks and registry credential changes keep the opt-in. Importing `/hosted` does not enable tools on providers built from the ordinary entry.
- Hosted call records, citations and provider-tagged replay data on turns. `collectTurn` keeps them separate from function calls, so an app never tries to execute a tool the provider already ran. Usage can carry hosted call counts and the last pass's context size; caller-supplied rates can price those calls.
- Unsupported tools and settings fail with `invalid` before any request. On an opted-in provider, `optional: true` can drop the whole unsupported tool, never a restriction such as a domain filter. Ordinary constructors refuse hosted options and same-provider hosted replay, even for optional tools. Gateways need `servesHostedTools` unless their support is already known.
- Anthropic paused turns continue within the same stream, up to ten times. Hosted progress commits the stream, so a later failure cannot retry and bill the same work again. Generated images count as answers; a search record alone does not.

### Bundle boundary and verification

Ordinary chat imports exclude the hosted encoders and parsers. Independent paired browser builds with Bun 1.4.4 measured 81,289 minified bytes before this feature, 84,369 for ordinary chat after it and 109,106 with hosted tools enabled. The ordinary increase is 3,080 bytes, below the unchanged 12,000-byte limit. No runtime dependency was added.

Focused regression tests, static Node imports, mocked calls and browser bundling passed. Live paid provider calls and an actual MV3 extension runtime were not tested. Provider-specific behavior is covered by recorded response shapes, not a claim of live verification.

## [0.30.0] - 2026-11-11

### Added

- **`@providerkit/core/transcription`: one recording to its text.** The inverse of `./speech`, in its own entry point, so an app that only chats loads none of it. That app still carries the `openai` transcription row and the upload path in the shared transport: 416 bytes more, 129 gzipped (`bun build --minify`). `transcribe({ audio, model?, language?, diarize?, signal? })` takes the recording as a `Blob` (a `File` is one) and returns `text`, timed `segments` (`start`, `end`, `text`, and `speaker` only when `diarize` was asked for), `durationSeconds` and `usage` only when the provider states them, and the `model`. `usage` keeps the provider's unit: tokens, or billed seconds. Counts that do not add up are dropped whole.
- **Deepgram, `createDeepgramTranscriptionProvider`.** `POST /v1/listen` with the recording as the body, its media type as `Content-Type`, `Authorization: Token`, and `nova-3` unless a `model` is passed. Every call asks for `punctuate`, `smart_format` and `utterances`, so `segments` is filled with or without speakers; `diarize: true` adds `diarize_model=latest`. With no `language` it sends `detect_language=true`, because Deepgram would otherwise assume English. Speakers are Deepgram's numbers from 0, and are dropped when `diarize` is off, since Deepgram stamps speaker 0 on every utterance then. Deepgram states no usage; `durationSeconds` is what it bills by. Uploads up to its documented 2 GB. It is not a chat preset, so it has no preset row, like ElevenLabs for speech.
- **OpenAI, `createOpenAITranscriptionProvider`, and `createTranscriptionProvider(presetId, config)` over a new `transcription` row on the `openai` preset (`TRANSCRIPTION_PRESET_IDS`).** `POST /v1/audio/transcriptions` as multipart, the file named for its media type because OpenAI reads the format from the name. The default model is `gpt-transcribe`, which OpenAI's guide recommends; it takes `languages[]` and every other model takes `language`, both as the two-letter code (`pt-BR` goes as `pt`). Whisper models are asked for `verbose_json` and return timed segments. `diarize: true` asks for `diarized_json` with `chunking_strategy: "auto"`, which only `gpt-4o-transcribe-diarize` answers; any other model's 400 comes back as the error instead of a transcript that reads as one voice. OpenAI says `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe` and `gpt-4o-transcribe-diarize` shut down on 2027-02-26. `baseUrl` reaches any host that copies the route, Groq's Whisper included, and the preset's default model does not follow it there.
- **A paid transcription is never replayed.** One request per call. A timeout, a lost socket, a 5xx and anything unclassified carry `shouldRetry: false`, a vendor's `x-should-retry: true` included; a 429 stays retryable. The rule now lives once in `transport.ts` (`noReplay`, `callOnce`) and speech runs on the same code, so the two capabilities cannot drift.
- **Transcription errors keep the provider's words.** Unlike speech, nothing the caller sent can come back in them (it is audio), and they name the fix ("Invalid file format. Supported formats: ..."). Failures use the usual kinds, and a refused recording is named by `code`: `audio_invalid` when the vendor could not read it, `audio_too_large` for a 413 or a recording over `maxAudioBytes` (25 MiB by default, Deepgram 2 GB), refused before any upload along with `audio_empty`, `audio_type_missing`, `model_required` and a key that cannot go in a header (`auth`, `key_invalid`). A 200 with no transcript is a `TranscriptionError` (`bad_reply`) that keeps the usage the provider stated. One deadline, `timeoutMs` (600,000, the point where Deepgram itself answers 504), covers the upload, the work and the reply; the reply is read up to 64 MiB; `redirect: "error"` on every call.
- **The transport sends a `Blob` or a `FormData` body as itself**, with no JSON `Content-Type`, so fetch writes the multipart boundary.

### Fixed

- **A retired model is `model`, so a fallback chain moves past it.** OpenCode Go answers every call to `mimo-v2.5` with HTTP 410 `ModelDeprecated` ("Model mimo-v2.5 has been deprecated. Use mimo-v2.6-flash instead"). The classifier read that as `invalid`, which has no fallback cooldown, so a `FallbackPool` or registry chain threw on it instead of rotating: one retired model in a rotation ended the whole chain the day the models ahead of it were spent. HTTP 410, and a 4xx or in-band body that names a retired model (`ModelDeprecated`, `model_retired`, "has been deprecated", "has been decommissioned", "is no longer available"), are now `model`, benched for an hour like a missing model. Every wording names the model, so a deprecated parameter stays `invalid`, and a 5xx stays `overload`. The body families invariant 3 orders (context, entitlement, quota, auth) still come first; the new check sits above the 401 and 403 statuses, because the body outranks the status.
- **`mimo-v2.5` is out of the `opencode-go` preset's `models` and default `rotation`**, which is now `mimo-v2.6-flash`, `glm-5.3-flash`, `qwen3.8-flash`, `longcat-2.0`. Go retired it (measured with a live key on 2026-11-11).
- **Deepgram's 403 "Project does not have access to the requested model" is `model`, not `auth`.** The key is fine; another model is the fix.

### Documentation

- **On OpenCode Go, `mimo-v2.6-flash` ignores a strict JSON Schema.** On 2026-11-11 it answered a strict `json_schema` request with the schema itself instead of filling it in, on Go and on OpenRouter (`xiaomi/mimo-v2.6-flash`); `glm-5.3-flash`, `qwen3.8-flash` and `longcat-2.0` filled it in, with an image input too. It leads the default rotation, so the registry guide and the README now say to name your own `models` for structured output. No code change: the schema reply is a normal answer, not an error.

Built from Deepgram's and OpenAI's documentation and the replies it shows, read on 2026-11-11. Deepgram was then called live with a real key: a 7.8-second pt-BR recording came back word for word ("15 dias úteis", "artigo 1003") with its duration, `diarize: true` labelled the speaker 0, a broken recording was `invalid`/`audio_invalid` (400), and a wrong key was `auth` (401). OpenAI has not been called with a real key yet.

- **An OpenAI transcription provider built with no model is `invalid`/`model_required`**, as plain JavaScript can build one, instead of a `TypeError` before the request.

## [0.29.1] - 2026-11-05

### Fixed

- ElevenLabs replies that name a missing voice in `detail.status` now return `invalid`, code `voice_not_found`, just like replies that use `detail.code`. Older status-only replies were read as an unknown model. Both `voice_not_found` and `invalid_voice_id` keep the voice-specific fix, with no replay and no vendor text in the error.
- The speech guide now shows ElevenLabs through the existing OpenRouter preset, with the model and voice from OpenRouter's public catalog. No new adapter is needed. Private cloned or designed voices need an ElevenLabs key connected through OpenRouter BYOK.

## [0.29.0] - 2026-11-05

### Added

- **ElevenLabs speech, `createElevenLabsSpeechProvider`, on `@providerkit/core/speech`.** `POST /v1/text-to-speech/{voice_id}` with the key in `xi-api-key` and `eleven_multilingual_v2` unless a `model` is passed (`eleven_flash_v2_5` is faster and costs half as much per character). It makes 24 kHz WAV and raw PCM, 128 kbps MP3 and Opus, which every ElevenLabs plan can make; 44.1 kHz PCM and WAV need a Pro plan, so they are not asked for. It is not a chat preset, so it has no preset row and `createSpeechProvider` does not reach it. ElevenLabs bills per character and states no usage, so `characters` is the number to bill by. One request per call, `redirect: "error"`, and the same error rules as the other wires: kind, status and retry hints, never the vendor's words, the URL path or a network cause. A missing or malformed voice id (`voice_not_found`, `invalid_voice_id`) is `invalid` with the code `voice_not_found` instead of an unknown model, because the fix is another voice. Built from ElevenLabs' documentation read on 2026-11-05; no live call has been made.
- **`listElevenLabsVoices({ apiKey })`** reads the voices a key can use from `GET /v2/voices`, page by page up to `max` (100), with each voice's id, name, category and the languages ElevenLabs verified for it. It reads at most 20 pages, each under a 30-second deadline, and stops when a page brings nothing new or repeats its token. A key that cannot be sent in a header is refused first as `auth`, code `key_invalid`, so a runtime's error never quotes it.
- **`FetchLike`, the type of every `fetchImpl` option**, exported from the main entry and from `@providerkit/core/speech`. It is the call signature of `fetch` alone. `typeof fetch` under Bun's types includes `fetch.preconnect`, so a plain async wrapper or a test double did not type-check and callers grafted `preconnect` onto it. Global `fetch` still fits.

## [0.28.1] - 2026-11-04

### Fixed

- **A Gemini speech reply with `"error": null` and a good clip is a good reply.** Any `error` key, even `null`, turned the clip away as an in-band failure. `null` now means no error. An error object still fails the call, and the usage the reply stated is still kept on that failure.
- **A cached-token count that cannot be right no longer drops the whole usage.** A string, a negative, a fraction or a count above the input made the kit discard input, output and total as well, so an adopter's ledger lost a charge that was stated correctly. The cached count alone now reads as none cached (`cachedInputTokens: 0`, which never understates what was billed); the counts a charge is made of stay. A total below input plus output still drops the usage whole.
- **The `maxOutputTokens` note no longer says "unmeasured".** Google enforces it (checked live on 2026-11-03).

## [0.28.0] - 2026-11-03

### Added

- **`@providerkit/core/speech`: text to one audio clip.** A second kind of client next to the chat `Provider`, in its own entry point. `createSpeechProvider(presetId, config)` builds one from a preset's new `speech` row, and `createOpenAISpeechProvider` and `createGeminiSpeechProvider` take a hand-pointed endpoint. `synthesize({ text, voice?, format?, signal? })` returns the bytes, the format read from them, the media type, and a rate, channel count and duration only when the file or the request states them. `index.ts` does not export it, so an app that only chats loads none of the speech code. That app still carries the three preset rows and the 64 KiB error-body cap: about 1.5 KB more, 0.6 KB gzipped. It follows `./decisions`: its own client type, reusing the transport, the error classifier and `TokenUsage`. There is no `Registry.speech` yet, and no `language`, `instructions`, `speed`, streaming or `check()`: both wires detect the language from the text, and a field that is accepted and ignored is worse than a missing one.
- **`speech` rows on the `google`, `openai` and `openrouter` presets, and `SPEECH_PRESET_IDS`.** `google` speaks the Gemini Interactions route (`gemini-3.8-flash-tts`, voice `Kore`, thirty voices). Its `models` lists the two 3.8 ids. The two older ids from Google's guide stay out until the probe has run them: the guide says the older one answers headerless PCM by default, which a wav request refuses as `bad_audio` after the charge. `openai` and `openrouter` speak the OpenAI route (`POST /audio/speech`), and the `openai` row also reaches any server that copies it through `baseUrl`. A row's default model, voice, format and text limit belong to its own host, so none of them follow a caller who sets `baseUrl`. OpenAI says `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` shut down on 2027-01-06; after that the `openai` row is useful only for compatible hosts. The plan sign-ins have no speech row, because no speech endpoint is known to take a plan token.
- **A paid synthesis is never replayed.** A speech reply arrives whole, so a timeout or a dropped socket can land after the vendor started billing. `synthesize()` sends one request, with no fallback, no second key and no renewal replay. A timeout, a lost socket, a 5xx and anything unclassified carry `shouldRetry: false`; a vendor's `x-should-retry: true` does not change that, because it says a resend is fine for the vendor, not that the first call went unbilled, and a 429 stays retryable. The stock `withRetry` then does the safe thing on its own: it sends a throttled call again and nothing else.
- **Audio is named by its own bytes.** WAV, FLAC, Ogg Opus, mp3 and ADTS AAC are recognised from their first bytes, so a server that ignores `response_format` still gets its audio through, labelled for what it is. An empty body, a JSON body and bytes nobody recognises are errors. Raw PCM has no signature and is accepted only when PCM was asked for. `readWav` reads a WAV strictly (PCM, exact sizes, extra chunks skipped, whole frames) and returns its rate, channels, sample width, frames and duration. A WAV whose header does not check out is still labelled `wav`, with no numbers.
- **Speech errors keep the kind, not the vendor's words.** A vendor error can echo the text that was sent, and sometimes the key. A speech failure is classified from the status and the body, with the usual rule that the body outranks the status, and then the body and message are dropped. A failed send keeps no `cause` and names only the host, because a runtime that refuses a header quotes its value, and a base URL can carry a password. A key with a line break or a non-ASCII character is refused before any request as `auth`, code `key_invalid`. `kind`, `status`, `code` and the retry hints remain. A failure the provider reports inside a 200 is classified the same way. A reply that arrived but holds no usable audio throws a `SpeechError`, which keeps the usage the provider stated for it.
- **Bounds on every call.** Text over `maxInputChars` (4,096) is refused before any request and never cut. The reply is read up to `maxAudioBytes` (32 MiB): a `Content-Length` over the cap cancels before a byte is read, and a body that outgrows it cancels mid-read. One `timeoutMs` (120,000) covers the headers and the body together, and the caller's Stop is never turned into a timeout. Every request sets `redirect: "error"`, because the key travels in a header.
- **The Gemini wire follows the request an adopter has already run live.** `POST /v1beta/interactions` with `store: false`, the status must be `completed`, the last audio block wins, a block that holds a link instead of data is refused and never fetched, base64 is strict, and usage that does not add up is dropped. `mime_type` is sent only for a raw PCM request, and `max_output_tokens` only when `maxOutputTokens` is set. Checked against the live API on 2026-11-03 with `gemini-3.8-flash-tts` (six short requests, `bun run probe:speech google --yes` from `core/`): `speech_config` carries the voice (the same words in two voices came back at a median pitch of about 119 Hz and between 178 and 240 Hz, so the voice is honoured, not only accepted); `structured_speech_config` is also accepted, but a voice sent that way was not tested; an explicit `audio/wav` in `response_format` is accepted; `max_output_tokens` is enforced (a clip cut at 12 tokens comes back with status `incomplete` and the usage that was billed, which the kit reports as the `incomplete` error with that usage); usage is `total_input_tokens` and `total_output_tokens`, about 25 audio tokens per second. Not run: the OpenAI route against OpenAI itself, the lite Gemini model, and a long clip. `scripts/probe-speech.ts` (`bun run probe:speech`) is how to check again. Run it from `core/`; it lists the steps and how many paid requests they make, sends nothing unless you add `--yes`, and reads the key from the environment (with `--base-url`, only `PROBE_SPEECH_API_KEY`).
- **Transport helpers: `postBytes`, `readBounded`, `withDeadline`, `versionedPath` and a `redirect` option.** The bounded body read, the single deadline over a call that does not stream, and the "add `/v1` unless the base already has a version" rule that the chat adapters each keep inline. They serve the speech entry and are not exported from the main entry.

### Fixed

- **An error body is read up to 64 KiB.** Only 2,000 characters were ever kept, but `res.text()` read all of it, and a base URL a user typed (a local server, a proxy) can answer with an endless one. It also protects the chat path. The kind is still read from the head of the body.

## [0.27.2] - 2026-10-31

### Added

- `StreamOptions.maxAttempts` limits each SDK recovery layer for one call. Set it to `1` to send at most one inference request through model, key, host and token fallback. Cooldowns and normal token renewal still run for future calls; the original inference error is kept. Omit it to keep normal recovery. Values above `1` are per-layer limits, not a shared HTTP budget. Initial credential acquisition and refresh are not inference requests. App-written outer retries still need their own limit. The option is never sent in a vendor payload.
- `FallbackPool.with` and `.stream` accept `{ maxAttempts }` as an optional third argument, after the existing signal. The limit counts callback invocations, not cooled candidates or probe waits, and must be a positive integer.

## [0.27.1] - 2026-10-31

### Added

- `KeyPool.with(fn, { maxAttempts: 1 })` invokes `fn` at most once, so a paid request with a lost answer is not sent through another key. The limit must be a positive integer and counts callback invocations, not keys skipped during cooldown. At the limit, normal key eviction still runs and the original error is rethrown. Omit the option to keep the existing rotation behavior. Retries inside the callback or around the pool need their own limits.

## [0.26.2] - 2026-10-24

### Fixed

- OpenCode's `GoUsageLimitError`, `BudgetLimitError`, `FreeUsageLimitError` and `CreditLimitExceeded` now read as exhausted quota, not a short throttle. Z.ai's expired packages and spent weekly/monthly limits do too. A fallback chain moves on without retrying the same account cap.
- Budget reset times in OpenCode's `metadata.resetsAt` and Google's ErrorInfo now reach the fallback cooldown. Streaming adapters keep the whole error envelope so metadata beside `error` is not lost. A generic `server_error` label no longer hides a budget rejection when no actual 5xx status was reported. These cases use response shapes from OpenCode's upstream tests, not live calls.

## [0.26.1] - 2026-10-23

### Added

- **`dataCollection: "allow" | "deny"` on the OpenAI adapter and on presets.** It sends OpenRouter's `provider.data_collection`, so `"deny"` keeps a request on hosts that, by OpenRouter's records, don't train on the prompt. It is not zero retention: some of those hosts still keep prompts for a while, and OpenRouter's separate `zdr` setting covers that. Before, the adapter built a `provider` block only for a route pin, so an app had no way to send this setting and the account's dashboard toggle was the only control. It now rides with the pin or alone, only when the base URL is openrouter.ai, and registry connections and fallbacks pass it through like `providerOrder`. A model with no such host answers OpenRouter's `No endpoints found matching your data policy`, which already classifies as `model`, so a pool moves on to the next candidate.

## [0.26.0] - 2026-10-22

### Breaking

- Rename `@providerkit/core/jev` to `@providerkit/core/decisions`. `createJevClient` becomes `createDecisionClient`, the `Jev*` types become `Decision*`, and `checkKey()` becomes `checkConnection()`. Jev is one supported model, not the interface. The old export is removed rather than kept as an alias.

### Added

- `listOpenRouterDecisionModels()` reads the separate decision-model catalog, including current prices and context limits. Known Span-01 restrictions are exposed as `questionTypes: ["noul"]`; these scoring models are not browser-action selectors.
- `defaultDecisionModel(host)` exposes the same default the client uses, so stored connections can migrate without duplicating model IDs.
- A runnable decision-model probe sends synthetic text through the production client. Mammoth, Elephant and Mercury Decide passed choice, yes/no and score checks on 2026-10-22. Span-01 Lite rejected choice questions and stays available for yes/no scoring only.

## [0.25.3] - 2026-10-22

### Added

- **`opencode` Jev host on `@providerkit/core/jev`.** Calls `https://opencode.ai/zen/v1/systemone` with `jev-1.13-free` by default (or `model: "jev-1.13"` for the paid tier). `jev-1.13-free` works without an `apiKey`, reports `reportedCostUsd: 0`, and retries a 401 anonymously when a stale key is sent.

## [0.25.2] - 2026-10-21

### Fixed

- **OpenCode Go privacy and region blocks now classify as `model`, and missing Go subscriptions as `entitlement`.** OpenCode Go answers `400` when a workspace's Privacy settings block a model that trains on request data (`Allow paid endpoints that train on request data in your workspace's Privacy settings to use it`) or needs Global regions (`Select Global in your workspace's Privacy settings to use it`). Because the status is `400`, it used to classify as `invalid` and stop the fallback pool on the first model instead of rotating to the next candidate. Both wordings (plus OpenRouter's `No endpoints found matching your data policy`) now classify as `model`, and `An active OpenCode Go subscription is required` classifies as `entitlement`.

## [0.25.1] - 2026-10-21

### Added

- **`OPENCODE_CLI_USER_AGENT` and `antigravityUserAgent(model)` are exported.** OpenCode Zen's free tier and Cloud Code Assist both read the User-Agent, and a browser cannot set it on `fetch`: Chromium ignores the header and sends its own. A browser app can now read the exact string and stamp it on the request with `declarativeNetRequest`.

## [0.25.0] - 2026-10-21

### Added

- **`opencode-zen` preset and Console device sign-in.** Serves OpenCode Zen's free and paid models on `https://opencode.ai/zen/v1`, with free models (`minimax-m3.1-flash-free`, `mimo-v2.6-flash-free`, `deepseek-v4.1-flash-free`, `big-pickle`, `glm-5.3-flash-free`) first in the list and default rotation. Routes `claude-`, `gpt-`, `grok-`, `muse-`, `gemini-` and `qwen` models to their own endpoints, formats `ses_` session ids, offers the `read` tool gate on free models, and retries a free model anonymously if a stale key answers 401. `createAuthFlow("opencode-zen", host)` signs in through OpenCode Console's device flow and resolves its relative verification URL.
- **`antigravity` preset and Google Cloud Code Assist OAuth flow.** `createAuthFlow("antigravity", host)` signs in with Google OAuth PKCE (`antigravityAuthorizeUrl`), discovers or onboards the Cloud Code Assist `projectId`, and stores it on the credential. `withToken` and `createRegistry` forward it to the `antigravity` preset, which wraps requests in the Cloud Code Assist agent envelope, maps wire model ids and per-model User-Agent headers, and falls back from the daily host to prod on 403, 404 and 5xx before any output.

### Fixed

- **Gemini's input token count overflow now classifies as `context`.** Gemini answers a prompt over its limit with `The input token count exceeds the maximum number of tokens allowed`. It used to classify as `invalid`, so compaction never ran.
- **Gemini tool and response schemas are sent as written, with only the four shapes Gemini rejects repaired.** `toGeminiToolSchema` now keeps numeric enums, `$ref` / `$defs`, `const`, nullable unions and arrays without `items` intact for `parametersJsonSchema` and `responseJsonSchema`, and repairs only undeclared `required` names, Draft-04 boolean `exclusiveMinimum` / `exclusiveMaximum`, tuple `items`, and recursive `$ref` loops through required properties. `toAntigravityToolSchema` keeps the OpenAPI-subset sanitizer for Cloud Code Assist's `parameters` field.
- **`effort: "none"` on Gemini 3.7+, 4 and Pro models sends `LOW` instead of `MINIMAL`.** Only `gemini-3-flash`, `gemini-3.5-flash`, `gemini-3.6-flash` and the `flash-lite` models accept `MINIMAL`; the rest rejected it with a 400.

## [0.24.0] - 2026-10-19

### Changed

- **Breaking: a tool is read-only or parallel-safe only when it says so.** `defineTool` and `zodTool` now default `isReadOnly` and `isConcurrencySafe` to `false`. Before, both were `true`, so after a crash `repairHistory` could tell the model a write that may have half run was safe to call again. Set `isReadOnly: true` and `isConcurrencySafe: true` on the tools that really are.

### Added

- **`createRegistry` sets up your providers and credentials once.** Name each connection with its preset and one credential (`apiKey`, `keys` or `token`), list chains of refs, then ask for what you need: `providers.get("default", { effort: "high" })`, `providers.get("go/glm-5.3")` or `providers.get("go")`. Each model gets a watchdog, a gate when the connection sets `maxConcurrent`, and a fallback pool when there is more than one model to try. `update(name, config)` swaps a key without a restart, and a provider you took earlier sends the new one on its next call. `status()` shows gate use, benched keys and cooldowns. The [registry guide](https://providerkit.dev/guides/registry/) has the rest.
- **A gate caps how many calls run at once on one connection.** Calls past the cap wait in line, first in first out, and each keeps its slot from its first read until the stream ends, fails, is dropped or is aborted: `withGate(provider, createGate(4))`.
- **`collectTurn` turns a stream into the message you append to history.** It joins the text and the reasoning, puts tool calls back together in index order, and keeps usage, finish reason and source. A tool call that ends with no name throws `overload`: `const { message, usage } = await collectTurn(provider.createStream(history, tools));`
- **`presetAdapter` builds the bare adapter for one preset and one model**, with no fallbacks and no watchdog: `presetAdapter("opencode-go", { apiKey, model: "glm-5.3" })`.
- **`KeyPool.status()` lists each key's tier and when it is back**, never the key itself.
- **A guide for resuming a turn after a crash:** what to save, how to repair it on load, and what stays with your job runner.

### Fixed

- **A provider you rebuild can keep its session.** Pass `instanceSessionId` to `createPresetProvider` or to the OpenAI, Anthropic or Responses adapter, and every build sends that id when a call has no `sessionId`. Before, `withKeyPool` and `withToken` built a new provider per attempt, each with a new random id, so OpenCode Go and the ChatGPT backend saw every call as a new session and the prompt cache missed. The registry does this for you.
- **`drainStream` keeps tool calls.** It used to drop them, so a turn that only called a tool came back looking empty. `Completion.toolCalls` now holds them.

## [0.23.0] - 2026-10-19

### Fixed

- **A turn whose answer arrived is kept when the connection drops after it.** The SSE reader stops at `[DONE]` and the Messages reader at `message_stop`. A read that fails after the finish now ends the stream instead of throwing. Kimi, GLM and OpenCode Go drop the socket there, and you used to get a network error after the whole answer. The usage that comes after the finish may be lost. A Stop still throws.
- **A turn that did not really finish now fails, so it can be retried.** A finish reason the library does not know, like DeepSeek's `insufficient_system_resource` or Gemini's `OTHER` and `MALFORMED_FUNCTION_CALL`, throws a retryable `overload` error. Before, it passed as a normal stop. Every reason Gemini documents is now mapped one by one, and its safety and policy stops read as `content_filter`. Other servers' names for a normal end still read as `stop` (Together's `eos`, Hugging Face TGI's `eos_token` and `stop_sequence`). A context window that filled reads as `length` (Z.ai's `model_context_window_exceeded`, Mistral's `model_length`).
- **A turn that called a tool but ended on `stop` now finishes as `tool_calls`, on every wire,** so your loop runs the tool. A length cut or a filter keeps its own reason, because it may be what broke the call.
- **A stream event that is not JSON fails the stream as `network`.** Before, it was skipped. Keep-alives are dropped before that point, so what failed to parse was a lost delta, tool call or finish.
- **A tool call with no name fails as `overload`, and one with no id gets one,** so its result can be sent back. Responses calls with no `call_id` used to be dropped.
- **A saved or interrupted history no longer comes back a 400.** Every adapter now repairs the history before it sends it. A call with no result gets one saying it was interrupted. A result whose call is missing becomes a user note, and its images stay with it. An id that a later reply reuses gets `_2`, `_3`, and so on, for the call and its result together. Kimi and Gemini restart their ids every reply, so that happened on every second tool turn. The Anthropic adapter also changes characters its ids don't allow, like the `.` and `:` in Kimi's `functions.search:0`, to `_`. The Gemini adapter sends all the results for one turn's parallel calls together. Repair never changes an earlier byte, so the prompt cache still hits.
- **A turn that never got a response is no longer sent again.** When the 300 s progress clock ran out before any response headers arrived, `withStreamRetry` sent the same prompt again. The ChatGPT backend holds its headers while the model thinks, so each retry paid for the thinking again and waited another five minutes, up to three times. That timeout now carries `shouldRetry: false`. It is still a `timeout`, so a fallback pool moves on to the next provider.
- **Callers wait for a recovery probe instead of failing.** While one call tested a candidate whose cooldown had ended, every other call failed with `NoAvailableProviderError` and a 0 ms retry, and `withRetry` spent its attempts at once. They now wait until the probe answers or fails, at most twice, and their own signal can stop the wait. A free backup is still used first.
- **A probe that hangs no longer holds its candidate forever.** After `probeStaleMs` (new, 300 s by default), another call can replace it. Only the call that opened a probe can release it, so two probes can't run at once.
- **One stray 401 no longer benches a busy provider for an hour.** When a call that was already running answers, it clears any cooldown set while it ran. Rate and quota cooldowns stay, because a call that started before a throttle says nothing about the window.
- **`NoAvailableKeyError` carries its deadline.** It is now a `ProviderError` of kind `rate` with `resetAtMs` and `retryAfterMs`, so a key pool inside a fallback chain is benched until its soonest key returns, not for a fixed minute. Its constructor takes `now` as a third argument. A key whose quota is spent is benched until the window resets, not for the Retry-After sent with it.
- **A sign-in server that never answers no longer stalls every call.** Token requests had no timeout, and every call that needed a token waited on the one shared refresh. Each request in `auth/` now gives up after 30 s. The stored credential is kept, so the next call tries again.
- **A refresh no longer spends a refresh token twice.** A call that read the store just before another refresh saved could start a second refresh with a token the first had already used. The refresh now reads the store again before it starts.
- **A GitHub Copilot context overflow now reads as `context`.** Copilot words it "prompt token count of N exceeds the limit of M" (code `model_max_prompt_tokens_exceeded`). It read as `invalid`, so the run stopped instead of compacting.
- **An error inside a 200 stream reads its status only from 400 to 599, and otherwise from its type.** A vendor code such as Z.ai's 1113 (an empty balance) read as a 5xx and landed on `overload`. Now it reads as `quota`. When the error states no status, its `type` decides: `invalid_request_error` is `invalid`, `rate_limit_error` is `rate`, `overloaded_error` is `overload`, and so on. Only an error with no status and no known type is still `overload`.
- **A Responses turn that ends `incomplete` for a reason other than `max_output_tokens` or `content_filter` now throws a retryable `overload`.** It finished as `length`, so an empty turn was told to raise a `maxTokens` it never hit.
- **Any fetch rejection that is not your abort is now `network`, so it is retried.** Before, only rejections in a known wording were, and an unknown one ended the run. A request body that can't be turned into JSON still throws its own `TypeError`.
- **When both subscription windows are full, the later reset is the one reported.** `parseRateLimitReset` and the ChatGPT quota wall used to report the 5-hour reset while the weekly window still blocked every request.
- **The ChatGPT quota wall says which window ran out.** Its `quota` error now sets `window` (`5h`, `weekly` or `monthly`) and names it in the message.
- **`grok-4.5` on `opencode-go` goes to chat completions.** Go serves it there, unlike Grok 4.6 and 4.7, which stay on Responses.

### Changed

- **Retries stop 60 seconds after the first failure.** `withRetry` and `withStreamRetry` take a new `budgetMs` option, 60 000 by default. A retry starts only if it would start within that time, its wait included. An attempt that is already running is never cut. Before, three stalled streams could keep a caller waiting about 15 minutes. Pass a larger `budgetMs` for long jobs, or `Infinity` to turn it off.
- **`reset()` with no argument clears only the pool's own candidates,** so it leaves the cooldowns of other pools that share its store alone.

### Added

- **`repairHistory(messages, { isReadOnly })`** returns the repaired history and the calls that were interrupted. Call it yourself to learn which calls never returned. Pass `isReadOnly` to tell the model which of them are safe to call again.
- **Fallback pools can share their cooldowns.** Pass one `cooldowns` store (a `Map` or a `WeakMap`) to several pools, and a lockout one chain learns benches that candidate in every chain that holds it. Pools that share a store must share `cooldownMs` too. `Cooldown` and `CooldownStore` are exported.
- **`withToken(source, build)` signs every call with the stored sign-in.** It gets a token for each call and passes it to `build` as `apiKey`, with the credential's `baseUrl` and its `ChatGPT-Account-Id` header, so `build` can hand it straight to `createPresetProvider`. If the server answers 401 before any output, it renews the token and sends the call once more. Import it from `@providerkit/core/auth`.
- **`getToken({ rejected })` renews a token the server refused, even before it expires.** Pass the access token that got the 401. If the store already holds a newer token, you get that one with no extra refresh.
- **`AuthHost.timeoutMs`** sets how long a request to a sign-in server may take. The default is 30 s.
- **`onRateLimit` reports how full a subscription window is on every response.** Pass it in `StreamOptions` and it receives `{ utilization, resetAtMs, window }` whenever the response headers report a window, including on turns that succeed. Claude subscriptions and the ChatGPT backend send these headers. API-key accounts and Gemini don't, so it never fires for them. `parseRateLimitReset` also returns `utilization` now.

## [0.22.0] - 2026-10-10

### Fixed

- **Gemini calls no longer send fields Google is about to reject.** Google has said its next models answer `thinking_budget`, `temperature`, `top_p` and `top_k` with a 400. The Gemini adapter now sends a thinking level to every model except Gemini 2, which has no level and keeps its token budget. Before, only ids that contain `gemini-3` got a level, so `gemini-flash-latest`, a model in the `google` preset, got a budget. It also never sends `temperature` or `topP`. Google already ignores them on Gemini 3.6 Flash and later, so the values changed nothing there. On Gemini 2 they did work, and a call that set them now runs at the model's own sampling. The `google-openai` preset drops them too, through a new `noSampling` preset option.

## [0.21.1] - 2026-10-02

### Fixed

- **GLM on `opencode-go` no longer refuses `low` and `medium`.** GLM 5.2 and 5.3 take only `high` and `max`, and 0.21.0 threw an `invalid` error for the other two. `invalid` stops the whole fallback chain, so one low-effort call to GLM ended the turn. `low` and `medium` now send `high`, the least GLM offers, the same as `none` already did. `high` and `max` are unchanged, and MiMo still refuses `max`.

## [0.21.0] - 2026-10-02

### Changed

- **Breaking: `opencode-go-responses` is gone. `opencode-go` serves every Go wire.** The preset now picks the wire from the model id: `minimax-` and `qwen` on Anthropic Messages (the key in `x-api-key`), `gpt-`, `grok-` and `muse-spark-` on Responses, and everything else on chat completions. Replace `createPresetProvider("opencode-go-responses", …)` with `createPresetProvider("opencode-go", { models: ["muse-spark-1.3-contributor", …] })`. A chain can mix wires, and each model in it uses its own. A per-call `model` on a different wire than the provider's own is refused with an `invalid` error before any request, because the endpoint would 404 it as an unknown model. Anthropic requests to Go now carry `x-opencode-session` too.
- **Go's chat models get the reasoning effort they take.** GLM 5.2 and 5.3 take only `high` and `max`: `none` and `high` send `high`, `max` sends `max`, and `low` and `medium` are refused. DeepSeek V4 takes `low` to `max`, and `none` sends `low`. MiMo takes `none`, `low`, `medium` and `high`, and refuses `max`. Other Go models keep the OpenAI spelling. These come from cc-proxy's measurements on live traffic. Note that `qwen3.8-flash`, in the default chain, now goes to Messages instead of chat completions.

### Added

- **`ProviderPreset.routes`** lets a preset serve different models on different wires.

## [0.20.0] - 2026-10-01

### Added

- **`@providerkit/core/auth`: sign in to a subscription and keep the token fresh.** `createAuthFlow(id, host)` signs a person in to ChatGPT, Kimi (`kimi-plan`), Grok, GitHub Copilot, Meta or OpenRouter, and gives you the matching `refresh`. It uses only `fetch`. Your app passes a host with `appName`, `openUrl(url)` and `captureRedirect(...)`, the two things a package can't do. `tokenSource({ load, save, refresh })` returns `getToken()`: two calls at once refresh once, and the new token is saved before it is used. If the server rejects a refresh, it reloads and uses a newer token another tab saved, and only then throws. A network failure keeps the credential. The sign-in code came from TabRunner, now fetch-only. See the new "Sign in to a subscription" guide.
- **Sign-in errors you can tell apart.** A sign-in that ends without a credential throws `SignInError` (`denied`, `expired` or `cancelled`). The other failures are `ProviderError`s coded `token_refused`, `token_incomplete`, `device_response_invalid`, `setup_required` or `refresh_dead`.
- **`baseUrl` on `PresetProviderConfig`.** It replaces the preset's API root, for a vendor that gives each account its own host.

### Fixed

- **The `github-copilot` preset works.** It posted to `/v1/chat/completions` on `api.githubcopilot.com`, which Copilot doesn't serve, so every call failed. It now posts to `/chat/completions` on `api.individual.githubcopilot.com`, sends the headers Copilot's gate checks, and sets `X-Initiator` per call: `user` when the last message is the user's, `agent` after a tool result. GitHub bills a premium request per `user` turn, so this decides what a run costs. Other plans have their own host: pass the sign-in's `credential.baseUrl` as `baseUrl`. A new `initiatorHeader` preset option does this on the OpenAI shape.
- **An OAuth `invalid_grant` is an `auth` error.** A refresh token that was revoked or spent came back as a 400 and classified as `invalid`. It now classifies as `auth`, so a caller is told to sign in again.

## [0.19.0] - 2026-10-01

### Added

- **The `chatgpt` preset keeps the model's reasoning between turns.** It now asks the ChatGPT backend for its encrypted reasoning items and sends them back on the next turn, so the model no longer re-derives its own chain of thought on every step of a tool loop. They arrive once per turn as `reasoningItems` on a chunk, and `drainStream` keeps them on the `Completion`. Put them on the assistant message you store. Only the provider that made them gets them back, so after a fallback they are dropped. At most 8 MiB go back in one request, newest turns first. `messageTokens` counts them, so compaction sees the real size. The `replayReasoning` preset option turns this on for another Responses backend. Go and Grok leave it off, because they may refuse `include`.

### Fixed

- **The docs no longer say reasoning items replay on every Responses provider.** They didn't, and the `chatgpt` preset is the only one that does now.

## [0.18.0] - 2026-10-01

### Added

- **`serviceTier`: ask for the fast or the cheap tier.** Set `serviceTier: "priority"` (faster, costs more) or `"flex"` (slower, costs less) on a call or on a provider, and the OpenAI and Responses shapes send it as `service_tier`. A value on the call wins. Anthropic and Gemini refuse it with an `invalid` error instead of dropping it: Anthropic's own `service_tier` means something else, and Gemini has no such switch. A preset on either shape throws if you set it in the config.

## [0.17.2] - 2026-10-01

### Fixed

- **The `chatgpt` preset's default model no longer fails every call.** It defaulted to `gpt-5.3-codex`, which the ChatGPT backend no longer accepts, so every call that used the default got a 400 that said the model isn't supported with a ChatGPT account. `gpt-5.3-codex-spark` and `gpt-5.4-mini` were in the list too, and the backend rejects them as well. The default is now `gpt-6-sol`. The list holds the eight models the backend accepted on 2026-10-01, from `gpt-6-sol` down to `gpt-5.5`.

## [0.17.1] - 2026-10-01

### Fixed

- **One image Grok won't take no longer fails the whole request.** The Grok backend refuses an image with a side under 8 px, an area under 512 px², or more than 5 MB once decoded. The `grok` preset now replaces each of those with a note the model reads, like `[image omitted: image/png] (4x4 below minimum side 8px)`. A WebP image becomes a note too, because its size can't be checked. Only the last 4 images in a request are sent, and each older one gets a note that says so. The limits come from cc-proxy, which measured them on the live backend.

### Added

- **`gateImages(messages, limits)`** applies the same check to any history, for an app with its own adapter. `ImageLimits` holds the numbers, and the `imageLimits` option sets them on a Responses provider.

## [0.17.0] - 2026-10-01

### Changed

- **A turn that only thought now fails.** `requireContent`, which `withWatchdog` turns on by default, used to count reasoning as an answer. A high-effort model capped at 2,048 tokens spent all of them thinking and answered with an empty string. That passed as a success 22 times in a row in one production app, and the app's JSON parse failed with no hint why. An answer is now text or a tool call. Reasoning still streams as it arrives. An empty `stop` right after a tool result still passes.
- **An empty turn that hit `maxTokens` is `invalid`, not `overload`.** The cap was yours, so retrying it, or walking to a backup model, fails the same way and cools down models that did nothing wrong. The error says so: `the output cap ran out before any answer (2048 of 2048 output tokens went to reasoning). Raise maxTokens or lower effort.` Any other empty turn is still `overload`.

## [0.16.1] - 2026-10-01

### Fixed

- **A long `idleMs` was cut short at 5 minutes.** 0.16.0 added a progress clock with a 5-minute default, and raising `idleMs` didn't raise it. An outer watchdog set to 30 minutes, so a model chain could rotate inside it, aborted the whole chain at 5. When you don't set `progressMs`, it now defaults to `idleMs` if that is longer. A `progressMs` you set is still used as given.

## [0.16.0] - 2026-10-01

Lessons from cc-proxy, a proxy that serves Claude Code over Codex, Kimi, Grok, OpenCode Go and GLM every day. Most of these are bugs it hit live, and this package had too.

### Changed

- **A stream that ends before its turn does now throws.** No finish reason, no terminal event, no `[DONE]`: all four adapters hand over what arrived, then throw a `network` error, the same one a socket dying mid-read throws. Before, the turn ended quietly with no finish and no usage. A caller that never checks the finish kept half an answer as the whole one, and the ledger booked a billed turn as free. A test double that streams without an end signal now fails; give it the one its wire sends.
- **The watchdog runs two clocks.** The idle clock (60 s) now counts any byte, keep-alives included, so a provider that pings while it buffers a long tool call is no longer killed at 60 s. A new progress clock (`progressMs`, 300 s) counts chunks from the moment the request is sent. It still catches a route that only sends keep-alives, and it gives a backend room to think before its first byte: the ChatGPT backend sends nothing for minutes on a large high-effort turn.
- **An empty turn right after a tool result is no longer a failure.** An agent whose answer IS the tool call ends every turn that way. Empty with a length finish, or after a user message, still fails.
- **Responses tools say `strict: true` or `false`, never nothing.** It is `true` only when the schema already qualifies. Left to the default, the backend made optional arguments required and the model invented values for them.

### Added

- **`parallelToolCalls: false`** asks for at most one tool call per turn. Gemini has no such switch, so it refuses `false` with an `invalid` error instead of ignoring it.
- **`TokenUsage.reasoningTokens`**: the thinking share of `outputTokens`, on Responses, the OpenAI dialect and Gemini. It explains a turn that came back empty with a length finish. Anthropic does not report it.
- **`grok` preset** for a Grok subscription (SuperGrok, X Premium), on the backend the Grok CLI uses. `xai` stays the keyed API.
- **`StreamOptions.onActivity`** is called on every byte the stream reads. The watchdog uses it, and so can you.
- **`withoutPatterns`** removes every `pattern` from a JSON Schema, wherever a schema can sit.
- **`streamCut`**, the error an adapter throws when a stream ends early.

### Fixed

- **The `chatgpt` preset failed every call with a 404**, reported as a wrong model id. It now posts to `/backend-api/codex/responses` and sends the `session-id` header the backend keys its cache on.
- **A spent ChatGPT window was retried as a throttle.** `usage_limit_reached` is now `quota`, with its reset time and its window (5 h or weekly) read from the `x-codex-*` headers. A `codex.rate_limits` frame that says the limit is reached, followed by a closed stream, is `quota` too, unless credits cover it.
- **Flagged prompts were retried three times.** `invalid_prompt` and `bio_policy` are `content` now, and never retried.
- **Grok tool calls came back with no name and no arguments.** Grok keys a call by `call_id` alone, and the Responses adapter now follows it.
- **A Responses turn that ended `incomplete` or `failed` read as a clean stop.** The status on the terminal event now decides it. `response.done`, OpenCode's name for that event, is read too.
- **A Gemini prompt blocked outright** was read as a cut stream and retried into the same block. It is `content` now.
- **The ChatGPT backend 400'd any request with a regex it could not compile** in a tool schema, like the one in Claude Code's Artifact tool. Responses tools now go out without `pattern`.
- **Anthropic cache writes were billed twice**, at 2.25× the input rate.
- **Kimi cache hits were billed at the full input rate.** Kimi reports them at `usage.cached_tokens`, which is now read.
- **Parallel tool calls with images 400'd on the OpenAI dialect.** The images went out after each tool result. They now follow the whole run of results.
- **`Retry-After: 1.5` meant "retry now"**, and `retry-after-ms` was ignored. Both are read as waits now.
- **A Claude OAuth 529 benched its model for days.** The account's window reset, sent on every response, was read as the wait. Window headers now count only on a `rate` or `quota` answer.
- **The SSE reader** reads bare-CR line endings, gives up on a frame over 8 MiB instead of buffering forever, and no longer rescans the whole buffer on every read.
- **`sessionId` becomes `prompt_cache_key` on Responses**, so a conversation's turns hit the same cache.

## [0.15.1] - 2026-10-01

### Fixed

- **A forced tool choice failed on every request to Claude Opus 5.5, Sonnet 5.5, Fable 5.1 and Mythos 5.1.** `toolChoice: "required"` or `{ name }` went out as `tool_choice` `any` or `tool`, and Anthropic's Thinking page says these four models "reject forced tool use on every request with a 400 error". They now get no `tool_choice`, which means `auto`, as that page advises. `{ name }` sends only that tool, so the model cannot call a different one. It can still answer in text, so check for the tool call. A Claude id the adapter does not know yet is treated the same way. `"none"` and every other model are unchanged.
- **`effort: "none"` still thought on Claude Sonnet 5.5.** The adapter had no row for it and sent the lowest effort, which thinks when the model judges a turn hard. It now sends `thinking: { type: "between_tools" }`, the model's lowest setting: no thinking before the answer. `disabled` is a 400 on this model.

## [0.15.0] - 2026-09-27

### Added

- **`opencode-go-responses` preset.** OpenCode Go serves Muse Spark Contributor on the Responses API rather than Chat Completions. The preset sends the required session header and defaults to `muse-spark-1.3-contributor`. Live checks passed text, images, strict JSON Schema, parallel tool calls and tool-result round trips.

### Fixed

- **Muse Spark Contributor rejected the shared meanings of `effort: "none"` and `toolChoice: "none"`.** Its lowest reasoning tier is `minimal`, and it accepts only automatic tool choice. The Responses adapter now maps no reasoning to `minimal` for this model and encodes no tools by omitting the tool list. Named and required choices remain explicit so the endpoint refuses unsupported behavior instead of silently weakening it.
- **Responses presets could not send a per-call session header.** They now support the same stable fallback id and `StreamOptions.sessionId` override as Chat Completions presets.

## [0.14.1] - 2026-09-27

### Fixed

- **A watchdog around a model chain cancelled the whole chain instead of rotating.** The fallback pool correctly treats its input `signal` as the caller's cancellation, so `withWatchdog(createPresetProvider(...))` could not distinguish a silent candidate from a person pressing Stop. `createPresetProvider` now accepts `watchdog`; it wraps every model and configured fallback separately, while a caller's `signal` still cancels the whole chain immediately.

## [0.14.0] - 2026-09-27

### Added

- **`opencode-go` preset.** OpenCode Go serves many open models on one key, and each model has its own monthly limit. By default the preset tries `mimo-v2.6-flash`, `mimo-v2.5`, `glm-5.3-flash`, `qwen3.8-flash` and `longcat-2.0`, in that order, and moves to the next when one fails. All five passed plain text, tool calls and json_schema on 2026-09-27. DeepSeek is left out because Go serves it only when the workspace allows Global regions.
- **`models` on `createPresetProvider`.** A chain of models on one endpoint and key: the first answers, and the rest take over in order when it fails. It wins over `model` and the preset's `rotation`, and `fallbacks` still run after it.
- **`StreamOptions.sessionId`.** The conversation or job id. It goes only to endpoints that ask for it (Go reads `x-opencode-session` and refuses a call without it). Everything else ignores it. A call without one uses the provider's own random id.

## [0.13.2] - 2026-09-27

### Fixed

- **0.13.1 broke `parseJsonAnswer` on a fence line that carries a label.** 0.13.1 read everything after `json` on the fence line as the start of the JSON, so a block opened with `json title="report.json"`, `json {.report}` or `json here you go` threw a `JsonAnswerError`, where 0.12.3 had read it. Now that text is tried as the start of the JSON first, and when that doesn't parse, the block's body is read alone. When neither parses, the error names the body's fault if the body opens an object or array, and the whole JSON's fault if it began on the fence line. Skip 0.13.1.

## [0.13.1] - 2026-09-27

### Fixed

- **`parseJsonAnswer` threw when the JSON started on the fence line**, right after the `json`. The rest of that line was dropped along with the language, so the block read as empty, or as only its lines after the first. That rest now counts as the block's first line.

## [0.13.0] - 2026-09-27

### Added

- **`@providerkit/core/jev` asks TypeSafe's Jev model typed questions, on any of the four hosts that serve it.** `createJevClient({ host, apiKey })` takes `typesafe`, `openrouter`, `cloudflare` (with `accountId`) or `vercel`, and `ask(state, questions)` returns one answer per question with its probabilities, plus the usage. Each answer is checked against the question that asked it, and one that fails comes back `null` without failing the others. A choice must name an offered option, carry the full distribution over exactly those options, add up to 1 within rounding drift, and be the most likely option. Failures retry and classify like chat calls, with a 15-second deadline per attempt. `checkKey()` asks one real question, about 40 input tokens. `readAnswer(question, raw)` runs the checks alone, for an app that sends its own request. No price ships: OpenRouter's reported cost lands in `reportedCostUsd`, and `costUsd` prices the rest. OpenRouter was checked live on 2026-09-27. The Cloudflare and Vercel reply shapes come from their docs and another open-source client, not from a live call.
- **`openRouterCostUsd` is exported**, because Jev's OpenRouter bill has the same shape as chat's.

### Fixed

- **Cloudflare's 404 for an account ID that doesn't exist classified as `model`.** The caller went to fix a model ID that was fine. It classifies as `auth` now, on the chat path too.

## [0.12.3] - 2026-09-27

The Claude thinking changes come from Anthropic's documentation, read 2026-09-27: the per-model thinking table and the Thinking and Effort pages. None of it was measured against the live API.

### Added

- **A user turn can carry a file: a PDF, a recording, a video.** The new part is `{ type: "file", mimeType, data }`, base64 bytes like an image part. The Gemini adapter sends it as `inlineData`, the way it sends an image. Gemini takes up to 100 MB of inline data per request, and 50 MB for a PDF (documented, Gemini API "File input methods", read 2026-09-27); nothing here enforces that limit. The OpenAI, Anthropic and Responses adapters throw an `invalid` `ProviderError` before any request goes out, naming the adapter and the media type. The exported converters (`toOpenAIMessages`, `toAnthropicMessages`, `toResponsesInput`) refuse it too, and take the provider id to name as an optional second argument.
- **`parseJsonAnswer(text)` reads the JSON out of a model's answer.** It takes the first fenced block marked `json` or not marked at all, or else the text from the first `{` or `[` to the bracket that closes it, and parses that. A fence counts only at the start of a line, so a JSON value holding a code sample comes back whole. It returns `unknown`, for you to validate. When the text isn't JSON, it throws a `JsonAnswerError` whose `text` holds the first 2,000 characters of the answer and whose `cause` is the `SyntaxError`. No adapter calls it.

### Fixed

- **Any `effort` above `"none"` failed on current Claude models.** The Anthropic adapter asked for thinking with `thinking: { type: "enabled", budget_tokens }`. Every Claude from Opus 4.7 on answers that with a 400. From the 4.6 models on, a graded effort now sends `thinking: { type: "adaptive" }` and `output_config: { effort }`.
- **`effort: "none"` let current Claude models think.** The adapter said `"none"` by sending no `thinking` field, which meant "off" up to Claude 4.5. Claude Sonnet 5 and Opus 5 think by default. Fable 5 and 5.1, Mythos 5 and 5.1, Mythos Preview and Opus 5.5 can't stop. Now `"none"` sends `thinking: { type: "disabled" }` to Sonnet 5, and `output_config: { effort: "low" }` to the models that have no off. Opus 5 gets `low` too, although it accepts `disabled`: with thinking off it can write a tool call into its text, and that call never runs. Opus 4.6 to 4.8 and Sonnet 4.6 don't think unless asked, so `"none"` still sends nothing there.
- **A tool loop with an `effort` broke Claude 4.5's thinking rule from its second request.** Claude 4.5 and older have only extended thinking, which requires a thinking request's last assistant turn to start with a thinking block. The adapter sends no thinking blocks back, so every request that returned tool results broke a rule the docs say the API enforces. Whether the API refused those requests or quietly dropped thinking was not measured. Now those requests carry no `thinking` field and run without thinking. The first request of each turn still thinks, and so does the next user turn. The docs say turning thinking off in the middle of a turn doesn't cause an error. Other vendors on the Anthropic wire get the same bytes as before.
- **A forced tool choice with an `effort` failed on Claude 4.5 and older.** `toolChoice: "required"` or `{ name }` went out as `tool_choice` `any` or `tool` beside `thinking: { type: "enabled" }`, and Anthropic's Thinking page says forcing a tool "results in an error" in that mode. Now a request that forces a tool on these models carries no `thinking` field, so the tool you asked for wins. `auto` and `none` still think. Other vendors on the Anthropic wire get the same bytes as before.
- **`effort: "none"` on OpenRouter no longer lets MiMo v2.6 Flash or gpt-5-mini think.** An adopter's matrix measured both on 2026-09-27, with one pinned host per model and two runs per cell. With no `reasoning` field, MiMo used 57 and 47 reasoning tokens on Xiaomi's host (103–151 on DeepInfra in a 2026-09-26 sweep), and every explicit off gave 0, so `xiaomi/mimo-v2.6-flash` now gets `{ reasoning: { effort: "none" } }`. gpt-5-mini used 320 with the field omitted and answered every off with a 400; `minimal` gave 0 where `low` gave 64, so `openai/gpt-5-mini` now gets `{ reasoning: { effort: "minimal" } }`. That exact id only: gpt-5 and gpt-5-nano were not measured. GLM 5.3 Flash still gets `low`. Every other model still gets no field, on purpose: a model nobody measured may be one whose reasoning is mandatory, and an off would turn every call to it into a 400.
- **A `temperature` or `topP` failed every request on the newest Claude models.** From Opus 4.7 on, a non-default value is a 400, whether or not the model thinks. The adapter now leaves both out for those models, as it already did whenever it asked for thinking.

### Changed

- **The adapter picks the thinking fields from the model id**, including a per-call `model`. A `claude-` id it doesn't know is treated like the newest models. Claude 4.5 and older keep the thinking budget, and so does every other vendor on the Anthropic wire (Z.ai, MiniMax, Kimi, Qwen). Those endpoints get the same bytes as before. `explicitNone` is ignored from Claude 4.6 on.
- **Opus 4.6 and Sonnet 4.6 move from the thinking budget to adaptive thinking.** Both still accept a budget, but Anthropic has deprecated it. Adaptive thinking has no budget of its own and shares `maxTokens` with the answer, so raise `maxTokens` at `high` and `max`.

## [0.12.2] - 2026-09-26

### Fixed

- **`effort: "none"` on OpenRouter no longer leaves GLM 5.3 Flash free to think.** The adapter said `"none"` by sending no `reasoning` field, because a 2026-09-14 reading found that this turned GLM's thinking off. It depends on the host. A production classify body, sent to each of 28 hosts alone, made 18 of them think with the field left out, and GLM answers both explicit offs (`effort: "none"`, `enabled: false`) with a 400. `reasoning: { effort: "low" }` gave 0 reasoning tokens on every host that answered it except Sail Research (1) and Wafer, which is inverted. So for `z-ai/glm-5.3-flash`, `"none"` now sends `{ reasoning: { effort: "low" } }`. Every other model still gets no field: DeepSeek V4 Flash measured the reverse, with 0 reasoning tokens when the field is left out and thinking at `"low"`.

### Added

- **`effortParams` takes the model id as an optional third argument.** The OpenAI-shape adapter passes the id each request names, including a per-call `model`. Called without it, `effortParams` returns what it did before.

## [0.12.1] - 2026-09-26

### Fixed

- **A model id the provider does not serve is now a `model` error, not `invalid`, for DeepSeek, Z.ai and OpenRouter.** All three answer it with a 400, and a 400 whose words the classifier does not know is `invalid`. `invalid` has no fallback cooldown, so a `FallbackPool` sent the same request to that provider on every call and got the same 400 back. As `model`, the provider rests for an hour after its first refusal, and the pool stops calling it. The new wordings are DeepSeek's "The supported API model names are …", Z.ai's code 1211 "Unknown Model", and OpenRouter's "… is not a valid model ID".

## [0.12.0] - 2026-09-26

### Added

- **The price OpenRouter reports for each call.** OpenRouter serves one model id from many hosts, and they charge different prices, so a rate you pass can only describe one of them. The OpenAI-shape adapter now reads the `usage.cost` OpenRouter puts on the last frame of a stream into a new field, `TokenUsage.reportedCostUsd`. `costUsd` and `UsageTracker` bill it over your rate, and a tracker counts it even with no rate. A free call reads as `0`. A negative or non-number cost is dropped and your rate prices the call. With your own provider key (BYOK), `cost` is only OpenRouter's fee, so the adapter adds `cost_details.upstream_inference_cost` to report the whole bill. The adapter sends no `usage: { include: true }`: OpenRouter's docs say the cost now comes on every response and the flag does nothing. Other providers are unchanged.

### Changed

- **`costUsd` returns `usage.reportedCostUsd` when it is set**, whatever rate you pass. `addUsage` still returns only the token counts, so a sum is priced by the rate.

## [0.11.3] - 2026-09-25

### Fixed

- **`createPresetProvider("zai")` left no room to answer.** It sent no `maxTokens`, so the Anthropic adapter's 8,192 default applied. GLM 5.3 Flash at effort `"high"` spent all of it reasoning and ended the turn with no text and no tool call. `createZaiCodingProvider` already defaulted to 65,536, so the same model worked through one factory and failed through the other. A preset row can now set `maxTokens`, `zai`'s is 65,536, and both factories read it. A `maxTokens` you pass still wins.

## [0.11.2] - 2026-09-25

### Fixed

- **`probeJsonWithTools` makes its calls one at a time.** It used to fire all `samples × 2` at once. A flat-rate plan caps concurrent requests, and six at once on a Z.ai Coding Plan key came back with some 429s. Behind a fallback chain, the next model answered those calls, and the table scored that model's answer as this one's. The same app logged `1/3, 3/3`, `3/3, 2/3` and `1/3, 1/3` on four boots of one unchanged model. Probe each provider on its own, not a fallback chain.

## [0.11.1] - 2026-09-21

### Fixed

- **Gemini 2 cannot take a response schema beside tools.** The adapter sent both whenever `jsonWithTools` was not `"prompt"`, and Gemini 2.x answers that with `400 "Function calling with a response mime type: 'application/json' is unsupported"`, so every tool-carrying call to a 2.x model failed outright. On that generation the model id decides and `jsonWithTools` is ignored: the schema travels in the prompt, the one way it can. Gemini 3 serves both and keeps the enforced schema.

## [0.11.0] - 2026-09-21

### Added

- **OpenRouter app attribution (`siteUrl`, `siteName`).** Sent as `HTTP-Referer` and `X-Title` so a deployment shows up in OpenRouter's rankings under its own name.

## [0.10.0] - 2026-09-14

### Added

- **Wire Tool Schema Sanitization (`toGeminiToolSchema` & `toAnthropicToolSchema`)**:
  - `toGeminiToolSchema`: converts nullable unions (`anyOf: [{ type: "string" }, { type: "null" }]` and `type: ["string", "null"]`) to OpenAPI 3.0 `{ type: "string", nullable: true }`, converts numeric enums to strings, converts `const` to `enum: [val]`, ensures arrays have explicit item schemas, and strips unsupported keywords (`$schema`, `definitions`, `additionalProperties: true`).
  - `toAnthropicToolSchema`: unwraps and merges root `anyOf` / `oneOf` / `allOf` unions into a unified root `{ type: "object", properties: ... }` schema so Anthropic's Messages API does not reject requests with 400 invalid request errors.
- **Wire Tool Argument & ID Repair (`findLastValidJsonObject` & `normalizeToolId`)**:
  - `findLastValidJsonObject`: rescues concatenated or prepended JSON payloads (e.g. `{}{"query":"foo"}` or `{"a":1}{"b":2}`) emitted by gateways or streaming cutoffs.
  - `normalizeToolId`: synthesizes deterministic fallback IDs for empty or whitespace tool call IDs, and bounds/hashes IDs exceeding 64 characters to satisfy ChatGPT Responses API constraints.
- **Context Overflow Token Margin Extraction (`parseContextOverflow`)**:
  - Extracts `inputTokens`, `maxTokens`, `contextLimit`, and `excessTokens` from Anthropic and gateway context overflow errors for reactive retry margin calculation.
- **OpenRouter Sticky Routing (`openRouterHostFor` & `pinHost`)**:
  - Automatically pins OpenRouter requests to the first-party model vendor host (`order: ["<vendor>"]`, `allow_fallbacks: true`) to preserve server-side KV prompt caching across multi-turn agent conversations.
- **Diagnostics Probe Script (`bun run probe:model <preset> [model]`)**:
  - Comprehensive live diagnostic battery testing connectivity/latency, JSON schema structured output, tool calling in isolation, and `jsonWithTools` prompt vs response_format coexistence.
- **Usage Rollbacks (`subtractUsage` & `UsageTracker.subtract`)**:
  - Clamps each field (`inputTokens`, `cachedInputTokens`, `cacheWriteTokens`, `outputTokens`, `costUsd`) at zero so optimistic or speculative stream rollbacks cannot corrupt the ledger.

### Changed

- **Gemini Thinking Configuration**:
  - Dynamically switches between Gemini 3+ `thinkingLevel` (`MINIMAL`, `LOW`, `MEDIUM`, `HIGH`) and Gemini 2.x `thinkingBudget` based on model version, preventing `400: Thinking level is not supported for this model`.
  - Updated all golden test suites to use late-2026 flagships (`gemini-3.5-pro`).

## [0.9.0] - 2026-09-13

### Added

- **Centralized `isRetryable` Predicate**:
  - Evaluates error retryability across `ProviderError`, network/transport failures, server directives (`x-should-retry`), and rate-limit wait bounds (`maxWaitMs`).
  - Integrated into `withRetry` by default.
- **Preset Expansion**:
  - Expanded preset catalog to 45 endpoints with dual Anthropic and OpenAI wire configurations for Chinese coding-plan providers (`qwen`, `zai`, `kimi`, `minimax`).

## [0.8.1] - 2026-09-13

### Added

- **Extended Error Parsing**:
  - Added Go-style duration parsing (`parseDurationMs`), countdown prose parsing, and enhanced rate limit window recognition.

## [0.8.0] - 2026-09-13

### Added

- **Preset-ID Fallback Specifications (`FallbackSpec`)**:
  - Consumers declare cross-provider fallbacks by preset ID rather than hand-building `Provider` instances.
- **Dynamic Model Capabilities Resolution (`resolveModelCapabilities`)**:
  - Query model capabilities on-demand with 24-hour TTL caching and ID normalization.
