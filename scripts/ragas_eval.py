#!/usr/bin/env python3
"""Real RAGAS evaluation, invoked as a subprocess from lib/eval.js.

Targets ragas>=0.4's `ragas.metrics.collections` API: standalone metric objects
with a direct async `.ascore(...)` method, built from `llm_factory()` /
`OpenAIEmbeddings` wrapping a native provider client (OpenAI/Anthropic SDK, or
an OpenAI-compatible client for Ollama) -- NOT the older LangchainLLMWrapper /
EvaluationDataset flow, which this ragas version no longer exposes at the
`ragas.metrics` top level. If a future ragas release moves the surface again,
this is the one file to update -- the JSON contract with lib/eval.js is stable.

Reads ONE JSON payload from stdin:
  {
    "question": str, "contexts": [str], "answer": str, "groundTruth": str | null,
    "judgeProvider": "openai"|"anthropic"|"ollama"|"google", "judgeModel": str,
    "judgeApiKey": str | null, "judgeBaseUrl": str | null,
    "embedProvider": "openai"|"ollama"|"google" | null, "embedModel": str | null,
    "embedApiKey": str | null, "embedBaseUrl": str | null
  }

Prints exactly ONE line of JSON to stdout:
  {"faithfulness": float|null, "answerRelevancy": float|null,
   "contextPrecision": float|null, "contextRecall": float|null, "detail": {...}}
  or {"error": "..."} on failure.

Tracebacks/diagnostics go to stderr only, so they can never corrupt the
one-line stdout JSON contract that lib/eval.js parses.
"""
import asyncio
import json
import sys
import traceback


# Gemini's OpenAI-compatibility layer -- supports both chat completions and
# embeddings through the standard openai client, same trick as the ollama
# branches below (reuse the openai adapter, point it at a different base_url).
GOOGLE_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/'


def build_llm(provider, model, api_key, base_url):
    # ascore() is async and calls the ragas LLM's agenerate() -- that requires
    # an ASYNC native client (AsyncOpenAI/AsyncAnthropic), not the sync one.
    from ragas.llms import llm_factory

    if provider == 'openai':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(api_key=api_key)
        return llm_factory(model=model, provider='openai', client=client)
    if provider == 'anthropic':
        from anthropic import AsyncAnthropic
        client = AsyncAnthropic(api_key=api_key)
        return llm_factory(model=model, provider='anthropic', client=client)
    if provider == 'ollama':
        # Ollama's OpenAI-compatible endpoint -- reuse the openai adapter.
        from openai import AsyncOpenAI
        client = AsyncOpenAI(base_url=f'{(base_url or "http://localhost:11434").rstrip("/")}/v1', api_key='ollama')
        return llm_factory(model=model, provider='openai', client=client)
    if provider == 'google':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(base_url=GOOGLE_OPENAI_BASE_URL, api_key=api_key)
        return llm_factory(model=model, provider='openai', client=client)
    raise ValueError(f'Unknown judge provider "{provider}"')


def build_embeddings(provider, model, api_key, base_url):
    if not provider:
        return None
    from ragas.embeddings.openai_provider import OpenAIEmbeddings as RagasOpenAIEmbeddings

    if provider == 'openai':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(api_key=api_key)
        return RagasOpenAIEmbeddings(client=client, model=model)
    if provider == 'ollama':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(base_url=f'{(base_url or "http://localhost:11434").rstrip("/")}/v1', api_key='ollama')
        return RagasOpenAIEmbeddings(client=client, model=model)
    if provider == 'google':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(base_url=GOOGLE_OPENAI_BASE_URL, api_key=api_key)
        return RagasOpenAIEmbeddings(client=client, model=model)
    # anthropic has no embeddings endpoint -- matches the app's existing constraint.
    raise ValueError(f'Provider "{provider}" has no embeddings support')


def result_value(metric_result):
    if metric_result is None:
        return None
    v = metric_result.value
    return float(v) if v is not None else None


async def run(payload):
    from ragas.metrics.collections import Faithfulness, AnswerRelevancy, ContextPrecisionWithoutReference, ContextRecall

    question = payload['question']
    contexts = payload.get('contexts') or []
    answer = payload['answer']
    ground_truth = payload.get('groundTruth') or None

    llm = build_llm(payload['judgeProvider'], payload['judgeModel'], payload.get('judgeApiKey'), payload.get('judgeBaseUrl'))
    embeddings = build_embeddings(payload.get('embedProvider'), payload.get('embedModel'), payload.get('embedApiKey'), payload.get('embedBaseUrl'))

    faithfulness_result = await Faithfulness(llm=llm).ascore(user_input=question, response=answer, retrieved_contexts=contexts)
    context_precision_result = await ContextPrecisionWithoutReference(llm=llm).ascore(user_input=question, response=answer, retrieved_contexts=contexts)

    answer_relevancy_result = None
    if embeddings is not None:
        answer_relevancy_result = await AnswerRelevancy(llm=llm, embeddings=embeddings).ascore(user_input=question, response=answer)

    context_recall_result = None
    if ground_truth:
        context_recall_result = await ContextRecall(llm=llm).ascore(user_input=question, retrieved_contexts=contexts, reference=ground_truth)

    return {
        'faithfulness': result_value(faithfulness_result),
        'answerRelevancy': result_value(answer_relevancy_result),
        'contextPrecision': result_value(context_precision_result),
        'contextRecall': result_value(context_recall_result),
        'detail': {
            'faithfulness_reason': getattr(faithfulness_result, 'reason', None),
            'contextPrecision_reason': getattr(context_precision_result, 'reason', None),
        },
    }


def main():
    payload = json.loads(sys.stdin.read())
    contexts = payload.get('contexts') or []

    if not contexts:
        print(json.dumps({
            'faithfulness': None, 'answerRelevancy': None,
            'contextPrecision': None, 'contextRecall': None,
            'detail': {'note': 'No retrieved context -- nothing to score.'},
        }))
        return

    output = asyncio.run(run(payload))
    print(json.dumps(output))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:  # noqa: BLE001 -- report all failures as JSON, not a crash
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({'error': str(exc)}))
        sys.exit(0)
