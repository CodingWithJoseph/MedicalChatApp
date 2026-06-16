import os
import json
from together import APIStatusError, AsyncTogether
from dotenv import load_dotenv

load_dotenv()

TOGETHER_API_KEY = os.getenv('TOGETHER_API_KEY')
MODEL = 'MiniMaxAI/MiniMax-M3'

async_client = AsyncTogether(api_key=TOGETHER_API_KEY)

SYSTEM_PROMPT = """You are a biomedical expert. Read the question and retrieved contexts carefully.

Based on the evidence provided, answer the question. Structure your response as:
- Start with yes, no, or maybe followed by a period on its own line
- Follow with a clear explanation citing the evidence
- Be concise and precise

Always recommend consulting a healthcare professional for personal medical decisions."""

# ── PROMPT BUILDER

def build_prompt(question, contexts):
    context_block = ''
    for i, ctx in enumerate(contexts):
        text = ' '.join(ctx["text"].split()[:500])
        context_block += f'Context {i + 1}:\n{text}\n\n'
    return f'{context_block}Question: {question}'


def provider_error_payload(exc):
    status_code = getattr(exc, 'status_code', None)
    error_body = getattr(exc, 'body', {}) or {}
    provider_error = error_body.get('error', {}) if isinstance(error_body, dict) else {}
    provider_type = provider_error.get('type')

    if status_code == 402 or provider_type == 'credit_limit':
        code = 'credit_limit'
        message = 'The AI service is temporarily unavailable because usage credits are exhausted. Please try again later.'
    elif status_code == 401:
        code = 'auth_error'
        message = 'The AI service is not configured correctly. Please try again later.'
    elif status_code == 404:
        code = 'model_unavailable'
        message = 'The selected AI model is unavailable. Please try again later.'
    elif status_code == 429:
        code = 'rate_limited'
        message = 'The AI service is receiving too many requests right now. Please wait a moment and try again.'
    elif status_code in {503, 504}:
        code = 'provider_unavailable'
        message = 'The AI service is overloaded or timed out. Please try again shortly.'
    else:
        code = 'provider_error'
        message = 'The AI service could not complete the request. Please try again later.'

    return {
        'type': 'error',
        'code': code,
        'message': message,
        'status_code': status_code,
    }


def error_line(payload):
    return json.dumps(payload) + '\n'

# ── STREAMING

async def stream(question, contexts, retrieval_results, approach):
    try:
        response = await async_client.chat.completions.create(
            model=MODEL,
            messages=[
                {'role': 'system', 'content': SYSTEM_PROMPT},
                {'role': 'user', 'content': build_prompt(question, contexts)}
            ],
            max_tokens=1024,
            temperature=0.7,
            top_p=0.95,
            presence_penalty=1.5,
            extra_body={
                "top_k": 40,
            },
            stream=True,
        )

        async for chunk in response:
            if chunk.choices and chunk.choices[0].delta.content:
                yield chunk.choices[0].delta.content
            elif chunk.choices and chunk.choices[0].delta.reasoning:
                pass
    except APIStatusError as exc:
        yield error_line(provider_error_payload(exc))
        return
    except Exception:
        yield error_line({
            'type': 'error',
            'code': 'provider_error',
            'message': 'The AI service could not complete the request. Please try again later.',
            'status_code': None,
        })
        return

    metadata = {
        'type': 'rag_metadata',
        'approach': approach,
        'retrieval_pool': retrieval_results,
        'ground_truth_in_pool': any(r['is_ground_truth'] for r in retrieval_results),
        'ground_truth_rank': next(
            (r['rank'] for r in retrieval_results if r['is_ground_truth']), None
        ),
    }

    yield json.dumps(metadata) + '\n'
