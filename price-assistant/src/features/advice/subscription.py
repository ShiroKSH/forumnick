import asyncio
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import tomllib

MODEL = "gpt-6.2-sol"


class AdviceUnavailable(Exception):
    pass


def command():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    config_path = home / "config.toml"
    config = tomllib.loads(config_path.read_text(encoding="utf-8")) if config_path.is_file() else {}
    if "openai" in config.get("model_providers", {}):
        raise AdviceUnavailable("Используйте стандартный провайдер подписки ChatGPT.")
    settings = {
        "forced_login_method": "chatgpt",
        "chatgpt_base_url": "https://chatgpt.com/backend-api/",
        "model_provider": "openai",
        "model_reasoning_effort": "low",
        "service_tier": "default",
        "web_search": "disabled",
        "project_doc_max_bytes": 0,
    }
    for feature in (
        "shell_tool", "unified_exec", "apps", "computer_use", "browser_use",
        "browser_use_external", "fast_mode", "ultrafast_mode", "hooks",
        "multi_agent", "multi_agent_v2", "multi_agent_v2_dynamic_tools", "enable_mcp_apps",
        "agent_message_board_mcp", "skill_mcp_dependency_install",
    ):
        settings[f"features.{feature}"] = False
    for name in config.get("mcp_servers", {}):
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
            raise AdviceUnavailable("Не удалось отключить настроенные инструменты.")
        settings[f"mcp_servers.{name}.enabled"] = False
    args = ["codex", "app-server", "--stdio"]
    for key, value in settings.items():
        args.extend(("-c", f"{key}={json.dumps(value)}"))
    return args


def included_quota(quota):
    limits = quota.get("rateLimitsByLimitId") or {}
    subscription = limits.get("codex") or quota.get("rateLimits") or {}
    if quota.get("ordinaryUsageAllowed") is not True:
        windows = [subscription.get(name) or {} for name in ("primary", "secondary")]
        blocked = [window.get("resetsAt") for window in windows
                   if (window.get("usedPercent") or 0) >= 100 and isinstance(window.get("resetsAt"), int)]
        if not blocked:
            blocked = [window["resetsAt"] for window in windows if isinstance(window.get("resetsAt"), int)]
        return {"error": "Включённый лимит подписки недоступен.", "resetsAt": max(blocked, default=None)}
    for limit in [subscription, *limits.values()]:
        credits = limit.get("credits") or {}
        if credits.get("hasCredits") or credits.get("unlimited") or "usage_based" in (limit.get("planType") or ""):
            return {"error": "На аккаунте доступно платное продолжение. Запрос остановлен."}
    return None


async def analyze(prompt):
    env = dict(os.environ)
    for name in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_REMOTE", "CODEX_REMOTE_AUTH_TOKEN"):
        env.pop(name, None)

    with tempfile.TemporaryDirectory(prefix="arzmarket-advice-") as cwd:
        process = await asyncio.create_subprocess_exec(
            *command(), cwd=cwd, env=env, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            limit=4 * 1024 * 1024,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        pending_events = []
        request_id = 0

        async def send(value):
            process.stdin.write((json.dumps(value, ensure_ascii=False) + "\n").encode())
            await process.stdin.drain()

        async def receive():
            line = await process.stdout.readline()
            if not line:
                raise AdviceUnavailable("Подключение к модели прервалось.")
            event = json.loads(line)
            if "id" in event and "method" in event:
                raise AdviceUnavailable("Модель запросила недоступный инструмент.")
            return event

        async def rpc(method, params):
            nonlocal request_id
            request_id += 1
            await send({"id": request_id, "method": method, "params": params})
            while True:
                event = await receive()
                if event.get("id") != request_id:
                    pending_events.append(event)
                    continue
                if "error" in event:
                    raise AdviceUnavailable("Сервис подписки отклонил запрос.")
                return event["result"]

        try:
            async with asyncio.timeout(100):
                await rpc("initialize", {
                    "clientInfo": {"name": "arzmarket", "version": "1.0"},
                    "capabilities": {"experimentalApi": True},
                })
                await send({"method": "initialized", "params": {}})
                account = await rpc("account/read", {"refreshToken": False})
                if (account.get("account") or {}).get("type") != "chatgpt":
                    raise AdviceUnavailable("Выполните codex login и войдите через ChatGPT.")
                quota_error = included_quota(await rpc("account/rateLimits/read", {}))
                if quota_error:
                    return quota_error
                thread = await rpc("thread/start", {
                    "model": MODEL, "modelProvider": "openai", "serviceTier": "default",
                    "ephemeral": True, "cwd": cwd, "approvalPolicy": "never", "sandbox": "read-only",
                    "environments": [], "dynamicTools": [], "selectedCapabilityRoots": [],
                    "runtimeWorkspaceRoots": [], "allowProviderModelFallback": False,
                    "baseInstructions": "Ты аналитик игровых цен. Используй только переданные данные. "
                                        "Запрещено использовать инструменты, искать в интернете или читать файлы.",
                })
                if (thread.get("model") != MODEL or thread.get("modelProvider") != "openai"
                        or thread.get("serviceTier") not in (None, "default")
                        or thread.get("reasoningEffort") != "low"
                        or thread.get("thread", {}).get("ephemeral") is not True):
                    raise AdviceUnavailable("Не удалось подтвердить параметры подписки.")
                thread_id = thread["thread"]["id"]
                started = await rpc("turn/start", {
                    "threadId": thread_id, "model": MODEL, "effort": "low", "serviceTier": "default",
                    "serviceTierForTurn": "default", "environments": [],
                    "input": [{"type": "text", "text": prompt, "text_elements": []}],
                })
                turn_id = started["turn"]["id"]
                messages = []
                while True:
                    event = pending_events.pop(0) if pending_events else await receive()
                    params = event.get("params", {})
                    if params.get("threadId") != thread_id:
                        continue
                    if event.get("method") == "item/completed" and params.get("turnId") == turn_id:
                        item = params["item"]
                        if item["type"] == "agentMessage":
                            messages.append(item["text"])
                        elif item["type"] not in ("reasoning", "userMessage"):
                            raise AdviceUnavailable("Модель попыталась использовать инструмент.")
                    if event.get("method") == "turn/completed" and params.get("turn", {}).get("id") == turn_id:
                        if params["turn"]["status"] == "completed" and messages and messages[-1].strip():
                            return {"advice": messages[-1].strip()[:6000]}
                        quota_error = included_quota(await rpc("account/rateLimits/read", {}))
                        return quota_error or {"error": "Модель не завершила ответ."}
        finally:
            if process.returncode is None:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
                await process.wait()


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        prompt = sys.stdin.buffer.read(16384).decode("utf-8")
        print(json.dumps(asyncio.run(analyze(prompt)), ensure_ascii=False))
    except AdviceUnavailable as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
    except FileNotFoundError:
        print(json.dumps({"error": "Команда codex не найдена в PATH."}, ensure_ascii=False))
    except Exception:
        print(json.dumps({"error": "Ответ модели недоступен. Проверьте подключение и вход в аккаунт."}, ensure_ascii=False))
