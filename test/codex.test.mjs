// Where n8n files the Niyoos Chat Model (Niyoos P-406, 2026-11-01). n8n's loader takes a node's codex
// from its own description first (n8n-core directory-loader.js, measured on n8n 2.45.7), and that is
// what puts the model in an AI Agent's "Chat Model" list: AI → Language Models, with a language-model
// output. The separate <node>.node.json must use n8n's fixed community categories ("AI" is refused by
// `npm run lint`, @n8n/community-nodes/valid-node-categories), so it is NOT compared with the description.
// Reads the BUILT dist/ — the published bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dist, root } from './helpers.mjs';

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

function description(rel) {
	const mod = dist(rel.replace(/^dist\//, ''));
	const Cls = Object.values(mod).find((v) => typeof v === 'function');
	return new Cls().description;
}

test("the chat model declares itself where an AI Agent's Chat Model list looks", () => {
	const rel = pkg.n8n.nodes.find((n) => n.includes('NiyoosChatModel'));
	assert.ok(rel, 'the chat model is registered in package.json');
	const d = description(rel);
	assert.deepEqual(d.outputs, ['ai_languageModel']);
	assert.ok(d.codex.categories.includes('AI'));
	assert.ok(d.codex.subcategories.AI.includes('Language Models'));
	assert.ok(d.codex.subcategories['Language Models'].includes('Chat Models (Recommended)'));
});

test('every registered node ships its codex file beside it, with at least one category', () => {
	for (const rel of pkg.n8n.nodes) {
		const file = JSON.parse(readFileSync(join(root, rel.replace(/\.js$/, '.json')), 'utf8'));
		assert.ok(Array.isArray(file.categories) && file.categories.length > 0, `${rel}: no categories`);
	}
});
