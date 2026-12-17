/**
 * Client-side helpers for Google Gemini 3.x and Gemma compatibility in n8n:
 *   1. Preserves `extra_content.google.thought_signature` across multi-turn
 *      tool calls (which @langchain/openai drops when converting AIMessage.tool_calls
 *      back into OpenAI wire parameters).
 *   2. Separates/strips inline `<thought>...</thought>` blocks emitted by Gemma
 *      models so internal reasoning does not leak into the final answer.
 *   3. Filters out retired and non-chat models (TTS, image, audio, robotics,
 *      embeddings, etc.) from the node's model dropdown.
 */

const NON_CHAT_MODEL_RE =
	/(?:^|[-_])(tts|image|imagen|veo|lyria|native-audio|live|transcribe|robotics|computer-use|deep-research|embedding|aqa|bison|gecko|nano-banana)(?:[-_]|$)/i;

const RETIRED_GEMINI_RE =
	/^gemini-(?:1\.0|1\.5|2\.0|2\.5-flash(?:$|[-_]))|^gemini-pro(?:-vision)?$/i;

export function isUsableChatModelId(id: string): boolean {
	const trimmed = id.trim();
	if (!trimmed) return false;
	if (NON_CHAT_MODEL_RE.test(trimmed)) return false;
	if (RETIRED_GEMINI_RE.test(trimmed)) return false;
	return true;
}

type JsonObj = Record<string, unknown>;

function isObj(v: unknown): v is JsonObj {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function extractExtraContentFromToolCall(tc: unknown): JsonObj | null {
	if (!isObj(tc)) return null;
	if (isObj(tc.extra_content)) {
		return tc.extra_content;
	}
	const sig = tc.thought_signature ?? tc.thoughtSignature;
	if (typeof sig === 'string' && sig.length > 0) {
		return { google: { thought_signature: sig } };
	}
	return null;
}

export function extractThoughtBlocks(text: string): { content: string; thoughts: string } {
	const parts: string[] = [];
	const stripped = text.replace(/<thought>([\s\S]*?)<\/thought>\s*/gi, (_match, inner: string) => {
		const trimmed = inner.trim();
		if (trimmed) parts.push(trimmed);
		return '';
	});
	return { content: stripped, thoughts: parts.join('\n\n') };
}

/**
 * Stateful streaming filter that removes `<thought>...</thought>` spans even when
 * opening/closing tags are split across SSE text delta chunks.
 */
export function createStreamingThoughtStripper() {
	let inThought = false;
	let pending = '';
	let trimNextLeadingWs = false;
	const OPEN = '<thought>';
	const CLOSE = '</thought>';

	function longestTagPrefix(str: string, tag: string): number {
		const lower = str.toLowerCase();
		const max = Math.min(lower.length, tag.length - 1);
		for (let len = max; len >= 1; len--) {
			if (lower.endsWith(tag.slice(0, len))) return len;
		}
		return 0;
	}

	return {
		push(chunk: string): string {
			let data = pending + chunk;
			pending = '';
			let out = '';

			while (data.length > 0) {
				if (!inThought) {
					if (trimNextLeadingWs) {
						const strippedWs = data.replace(/^\s+/, '');
						if (strippedWs.length === 0) {
							return out;
						}
						data = strippedWs;
						trimNextLeadingWs = false;
					}
					const idx = data.toLowerCase().indexOf(OPEN);
					if (idx !== -1) {
						out += data.slice(0, idx);
						data = data.slice(idx + OPEN.length);
						inThought = true;
						continue;
					}
					const hold = longestTagPrefix(data, OPEN);
					if (hold > 0) {
						out += data.slice(0, data.length - hold);
						pending = data.slice(data.length - hold);
					} else {
						out += data;
					}
					break;
				} else {
					const idx = data.toLowerCase().indexOf(CLOSE);
					if (idx !== -1) {
						data = data.slice(idx + CLOSE.length);
						inThought = false;
						trimNextLeadingWs = true;
						continue;
					}
					const hold = longestTagPrefix(data, CLOSE);
					pending = hold > 0 ? data.slice(data.length - hold) : '';
					break;
				}
			}

			return out;
		},
		flush(): string {
			const tail = !inThought ? pending : '';
			pending = '';
			return tail;
		},
	};
}

interface CompletionsCarrier {
	completionWithRetry?: (request: JsonObj, requestOptions?: unknown) => Promise<unknown>;
}

interface ChatModelLike extends CompletionsCarrier {
	completions?: CompletionsCarrier;
	withConfig?: (config: JsonObj) => unknown;
}

/**
 * Wrap `@langchain/openai` `ChatOpenAI` (and its internal `completions` delegate
 * plus any clones created via `withConfig` / `bindTools`) so:
 *   - Every tool call's `extra_content` (including `google.thought_signature`)
 *     returned on Turn 1 (streaming or non-streaming) is cached by `tool_call.id`
 *     and re-attached to outgoing `messages[].tool_calls[]` on Turn 2+.
 *   - Inline `<thought>...</thought>` blocks (such as from Gemma models) are
 *     stripped from `content` and preserved separately on `reasoning_content`.
 */
export function wrapOpenAiModelForGemini(
	model: unknown,
	options: { stripThoughts?: boolean } = {},
	sharedStore?: Map<string, JsonObj>,
): void {
	const stripThoughts = options.stripThoughts !== false;
	if (!isObj(model) && typeof model !== 'object') return;
	if (model === null) return;

	const extraByToolCallId = sharedStore ?? new Map<string, JsonObj>();

	const captureToolCalls = (toolCalls: unknown, idByIndex?: Map<string, string>, choiceIndex = 0) => {
		if (!Array.isArray(toolCalls)) return;
		for (let i = 0; i < toolCalls.length; i++) {
			const tc = toolCalls[i];
			if (!isObj(tc)) continue;
			const tcIndexKey = `${choiceIndex}:${typeof tc.index === 'number' ? tc.index : i}`;
			if (typeof tc.id === 'string' && tc.id.length > 0 && idByIndex) {
				idByIndex.set(tcIndexKey, tc.id);
			}
			const resolvedId =
				typeof tc.id === 'string' && tc.id.length > 0
					? tc.id
					: idByIndex?.get(tcIndexKey);
			const extra = extractExtraContentFromToolCall(tc);
			if (resolvedId && extra) {
				extraByToolCallId.set(resolvedId, extra);
			}
		}
	};

	const restoreRequestSignatures = (request: JsonObj): JsonObj => {
		if (!Array.isArray(request.messages)) return request;
		let changed = false;
		const messages = request.messages.map((msg) => {
			if (!isObj(msg) || msg.role !== 'assistant' || !Array.isArray(msg.tool_calls)) {
				return msg;
			}
			let msgChanged = false;
			const toolCalls = msg.tool_calls.map((tc) => {
				if (!isObj(tc) || isObj(tc.extra_content)) return tc;
				const id = typeof tc.id === 'string' ? tc.id : '';
				const saved = id ? extraByToolCallId.get(id) : undefined;
				if (!saved) return tc;
				msgChanged = true;
				return { ...tc, extra_content: saved };
			});
			if (!msgChanged) return msg;
			changed = true;
			return { ...msg, tool_calls: toolCalls };
		});
		return changed ? { ...request, messages } : request;
	};

	const processJsonResponse = (res: unknown): unknown => {
		if (!isObj(res) || !Array.isArray(res.choices)) return res;
		for (const choice of res.choices) {
			if (!isObj(choice) || !isObj(choice.message)) continue;
			captureToolCalls(choice.message.tool_calls);
			if (stripThoughts && typeof choice.message.content === 'string') {
				const { content, thoughts } = extractThoughtBlocks(choice.message.content);
				if (thoughts) {
					choice.message.content = content;
					if (typeof choice.message.reasoning_content !== 'string') {
						choice.message.reasoning_content = thoughts;
					}
				}
			}
		}
		return res;
	};

	const wrapStream = async function* (
		iterable: AsyncIterable<unknown>,
	): AsyncGenerator<unknown, void, unknown> {
		const idByIndex = new Map<string, string>();
		const strippersByChoice = new Map<number, ReturnType<typeof createStreamingThoughtStripper>>();

		for await (const rawChunk of iterable) {
			if (!isObj(rawChunk) || !Array.isArray(rawChunk.choices)) {
				yield rawChunk;
				continue;
			}
			for (let ci = 0; ci < rawChunk.choices.length; ci++) {
				const choice = rawChunk.choices[ci];
				if (!isObj(choice)) continue;
				const choiceIdx = typeof choice.index === 'number' ? choice.index : ci;
				if (isObj(choice.delta)) {
					captureToolCalls(choice.delta.tool_calls, idByIndex, choiceIdx);
					if (stripThoughts && typeof choice.delta.content === 'string') {
						let stripper = strippersByChoice.get(choiceIdx);
						if (!stripper) {
							stripper = createStreamingThoughtStripper();
							strippersByChoice.set(choiceIdx, stripper);
						}
						choice.delta.content = stripper.push(choice.delta.content);
					}
				}
			}
			yield rawChunk;
		}
	};

	const patchCarrier = (carrier: CompletionsCarrier | undefined) => {
		if (!carrier || typeof carrier.completionWithRetry !== 'function') return;
		const original = carrier.completionWithRetry;
		carrier.completionWithRetry = async function (
			this: unknown,
			request: JsonObj,
			requestOptions?: unknown,
		): Promise<unknown> {
			const patchedRequest = restoreRequestSignatures(request);
			const result = await original.call(this, patchedRequest, requestOptions);
			if (patchedRequest.stream && isObj(result) && Symbol.asyncIterator in result) {
				return wrapStream(result as unknown as AsyncIterable<unknown>);
			}
			return processJsonResponse(result);
		};
	};

	const chatModel = model as ChatModelLike;
	patchCarrier(chatModel);
	patchCarrier(chatModel.completions);

	if (typeof chatModel.withConfig === 'function') {
		const originalWithConfig = chatModel.withConfig;
		chatModel.withConfig = function (this: unknown, config: JsonObj): unknown {
			const next = originalWithConfig.call(this, config);
			wrapOpenAiModelForGemini(next, options, extraByToolCallId);
			return next;
		};
	}
}
