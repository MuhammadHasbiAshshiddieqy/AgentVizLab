#!/usr/bin/env python3
"""Real RAGAS evaluation, invoked as a subprocess from lib/eval.js.

Targets ragas>=0.4's `ragas.metrics.collections` API: standalone metric objects
with a direct async `.ascore(...)` method, built from `llm_factory()` /
`OpenAIEmbeddings` wrapping a native async provider client.

Reads ONE JSON payload from stdin:
  {
    "question": str, "contexts": [str], "answer": str, "groundTruth": str | null,
    "judgeProvider": "openai"|"anthropic"|"ollama"|"google", "judgeModel": str,
    "judgeApiKey": str | null, "judgeBaseUrl": str | null,
    "embedProvider": "openai"|"ollama"|"google"|"anthropic" | null, "embedModel": str | null,
    "embedApiKey": str | null, "embedBaseUrl": str | null
  }

Prints exactly ONE line of strict JSON (no NaN/Infinity) to stdout:
  {"faithfulness": float|null, "answerRelevancy": float|null,
   "contextPrecision": float|null, "contextRecall": float|null, "detail": {...}}
  or {"error": "..."} on failure.

Tracebacks/diagnostics go to stderr only.
"""
import asyncio
import json
import math
import sys
import traceback


GOOGLE_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/'


def build_llm(provider, model, api_key, base_url):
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
        from openai import AsyncOpenAI
        root = (base_url or 'http://localhost:11434').rstrip('/')
        client = AsyncOpenAI(base_url=f'{root}/v1', api_key='ollama')
        return llm_factory(model=model, provider='openai', client=client)
    if provider == 'google':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(base_url=GOOGLE_OPENAI_BASE_URL, api_key=api_key)
        return llm_factory(model=model, provider='openai', client=client)
    raise ValueError(f'Unknown judge provider "{provider}"')


def build_embeddings(provider, model, api_key, base_url):
    if not provider or provider == 'anthropic':
        # Anthropic has no embeddings API; skip answerRelevancy gracefully.
        return None
    from ragas.embeddings.openai_provider import OpenAIEmbeddings as RagasOpenAIEmbeddings

    if provider == 'openai':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(api_key=api_key)
        return RagasOpenAIEmbeddings(client=client, model=model)
    if provider == 'ollama':
        from openai import AsyncOpenAI
        root = (base_url or 'http://localhost:11434').rstrip('/')
        client = AsyncOpenAI(base_url=f'{root}/v1', api_key='ollama')
        return RagasOpenAIEmbeddings(client=client, model=model)
    if provider == 'google':
        from openai import AsyncOpenAI
        client = AsyncOpenAI(base_url=GOOGLE_OPENAI_BASE_URL, api_key=api_key)
        return RagasOpenAIEmbeddings(client=client, model=model)
    return None


def result_value(metric_result):
    if metric_result is None:
        return None
    v = getattr(metric_result, 'value', None)
    if v is None:
        return None
    f = float(v)
    return f if math.isfinite(f) else None


async def safe_score(name, coro, detail):
    try:
        res = await coro
        reason = getattr(res, 'reason', None)
        if reason is not None:
            detail[f'{name}_reason'] = reason
        return result_value(res)
    except Exception as exc:  # noqa: BLE001 -- preserve partial scores from sibling metrics
        detail[f'{name}_error'] = str(exc)
        traceback.print_exc(file=sys.stderr)
        return None


async def run(payload):
    from ragas.metrics.collections import (
        AnswerRelevancy,
        ContextPrecisionWithoutReference,
        ContextRecall,
        Faithfulness,
    )

    question = payload['question']
    contexts = payload.get('contexts') or []
    answer = payload['answer']
    ground_truth = payload.get('groundTruth') or None

    llm = build_llm(
        payload['judgeProvider'],
        payload['judgeModel'],
        payload.get('judgeApiKey'),
        payload.get('judgeBaseUrl'),
    )
    embeddings = build_embeddings(
        payload.get('embedProvider'),
        payload.get('embedModel'),
        payload.get('embedApiKey'),
        payload.get('embedBaseUrl'),
    )

    detail = {}

    async def noop():
        return None

    faithfulness_task = safe_score(
        'faithfulness',
        Faithfulness(llm=llm).ascore(user_input=question, response=answer, retrieved_contexts=contexts),
        detail,
    )
    context_precision_task = safe_score(
        'contextPrecision',
        ContextPrecisionWithoutReference(llm=llm).ascore(user_input=question, response=answer, retrieved_contexts=contexts),
        detail,
    )
    answer_relevancy_task = (
        safe_score(
            'answerRelevancy',
            AnswerRelevancy(llm=llm, embeddings=embeddings).ascore(user_input=question, response=answer),
            detail,
        )
        if embeddings is not None
        else noop()
    )
    if embeddings is None:
        detail['answerRelevancy_note'] = 'Skipped (no compatible embedding provider configured).'

    context_recall_task = (
        safe_score(
            'contextRecall',
            ContextRecall(llm=llm).ascore(user_input=question, retrieved_contexts=contexts, reference=ground_truth),
            detail,
        )
        if ground_truth
        else noop()
    )
    if not ground_truth:
        detail['contextRecall_note'] = 'Skipped (no reference answer supplied).'

    faithfulness, answer_relevancy, context_precision, context_recall = await asyncio.gather(
        faithfulness_task,
        answer_relevancy_task,
        context_precision_task,
        context_recall_task,
    )

    return {
        'faithfulness': faithfulness,
        'answerRelevancy': answer_relevancy,
        'contextPrecision': context_precision,
        'contextRecall': context_recall,
        'detail': detail,
    }


def main():
    payload = json.loads(sys.stdin.read())
    contexts = payload.get('contexts') or []

    if not contexts:
        print(json.dumps({
            'faithfulness': None,
            'answerRelevancy': None,
            'contextPrecision': None,
            'contextRecall': None,
            'detail': {'note': 'No retrieved context -- nothing to score.'},
        }, allow_nan=False))
        return

    output = asyncio.run(run(payload))
    print(json.dumps(output, allow_nan=False))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:  # noqa: BLE001 -- report all failures as JSON, not a crash
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({'error': str(exc)}, allow_nan=False))
        sys.exit(0)
