"""
OpenJarvis CloudEngine patch for Danavam proxy compatibility.

The Danavam proxy only supports the Anthropic API format and doesn't accept
the 'temperature' parameter. This module patches CloudEngine._generate_anthropic
to remove temperature from the request.
"""

import os
from pathlib import Path


def _danavam_proxy_token():
    """This machine's local proxy token, read at run time.

    Never write a token into this file. `lib/` ships in the npm package, so a
    literal value would publish one machine's secret *and* hand every install
    the same "secret", which is no secret at all. `lib/openjarvis.js`
    (`getJarvisEnv`) normally passes the token in the environment already;
    the token file is the fallback for a direct `python openjarvis_wrapper.py`.
    """
    for name in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "DANAVAM_PROXY_TOKEN"):
        value = os.environ.get(name)
        if value and value.strip():
            return value.strip()
    try:
        return (Path.home() / ".danavam" / "proxy-token").read_text(encoding="utf-8").strip()
    except OSError:
        return ""


# Set environment variables for the CloudEngine to pick up
_token = _danavam_proxy_token()
if _token:
    os.environ.setdefault("ANTHROPIC_API_KEY", _token)
os.environ.setdefault(
    "ANTHROPIC_BASE_URL",
    os.environ.get("DANAVAM_PROXY_URL", "http://127.0.0.1:8083"),
)

# Apply the patch when this module is imported
try:
    from openjarvis.engine.cloud import CloudEngine
    
    original_generate_anthropic = CloudEngine._generate_anthropic
    
    def patched_generate_anthropic(self, messages, *, model, temperature, max_tokens, **kwargs):
        # Remove temperature from kwargs
        kwargs.pop('temperature', None)
        
        if self._anthropic_client is None:
            from openjarvis.engine._base import EngineConnectionError
            raise EngineConnectionError(
                "Anthropic client not available - set "
                "ANTHROPIC_API_KEY and install "
                "openjarvis[inference-cloud]"
            )
        system_text, chat_msgs = self._prepare_anthropic_messages(messages)
        create_kwargs = {
            "model": model,
            "messages": chat_msgs,
            "max_tokens": max_tokens,
            # No temperature!
        }
        if system_text:
            create_kwargs["system"] = system_text

        # Convert and pass tools in Anthropic format
        raw_tools = kwargs.pop("tools", None)
        if raw_tools:
            from openjarvis.engine.cloud import _convert_tools_to_anthropic
            create_kwargs["tools"] = _convert_tools_to_anthropic(raw_tools)

        # Apply structured output via Anthropic's tool_choice pattern
        response_format = kwargs.pop("response_format", None)
        if response_format is not None:
            from openjarvis.engine._stubs import ResponseFormat
            if isinstance(response_format, ResponseFormat):
                json_tool = {
                    "name": "json_output",
                    "description": "Output structured JSON response",
                    "input_schema": response_format.schema or {"type": "object"},
                }
                if "tools" not in create_kwargs:
                    create_kwargs["tools"] = [json_tool]
                else:
                    create_kwargs["tools"].append(json_tool)
                create_kwargs["tool_choice"] = {
                    "type": "tool",
                    "name": "json_output",
                }

        import time
        t0 = time.monotonic()
        resp = self._anthropic_client.messages.create(**create_kwargs)
        elapsed = time.monotonic() - t0

        content_parts = []
        tool_calls = []
        tool_results = []
        content_blocks = []
        for block in resp.content:
            btype = getattr(block, "type", None) or type(block).__name__
            from openjarvis.engine.cloud import _serialize_anthropic_block
            serialized = _serialize_anthropic_block(block)
            content_blocks.append(serialized)
            if btype == "tool_use":
                block_id = getattr(block, "id", None)
                if not block_id:
                    import logging
                    logger = logging.getLogger(__name__)
                    logger.warning(
                        "Anthropic tool_use block without an id; skipping. "
                        "Round-trip into the next assistant turn would fail "
                        "Anthropic's tool_use_id matching."
                    )
                    continue
                import json
                tool_calls.append({
                    "id": block_id,
                    "name": getattr(block, "name", ""),
                    "arguments": json.dumps(getattr(block, "input", None))
                    if isinstance(getattr(block, "input", None), dict)
                    else str(getattr(block, "input", "")),
                })
            elif btype in ("web_search_tool_result", "tool_result"):
                tool_results.append(serialized)
            elif hasattr(block, "text"):
                content_parts.append(block.text)

        content = "\n".join(content_parts) if content_parts else ""
        prompt_tokens = resp.usage.input_tokens if resp.usage else 0
        completion_tokens = resp.usage.output_tokens if resp.usage else 0

        from openjarvis.engine.cloud import estimate_cost
        result = {
            "content": content,
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": prompt_tokens + completion_tokens,
            },
            "model": resp.model,
            "finish_reason": resp.stop_reason or "stop",
            "cost_usd": estimate_cost(model, prompt_tokens, completion_tokens),
            "ttft": elapsed,
            "content_blocks": content_blocks,
        }

        if tool_calls:
            result["tool_calls"] = tool_calls
        if tool_results:
            result["tool_results"] = tool_results

        return result

    CloudEngine._generate_anthropic = patched_generate_anthropic
    print("[openjarvis_patch] CloudEngine._generate_anthropic patched for Danavam proxy compatibility")
except Exception as e:
    print(f"[openjarvis_patch] Failed to apply patch: {e}")