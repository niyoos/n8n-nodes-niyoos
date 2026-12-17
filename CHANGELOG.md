# Changelog

## 1.1.3

- **Preserved Gemini 3.x `thought_signature` across tool calls.** Tool-call turns now cache and re-inject `extra_content` (`thought_signature`) across both non-streaming JSON and streaming SSE turns, including `bindTools()` clones, so Gemini 3.x agents no longer fail on Turn 2.
- **Filtered retired and non-chat models.** `getModels()` hides retired Gemini families (`1.x`, `2.0`, `2.5-flash*`, `gemini-pro`) and non-chat endpoints (TTS, image, video, live, audio, embeddings).
- **Timeout, reasoning effort, streaming, and Gemma thought stripping.** Enforced the 60s default timeout when `Timeout` is unset, and added **Reasoning Effort**, **Streaming**, and **Strip Thought Blocks** (default on, removing `<thought>...</thought>` from Gemma output) options on **Niyoos Chat Model**.

## 1.1.2

- **Guarded where the chat model is filed.** A test now fails if the Niyoos Chat Model ever stops
  declaring itself an AI → Language Models → Chat Models node with a language-model output — what
  puts it in an AI Agent's "Chat Model" list. (Its separate codex file keeps the "Development"
  category: n8n allows only its fixed list of categories there, and "AI" is not one of them.)
- **README:** how to find the model from an AI Agent (the **+** under Chat Model), and that n8n
  Cloud needs the package installed from the node panel first.
- Everything in 1.1.0 and 1.1.1 (workflow-only loop stops, clearer stop and endpoint messages,
  provenance-only publishing), for the n8n verification this version is submitted to.

## 1.1.1

- **Run-stop message corrected.** A stopped run is refused for the time set on this agent
  (it is set per agent in Niyoos, not a fixed 15 minutes), then it may continue
  (`POLICY_RUN_LOOP_STOPPED`).
- **Unsupported endpoints are explained.** Niyoos now refuses calls to endpoints it
  cannot meter (`CALLER_ENDPOINT_NOT_SUPPORTED`); the node says which endpoints are
  supported and does not retry.
- **Release hardening.** Published only from a version tag on `main`, through npm
  trusted publishing with provenance (no stored token); the publish workflow's
  actions are pinned to commit SHAs.

## 1.1.0

- **Stop only the looping workflow.** Every call now names its workflow
  (`x-niyoos-workflow-id: n8n-<workflow id>`), so Niyoos's loop detector can stop
  just that workflow — never the whole agent and never your other workflows. A
  stopped workflow stays stopped until an admin resumes it in the Niyoos dashboard;
  the node explains it and never retries it (`POLICY_WORKFLOW_LOOP_STOPPED`). Nothing
  to set up.
- **Loop protection.** Niyoos can now stop a run in which an agent keeps repeating the
  same step. When it does, the node says so plainly — Niyoos stopped this run, it is
  refused for 15 minutes, and an admin can let it continue sooner from the Niyoos
  dashboard — and does not retry it (`POLICY_RUN_LOOP_STOPPED`). Each n8n execution is
  already its own run, so there is nothing to set up.
- **The spending-limit message is now true.** It used to say waiting would not clear the limit; a daily limit
  resets at the next UTC day and a monthly one at the next UTC month, and an admin can raise or remove it sooner.
- The kill-switch message is unchanged: it names no actor, so it stays true when
  Niyoos's runaway detector, rather than a person, stopped the agent.

## 1.0.0

Rebuilt on n8n's AI node SDK (`@n8n/ai-node-sdk`). **Requires n8n 2.16 or newer.**
On older n8n, keep using 0.1.x.

- **Every call is labelled with its n8n execution.** The chat model sends a run id
  of the form `n8n-<workflowId>-<executionId>`, so all the model calls of one
  workflow execution are grouped together in Niyoos. No setup is needed.
- **Niyoos refusals are explained.** When Niyoos stops a call — the agent's kill
  switch, its spending limit, a revoked provider key and every other refusal —
  the node says what happened and what to change, instead of a bare HTTP status.
- **New action node, Niyoos → Get Agent:** the name, organisation and status of the
  agent your key belongs to.
- **Connector identification:** every request identifies itself as the n8n connector.
- **No runtime dependencies.** The package no longer bundles LangChain; n8n supplies
  the model client.
- Unchanged, so existing workflows keep working: the node (`Niyoos Chat Model`), its
  parameters, and the credential (`Niyoos API`) and its fields.
- **Maximum Retries** now says what is true today: current n8n does not retry AI model
  calls (measured on n8n 2.16.0 and 2.44.4), so the option has no effect. It is kept so
  existing workflows load and so it works if n8n restores retries.
- The README states the n8n 2.16 requirement at the top, with how to stay on 0.1.x.

## 0.1.0

Initial release: Niyoos-governed LLMs as a chat model in n8n, with the model list
loaded from your Niyoos deployment. For n8n 1.x and n8n 2.x before 2.16.
