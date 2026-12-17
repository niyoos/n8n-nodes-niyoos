import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { dist, fakeNode } from './helpers.mjs';

const { NiyoosChatModel } = dist('nodes/NiyoosChatModel/NiyoosChatModel.node.js');
const { isUsableChatModelId, extractThoughtBlocks, createStreamingThoughtStripper } = dist('nodes/shared/gemini.js');

function ctx({ model = 'gemini-3.8-flash', options = {} } = {}) {
	return {
		getNode: () => fakeNode,
		getCredentials: async () => ({ agentApiKey: 'sk-aiwos-test-not-real', baseUrl: 'https://api.niyoos.example/proxy/v1/' }),
		getNodeParameter: (name, _i, fallback) => (name === 'model' ? model : name === 'options' ? options : fallback),
		getWorkflow: () => ({ id: 'QYGcTv9Q12nsflWq', name: 'wf', active: true }),
		getExecutionId: () => '7',
		addInputData: () => ({ index: 0 }),
		addOutputData: () => {},
		helpers: {
			getSecureEgressFilter: () => undefined,
			httpRequestWithAuthentication: async () => ({
				object: 'list',
				data: [
					{ id: 'gemini-3.8-flash' },
					{ id: 'gemini-3.5-flash-lite' },
					{ id: 'gemma-4-26b-a4b-it' },
					{ id: 'gemini-2.5-flash' },
					{ id: 'gemini-2.5-flash-lite' },
					{ id: 'gemini-2.0-flash' },
					{ id: 'gemini-2.5-flash-preview-tts' },
					{ id: 'gemini-2.5-flash-image' },
					{ id: 'gemini-robotics-er-1.5-preview' },
					{ id: 'imagen-3.0-generate-002' },
				],
			}),
		},
		logger: { debug() {}, info() {}, warn() {}, error() {} },
	};
}

test('getModels filters out retired and non-chat Gemini models', async () => {
	const list = await new NiyoosChatModel().methods.loadOptions.getModels.call(ctx());
	assert.deepEqual(
		list.map((o) => o.value),
		['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemma-4-26b-a4b-it'],
	);
	assert.equal(isUsableChatModelId('gemini-2.5-flash'), false);
	assert.equal(isUsableChatModelId('gemini-2.5-flash-lite'), false);
	assert.equal(isUsableChatModelId('gemini-2.5-flash-native-audio-preview'), false);
	assert.equal(isUsableChatModelId('claude-haiku-4-5'), true);
});

test('supplyData enforces 60s default timeout and forwards reasoningEffort and streaming', async () => {
	const defaultOut = await new NiyoosChatModel().supplyData.call(ctx(), 0);
	assert.equal(defaultOut.response.timeout, 60000);

	const customOut = await new NiyoosChatModel().supplyData.call(
		ctx({ options: { timeout: 15000, reasoningEffort: 'low', streaming: true } }),
		0,
	);
	assert.equal(customOut.response.timeout, 15000);
	assert.equal(customOut.response.streaming, true);
	assert.deepEqual(customOut.response.reasoning, { effort: 'low' });
});

test('preserves and re-injects thought_signature across non-streaming tool-call turns', async () => {
	const out = await new NiyoosChatModel().supplyData.call(ctx(), 0);
	const m = out.response;

	const wireBodies = [];
	const mockFetch = async (_url, init) => {
		wireBodies.push(JSON.parse(String(init.body)));
		const payload =
			wireBodies.length === 1
				? {
						id: 'resp-1',
						model: 'gemini-3.8-flash',
						object: 'chat.completion',
						created: 1700000000,
						choices: [
							{
								index: 0,
								finish_reason: 'tool_calls',
								message: {
									role: 'assistant',
									content: null,
									tool_calls: [
										{
											id: 'call_calc_42',
											type: 'function',
											function: { name: 'calculator', arguments: '{"input":"1234*5678"}' },
											extra_content: {
												google: { thought_signature: 'SIG_TURN1_XYZ==' },
											},
										},
									],
								},
							},
						],
						usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
					}
				: {
						id: 'resp-2',
						model: 'gemini-3.8-flash',
						object: 'chat.completion',
						created: 1700000001,
						choices: [
							{
								index: 0,
								finish_reason: 'stop',
								message: { role: 'assistant', content: '7,006,652' },
							},
						],
						usage: { prompt_tokens: 25, completion_tokens: 4, total_tokens: 29 },
					};
		return new Response(JSON.stringify(payload), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		});
	};
	m.fields.configuration.fetch = mockFetch;
	m.completions.clientConfig.fetch = mockFetch;

	const bound = m.bindTools([
		{
			type: 'function',
			function: {
				name: 'calculator',
				description: 'Do math',
				parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
			},
		},
	]);

	// Turn 1
	const ai1 = await bound.invoke([new HumanMessage('What is 1234 x 5678?')]);
	assert.equal(ai1.tool_calls[0].id, 'call_calc_42');

	// Turn 2 (clean AIMessage with tool_calls only, matching LangChain/n8n Agent conversion)
	const ai2 = await bound.invoke([
		new HumanMessage('What is 1234 x 5678?'),
		new AIMessage({ content: '', tool_calls: ai1.tool_calls }),
		new ToolMessage({ tool_call_id: 'call_calc_42', content: '7006652' }),
	]);
	assert.equal(ai2.content, '7,006,652');
	assert.equal(wireBodies.length, 2);
	assert.deepEqual(wireBodies[1].messages[1].tool_calls[0].extra_content, {
		google: { thought_signature: 'SIG_TURN1_XYZ==' },
	});
});

test('preserves thought_signature across streaming deltas and strips Gemma <thought> blocks', async () => {
	const out = await new NiyoosChatModel().supplyData.call(
		ctx({ model: 'gemma-4-26b-a4b-it', options: { streaming: true } }),
		0,
	);
	const m = out.response;

	const wireBodies = [];
	const sseOf = (events) =>
		events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';

	m.fields.configuration.fetch = async (_url, init) => {
		wireBodies.push(JSON.parse(String(init.body)));
		const sse =
			wireBodies.length === 1
				? sseOf([
						{
							id: 'chunk-1',
							object: 'chat.completion.chunk',
							created: 1700000000,
							model: 'gemma-4-26b-a4b-it',
							choices: [
								{
									index: 0,
									delta: {
										role: 'assistant',
										tool_calls: [{ index: 0, id: 'call_stream_1', type: 'function', function: { name: 'calculator', arguments: '{"input":"2*3"}' } }],
									},
								},
							],
						},
						{
							id: 'chunk-2',
							object: 'chat.completion.chunk',
							created: 1700000000,
							model: 'gemma-4-26b-a4b-it',
							choices: [
								{
									index: 0,
									finish_reason: 'tool_calls',
									delta: {
										tool_calls: [{ index: 0, extra_content: { google: { thought_signature: 'SIG_STREAM_777==' } } }],
									},
								},
							],
						},
					])
				: sseOf([
						{
							id: 'c1',
							object: 'chat.completion.chunk',
							created: 1700000001,
							model: 'gemma-4-26b-a4b-it',
							choices: [{ index: 0, delta: { role: 'assistant', content: '<tho' } }],
						},
						{
							id: 'c2',
							object: 'chat.completion.chunk',
							created: 1700000001,
							model: 'gemma-4-26b-a4b-it',
							choices: [{ index: 0, delta: { content: 'ught>The calculation is complete.</tho' } }],
						},
						{
							id: 'c3',
							object: 'chat.completion.chunk',
							created: 1700000001,
							model: 'gemma-4-26b-a4b-it',
							choices: [{ index: 0, delta: { content: 'ught>\n6' }, finish_reason: 'stop' }],
						},
					]);

		return new Response(sse, {
			status: 200,
			headers: { 'content-type': 'text/event-stream' },
		});
	};
	m.completions.clientConfig.fetch = m.fields.configuration.fetch;

	const stream1 = await m.stream([new HumanMessage('2*3')]);
	for await (const _chunk of stream1) {
		// consume Turn 1 stream
	}

	const stream2 = await m.stream([
		new HumanMessage('2*3'),
		new AIMessage({ content: '', tool_calls: [{ id: 'call_stream_1', name: 'calculator', args: { input: '2*3' }, type: 'tool_call' }] }),
		new ToolMessage({ tool_call_id: 'call_stream_1', content: '6' }),
	]);
	let finalText = '';
	for await (const chunk of stream2) {
		finalText += typeof chunk.content === 'string' ? chunk.content : '';
	}

	assert.equal(finalText, '6');
	assert.deepEqual(wireBodies[1].messages[1].tool_calls[0].extra_content, {
		google: { thought_signature: 'SIG_STREAM_777==' },
	});

	// Pure helper assertions
	const extracted = extractThoughtBlocks('<thought>internal</thought>\nFinal answer');
	assert.equal(extracted.thoughts, 'internal');
	assert.equal(extracted.content, 'Final answer');

	const stripper = createStreamingThoughtStripper();
	assert.equal(stripper.push('<thought>abc</thought> Hello') + stripper.flush(), 'Hello');
});
