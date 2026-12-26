"""Optional LLM providers for the editorial stage. Disabled by default.

The research and dossier pipeline never constructs a provider. Groq is an
optional tool only when explicitly requested by name. No template provider
exists. Any failure raises LLMError so the pipeline can stop and fail closed.
Tokens are never logged.
"""

import json
import math
import os
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime


# Conservative Groq request budgeting (free tier reports 8,000 tokens per minute).
# No tokenizer dependency is used: English tokenizers average about 4 characters
# per token, so 3.5 characters per token adds a safety margin, plus a fixed
# per-message overhead. The combined budget leaves 800 tokens of headroom.
COMBINED_TOKEN_BUDGET = 7200
PROMPT_TOKEN_BUDGET = 3000
DEFAULT_MAX_COMPLETION_TOKENS = 4096
MAX_COMPLETION_TOKENS = 4096
TOKEN_ESTIMATE_CHARS_PER_TOKEN = 3.5
MESSAGE_OVERHEAD_TOKEN_ESTIMATE = 4


def _message_text(content):
    if isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, dict):
                parts.append(str(part.get("text") or ""))
            else:
                parts.append(str(part))
        return "".join(parts)
    return str(content or "")


def estimate_prompt_chars(messages):
    return sum(len(_message_text(m.get("content"))) for m in messages or [])


def estimate_messages_tokens(messages):
    """Conservative prompt-token estimate without a heavyweight tokenizer."""
    total = 0
    for message in messages or []:
        text = _message_text(message.get("content"))
        if text:
            total += int(math.ceil(len(text) / TOKEN_ESTIMATE_CHARS_PER_TOKEN))
        total += MESSAGE_OVERHEAD_TOKEN_ESTIMATE
    return total


def request_budget_info(messages, max_completion_tokens=None, max_tokens=DEFAULT_MAX_COMPLETION_TOKENS):
    completion = max_completion_tokens if max_completion_tokens is not None else max_tokens
    try:
        completion = int(completion)
    except Exception:
        completion = DEFAULT_MAX_COMPLETION_TOKENS
    prompt_chars = estimate_prompt_chars(messages)
    prompt_tokens = estimate_messages_tokens(messages)
    return {
        "prompt_chars": prompt_chars,
        "prompt_tokens_estimated": prompt_tokens,
        "requested_completion_tokens": completion,
        "estimated_total_tokens": prompt_tokens + completion,
    }


class LLMError(RuntimeError):
    def __init__(self, kind, message, attempts=0, status=None, **details):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.attempts = attempts
        self.status = status
        self.retry_after = details.get("retry_after")
        self.request_id = details.get("request_id")
        self.usage = details.get("usage")
        self.finish_reason = details.get("finish_reason")
        self.rate_limit = details.get("rate_limit")
        self.model_returned = details.get("model_returned")
        self.body_preview = details.get("body_preview")
        self.transport_status = details.get("transport_status", status)


def _resolve_token(explicit=None, env_names=None, allow_gh_cli=False):
    """Return (token, source_name). Never returns or logs the token in messages."""
    if explicit:
        return explicit, "argument"
    names = tuple(env_names or ("FOOTBALL_LLM_TOKEN",))
    for name in names:
        value = os.environ.get(name)
        if value:
            return value.strip(), "env:" + name
    # Local convenience only: use the already logged-in gh CLI if present.
    if allow_gh_cli and os.environ.get("FOOTBALL_LLM_ALLOW_GH_CLI", "1") == "1":
        try:
            out = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, timeout=10)
            if out.returncode == 0 and out.stdout.strip():
                return out.stdout.strip(), "gh_cli"
        except Exception:
            pass
    return None, None


def _header_map(headers):
    """Return a lower-cased plain-dict copy of response headers."""
    out = {}
    if not headers:
        return out
    try:
        items = headers.items()
    except Exception:
        return out
    for k, v in items:
        out[str(k).lower()] = str(v)
    return out


def _rate_limit_from_headers(headers):
    out = {}
    for key in (
        "x-ratelimit-limit-requests", "x-ratelimit-remaining-requests",
        "x-ratelimit-reset-requests", "x-ratelimit-limit-tokens",
        "x-ratelimit-remaining-tokens", "x-ratelimit-reset-tokens", "retry-after",
    ):
        val = headers.get(key)
        if val is not None:
            out[key] = val
    return out


def _retry_after_seconds(value):
    """Parse a Retry-After header (seconds or HTTP date) into seconds, or None."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return max(0.0, float(text))
    except Exception:
        pass
    try:
        dt = parsedate_to_datetime(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0.0, (dt - datetime.now(timezone.utc)).total_seconds())
    except Exception:
        return None


def _rate_limit_wait(error, attempt, max_wait=60.0):
    """Compute a safe wait for HTTP 429: honour Retry-After, else back off."""
    parsed = _retry_after_seconds(getattr(error, "retry_after", None))
    if parsed is not None:
        return max(0.1, min(parsed, max_wait))
    # Groq's free-tier token window is per minute; use long enough waits to let
    # the sliding window recover rather than burning attempts inside it.
    default_waits = [20.0, 45.0, 60.0, 60.0]
    base = default_waits[min(max(attempt - 1, 0), len(default_waits) - 1)]
    try:
        max_wait = float(os.environ.get("FOOTBALL_LLM_MAX_RETRY_WAIT", str(max_wait)))
    except Exception:
        pass
    return max(1.0, min(base, max_wait))


def _endpoint_url(endpoint):
    endpoint = endpoint.strip()
    if endpoint.endswith("/chat/completions"):
        return endpoint
    return endpoint.rstrip("/") + "/chat/completions"


def _endpoint_host(endpoint):
    try:
        return urllib.parse.urlparse(endpoint).netloc
    except Exception:
        return ""


class OpenAICompatibleProvider:
    """Minimal OpenAI-compatible chat completions client using only stdlib."""

    provider_name = "openai_compatible"

    def __init__(self, endpoint=None, token=None, model=None, timeout=180,
                 max_transport_attempts=4, extra_headers=None, allow_gh_cli=False,
                 token_env_names=None, provider_label=None):
        self.endpoint = (
            endpoint
            or os.environ.get("FOOTBALL_LLM_ENDPOINT")
            or "https://models.github.ai/inference/chat/completions"
        )
        self.model = (
            model
            or os.environ.get("FOOTBALL_LLM_MODEL")
            or "openai/gpt-4o-mini"
        )
        self.timeout = timeout
        self.max_transport_attempts = max_transport_attempts
        self.extra_headers = dict(extra_headers or {})
        if os.environ.get("FOOTBALL_LLM_HEADERS"):
            try:
                env_headers = json.loads(os.environ["FOOTBALL_LLM_HEADERS"])
                if isinstance(env_headers, dict):
                    self.extra_headers.update({str(k): str(v) for k, v in env_headers.items()})
            except Exception:
                pass
        old_allow = os.environ.get("FOOTBALL_LLM_ALLOW_GH_CLI")
        if not allow_gh_cli:
            os.environ["FOOTBALL_LLM_ALLOW_GH_CLI"] = "0"
        try:
            self._token, self.token_source = _resolve_token(
                token, env_names=token_env_names, allow_gh_cli=allow_gh_cli)
        finally:
            if not allow_gh_cli:
                if old_allow is None:
                    os.environ.pop("FOOTBALL_LLM_ALLOW_GH_CLI", None)
                else:
                    os.environ["FOOTBALL_LLM_ALLOW_GH_CLI"] = old_allow
        self.host = _endpoint_host(self.endpoint)
        self._token_env_names = tuple(token_env_names or ("FOOTBALL_LLM_TOKEN",))
        self._provider_label = provider_label or self.provider_name

    def describe(self):
        return {
            "provider": self.provider_name,
            "endpoint_host": self.host,
            "model": self.model,
            "token_source": self.token_source,
        }

    def _request_once(self, payload, headers, timeout):
        req = urllib.request.Request(
            self.endpoint,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", "ignore")
                status = getattr(resp, "status", 200)
                resp_headers = _header_map(getattr(resp, "headers", None))
                req_id = resp_headers.get("x-request-id") or resp_headers.get("x-github-request-id")
                return raw, status, req_id, resp_headers
        except urllib.error.HTTPError as e:
            body = ""
            try:
                body = e.read().decode("utf-8", "ignore")[:800]
            except Exception:
                pass
            resp_headers = _header_map(getattr(e, "headers", None))
            req_id = resp_headers.get("x-request-id") or resp_headers.get("x-github-request-id")
            retry_after = resp_headers.get("retry-after")
            try:
                e.close()
            except Exception:
                pass
            raise LLMError(
                "http_error",
                "LLM endpoint returned HTTP %s" % e.code,
                status=e.code,
                retry_after=retry_after,
                request_id=req_id,
                rate_limit=_rate_limit_from_headers(resp_headers),
                body_preview=body,
                transport_status=e.code,
            )

    def generate(self, messages, max_tokens=4096, temperature=0.25, timeout=None,
                 reasoning_effort=None, max_completion_tokens=None,
                 reasoning_format=None, include_reasoning=None):
        """Call the chat completions endpoint. Raise LLMError on any failure."""
        if not self._token:
            raise LLMError(
                "configuration",
                "No LLM token found for provider '%s'. Set one of: %s, or pass a token explicitly." % (
                    self._provider_label, ", ".join(self._token_env_names)),
            )
        url = _endpoint_url(self.endpoint)
        self.endpoint = url
        self.host = _endpoint_host(url)
        budget = request_budget_info(messages, max_completion_tokens, max_tokens)
        if budget["prompt_tokens_estimated"] > PROMPT_TOKEN_BUDGET:
            raise LLMError(
                "budget",
                "Refusing to send an over-budget request: estimated prompt tokens %d exceed the prompt budget %d."
                % (budget["prompt_tokens_estimated"], PROMPT_TOKEN_BUDGET),
                attempts=0,
            )
        if budget["requested_completion_tokens"] > MAX_COMPLETION_TOKENS:
            raise LLMError(
                "budget",
                "Refusing to send an over-budget request: requested completion tokens %d exceed the completion budget %d."
                % (budget["requested_completion_tokens"], MAX_COMPLETION_TOKENS),
                attempts=0,
            )
        if budget["estimated_total_tokens"] > COMBINED_TOKEN_BUDGET:
            raise LLMError(
                "budget",
                "Refusing to send an over-budget request: estimated total %d tokens exceed the combined budget %d."
                % (budget["estimated_total_tokens"], COMBINED_TOKEN_BUDGET),
                attempts=0,
            )
        if max_completion_tokens is not None:
            payload = {
                "model": self.model,
                "messages": messages,
                "temperature": temperature,
                "max_completion_tokens": max_completion_tokens,
            }
        else:
            payload = {
                "model": self.model,
                "messages": messages,
                "temperature": temperature,
                "max_tokens": max_tokens,
            }
        if reasoning_effort:
            payload["reasoning_effort"] = reasoning_effort
        if reasoning_format:
            payload["reasoning_format"] = reasoning_format
        if include_reasoning is not None:
            payload["include_reasoning"] = bool(include_reasoning)
        headers = {
            "Authorization": "Bearer " + self._token,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "FootbaPlaysEditorial/2.0",
        }
        headers.update(self.extra_headers)
        timeout = timeout or self.timeout
        last_error = None
        for attempt in range(1, self.max_transport_attempts + 1):
            try:
                raw, status, req_id, resp_headers = self._request_once(payload, headers, timeout)
            except LLMError as e:
                last_error = e
                details = {
                    "request_id": getattr(e, "request_id", None),
                    "rate_limit": getattr(e, "rate_limit", None),
                    "body_preview": getattr(e, "body_preview", None),
                    "model_returned": getattr(e, "model_returned", None),
                }
                if e.status == 413:
                    # The request itself is too large. Repeating the identical
                    # request cannot succeed; stop at once and report it.
                    raise LLMError(
                        "http_error",
                        "LLM endpoint rejected the request as too large (HTTP 413). Stop immediately; "
                        "do not repeat the identical request. Reduce prompt or completion budget. %s"
                        % (getattr(e, "body_preview", "") or "")[:300],
                        attempts=attempt, status=413, **details
                    )
                if e.status == 429:
                    parsed_wait = _retry_after_seconds(getattr(e, "retry_after", None))
                    try:
                        max_retry_wait = float(os.environ.get("FOOTBALL_LLM_MAX_RETRY_WAIT", "60"))
                    except Exception:
                        max_retry_wait = 60.0
                    if parsed_wait is not None and parsed_wait > max_retry_wait:
                        # The provider asked for a longer wait than the permitted
                        # retry window: stop and report the correct retry time
                        # instead of clamping and wasting attempts.
                        raise LLMError(
                            "rate_limit",
                            "LLM endpoint rate-limited the request (HTTP 429); Retry-After is %.0fs, "
                            "longer than the %.0fs retry window. Stop and retry after %.0fs." % (
                                parsed_wait, max_retry_wait, parsed_wait),
                            attempts=attempt, status=429,
                            retry_after=parsed_wait, **details,
                        )
                    wait = _rate_limit_wait(e, attempt)
                    if attempt < self.max_transport_attempts:
                        time.sleep(wait)
                        continue
                    raise LLMError(
                        "rate_limit",
                        "LLM endpoint rate-limited the request (HTTP 429) after %d attempt(s); last wait %.0fs." % (
                            attempt, wait),
                        attempts=attempt, status=429,
                        retry_after=getattr(e, "retry_after", None) or round(wait, 1),
                        **details,
                    )
                if e.status and 500 <= e.status < 600:
                    if attempt < self.max_transport_attempts:
                        time.sleep(min(2.0 * attempt, 10.0))
                        continue
                    raise LLMError(
                        "server_error",
                        "LLM endpoint failed with HTTP %s after %d attempt(s)." % (e.status, attempt),
                        attempts=attempt, status=e.status, **details,
                    )
                if e.status in (401, 403):
                    raise LLMError(
                        "auth",
                        "LLM endpoint rejected the token or API key (HTTP %s). Check the credential and its permissions."
                        % e.status,
                        attempts=attempt, status=e.status, **details,
                    )
                raise LLMError(
                    "http_error",
                    "LLM endpoint returned HTTP %s: %s" % (e.status, getattr(e, "body_preview", "")[:200]),
                    attempts=attempt, status=e.status, **details,
                )
            except Exception as e:
                last_error = e
                if attempt < self.max_transport_attempts:
                    time.sleep(min(2.0 * attempt, 8.0))
                    continue
                raise LLMError(
                    "network",
                    "LLM request failed after %d attempt(s): %s" % (attempt, type(e).__name__),
                    attempts=attempt,
                )

            # Parse the OpenAI-style response.
            if not raw or not raw.strip():
                if attempt < self.max_transport_attempts:
                    time.sleep(min(2.0 * attempt, 8.0))
                    continue
                raise LLMError("invalid_response", "LLM endpoint returned an empty response.", attempts=attempt)
            try:
                body = json.loads(raw)
            except Exception:
                # Fail closed: a non-JSON body (proxy page, plain text) is not a model response.
                if attempt < self.max_transport_attempts and raw.strip().upper() in ("OK",):
                    time.sleep(min(1.5 * attempt, 5.0))
                    continue
                raise LLMError(
                    "invalid_response",
                    "LLM endpoint returned a non-JSON body starting with %r." % raw[:60],
                    attempts=attempt,
                )
            if not isinstance(body, dict) or "choices" not in body:
                raise LLMError(
                    "invalid_response",
                    "LLM response has no choices array.",
                    attempts=attempt,
                )
            try:
                choice = body["choices"][0]
                message = choice.get("message") if isinstance(choice, dict) else None
                if not isinstance(message, dict):
                    message = {}
                content = message.get("content")
                finish_reason = choice.get("finish_reason") if isinstance(choice, dict) else None
            except Exception:
                raise LLMError("invalid_response", "LLM response has an unexpected structure.", attempts=attempt)
            if isinstance(content, list):
                parts = []
                for part in content:
                    if isinstance(part, dict) and "text" in part:
                        parts.append(part["text"])
                    elif isinstance(part, str):
                        parts.append(part)
                content = "".join(parts)
            usage = body.get("usage") if isinstance(body.get("usage"), dict) else {}
            details = usage.get("completion_tokens_details") if isinstance(usage.get("completion_tokens_details"), dict) else {}
            reasoning_tokens = details.get("reasoning_tokens")
            rate_limit = _rate_limit_from_headers(
                resp_headers if isinstance(resp_headers, dict) else {}
            )
            if not isinstance(content, str) or not content.strip():
                err = LLMError(
                    "token_limit" if finish_reason == "length" else "invalid_response",
                    "LLM response content is empty" + (" (finish_reason=%s)" % finish_reason if finish_reason else "") + ".",
                    attempts=attempt,
                    status=status,
                )
                err.finish_reason = finish_reason
                err.usage = {
                    "prompt_tokens": usage.get("prompt_tokens"),
                    "completion_tokens": usage.get("completion_tokens"),
                    "total_tokens": usage.get("total_tokens"),
                    "reasoning_tokens": reasoning_tokens,
                }
                err.request_id = req_id
                err.rate_limit = rate_limit
                err.model_returned = body.get("model") or self.model
                err.transport_status = status
                raise err
            return {
                "content": content,
                "model": body.get("model") or self.model,
                "request_id": req_id,
                "usage": {
                    "prompt_tokens": usage.get("prompt_tokens"),
                    "completion_tokens": usage.get("completion_tokens"),
                    "total_tokens": usage.get("total_tokens"),
                    "reasoning_tokens": reasoning_tokens,
                },
                "rate_limit": rate_limit,
                "attempts": attempt,
                "transport_status": status,
                "finish_reason": finish_reason,
            }
        if isinstance(last_error, LLMError):
            raise last_error
        raise LLMError("network", "LLM request failed.")


class GitHubModelsProvider(OpenAICompatibleProvider):
    """GitHub Models inference endpoint. Optional; needs an explicit request."""

    provider_name = "github_models"

    def __init__(self, token=None, model=None, endpoint=None, **kwargs):
        kwargs.setdefault("token_env_names", ("GITHUB_TOKEN", "GH_TOKEN"))
        kwargs.setdefault("provider_label", "github_models")
        super().__init__(
            endpoint=endpoint or os.environ.get("FOOTBALL_LLM_ENDPOINT")
            or "https://models.github.ai/inference/chat/completions",
            token=token,
            model=model or os.environ.get("FOOTBALL_LLM_MODEL") or "openai/gpt-4o-mini",
            **kwargs,
        )


class GroqProvider(OpenAICompatibleProvider):
    """Optional Groq inference endpoint. Never selected by default."""

    provider_name = "groq"

    def __init__(self, token=None, model=None, endpoint=None, **kwargs):
        kwargs.setdefault("token_env_names", ("GROQ_API_KEY",))
        kwargs.setdefault("provider_label", "groq")
        super().__init__(
            endpoint=endpoint or os.environ.get("FOOTBALL_LLM_ENDPOINT")
            or "https://api.groq.com/openai/v1/chat/completions",
            token=token,
            model=model or os.environ.get("FOOTBALL_LLM_MODEL") or "openai/gpt-oss-120b",
            **kwargs,
        )


def make_provider(name=None, **kwargs):
    """Create an explicitly requested provider. Disabled by default.

    Supported when requested: 'groq', 'github_models' or 'openai_compatible'.
    There is no default provider and no template or fallback provider.
    """
    raw_name = name if name is not None else os.environ.get("FOOTBALL_LLM_PROVIDER")
    if raw_name is None or not str(raw_name).strip():
        raise LLMError(
            "configuration",
            "LLM generation is disabled by default. Pass --provider explicitly to opt in. "
            "The dossier command never constructs an LLM provider.",
        )
    name = str(raw_name).strip().lower()
    if name in ("groq",):
        return GroqProvider(**kwargs)
    if name in ("github", "github_models", "github-models"):
        return GitHubModelsProvider(**kwargs)
    if name in ("openai", "openai_compatible", "openai-compatible"):
        return OpenAICompatibleProvider(**kwargs)
    raise LLMError("configuration", "Unknown LLM provider '%s'. No template fallback exists." % name)
