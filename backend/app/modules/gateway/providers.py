"""LLM provider adapters. The rest of the app never imports a vendor SDK: swap providers by config only."""
from dataclasses import dataclass
from typing import Protocol

import httpx

from ...core.config import get_settings


class ProviderError(Exception):
    """Transient provider failure (timeout, 429, 5xx, not configured)."""


@dataclass
class ProviderResult:
    text: str
    input_tokens: int
    output_tokens: int


class Provider(Protocol):
    async def complete(self, *, model: str, system: str, prompt: str, max_tokens: int) -> ProviderResult: ...


class OpenAICompatProvider:
    """Works with any OpenAI-compatible endpoint: Groq, Gemini (OpenAI compat), OpenRouter, vLLM..."""

    def __init__(self, base_url: str, api_key: str, reasoning_effort: str = ""):
        self._c = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=httpx.Timeout(20.0, connect=5.0),
                                    headers={"Authorization": f"Bearer {api_key}"})
        # Reasoning models (e.g. Groq's gpt-oss) spend completion tokens thinking before they answer; "low" keeps
        # that within our per-feature token ceilings. Empty = not sent (for models that reject the parameter).
        self._reasoning_effort = reasoning_effort

    async def complete(self, *, model, system, prompt, max_tokens) -> ProviderResult:
        body = {"model": model, "max_tokens": max_tokens, "temperature": 0.2,
                "response_format": {"type": "json_object"},
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}]}
        if self._reasoning_effort:
            body["reasoning_effort"] = self._reasoning_effort
        try:
            r = await self._c.post("/chat/completions", json=body)
        except httpx.HTTPError as e:
            raise ProviderError(type(e).__name__)
        if r.status_code == 400 and _error_code(r) == "json_validate_failed":
            # The provider ran the model but its output was not valid JSON (often: cut off at max_tokens).
            # That is a bad answer, not an outage: hand it back so the gateway retries/escalates instead of
            # tripping the circuit breaker. Usage is not reported, so assume the whole output budget was billed.
            return ProviderResult("", 0, max_tokens)
        if r.status_code != 200:
            raise ProviderError(f"status {r.status_code}")
        d = r.json()
        u = d.get("usage", {})
        return ProviderResult(d["choices"][0]["message"]["content"] or "", u.get("prompt_tokens", 0),
                              u.get("completion_tokens", 0))


def _error_code(r: httpx.Response) -> str | None:
    try:
        return (r.json().get("error") or {}).get("code")
    except ValueError:
        return None


_provider: Provider | None = None


def set_provider(p: Provider | None) -> None:   # used by tests and by app startup
    global _provider
    _provider = p


def get_provider() -> Provider:
    global _provider
    if _provider is None:
        s = get_settings()
        if s.ai_provider == "openai_compat" and s.ai_base_url and s.ai_api_key:
            _provider = OpenAICompatProvider(s.ai_base_url, s.ai_api_key, s.ai_reasoning_effort)
        else:
            raise ProviderError("no provider configured")
    return _provider
