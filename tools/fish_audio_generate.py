#!/usr/bin/env python3
"""Generate episode dialogue MP3 files with Fish Audio.

The API key is read only from FISH_API_KEY in the process environment.
Voice IDs are read from fish-voices.local.json, which is intentionally git-ignored.
No credentials are written to disk or sent anywhere except api.fish.audio.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "episode-01" / "fish-audio-manifest.json"
DEFAULT_CONFIG = ROOT / "fish-voices.local.json"
API_URL = "https://api.fish.audio/v1/tts"


def load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise SystemExit(f"Не найден файл: {path}") from exc
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Некорректный JSON в {path}: {exc}") from exc


def validate_voice_id(role: str, value: Any) -> str:
    voice_id = str(value or "").strip()
    if len(voice_id) != 32 or not all(ch.isalnum() for ch in voice_id):
        raise SystemExit(
            f"Для роли '{role}' нужен voice ID из 32 символов. "
            "Открой страницу голоса Fish Audio и скопируй ID после /m/."
        )
    return voice_id


def request_audio(api_key: str, model: str, voice_id: str, text: str) -> bytes:
    payload = {
        "text": text,
        "reference_id": voice_id,
        "format": "mp3",
    }
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        API_URL,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "model": model,
        },
    )

    last_error = "неизвестная ошибка"
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                audio = response.read()
                content_type = response.headers.get("Content-Type", "")
                if len(audio) < 1024 or audio[:1] == b"{":
                    raise RuntimeError(
                        f"Fish Audio вернул неожиданный ответ ({content_type or 'unknown type'})."
                    )
                return audio
        except urllib.error.HTTPError as exc:
            detail = exc.read(1200).decode("utf-8", errors="replace")
            last_error = f"HTTP {exc.code}: {detail}"
            if exc.code not in (408, 425, 429, 500, 502, 503, 504) or attempt == 2:
                break
        except (urllib.error.URLError, TimeoutError, RuntimeError) as exc:
            last_error = str(exc)
            if attempt == 2:
                break
        time.sleep(2 ** attempt)

    # Never include request headers or the API key in error output.
    raise RuntimeError(last_error)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Пакетная генерация MP3 для «Обратного кадра» через Fish Audio."
    )
    parser.add_argument("--model", default="s3-pro", choices=("s3-pro", "s3-pro-free"))
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--force", action="store_true", help="Перезаписать уже существующие MP3.")
    parser.add_argument("--dry-run", action="store_true", help="Проверить очередь без вызова API.")
    parser.add_argument("--limit", type=int, default=0, help="Ограничить число файлов (0 = все).")
    args = parser.parse_args()

    manifest = load_json(MANIFEST)
    config = load_json(args.config)
    voices = config.get("voices", {})
    lines = manifest.get("lines", [])
    if not isinstance(lines, list) or not lines:
        raise SystemExit("В fish-audio-manifest.json нет очереди lines.")

    api_key = os.environ.get("FISH_API_KEY", "").strip()
    if not args.dry_run and not api_key:
        raise SystemExit(
            "Не задан FISH_API_KEY. В PowerShell: $env:FISH_API_KEY = 'НОВЫЙ_КЛЮЧ'"
        )

    processed = 0
    skipped = 0
    for line in lines:
        if args.limit and processed >= args.limit:
            break

        role = str(line.get("role", "")).strip()
        text = str(line.get("text", "")).strip()
        direction = str(line.get("direction", "")).strip()
        relative_file = Path(str(line.get("file", "")))
        if not role or not text or not relative_file.name:
            raise SystemExit(f"В манифесте есть неполная запись: {line!r}")

        output = (ROOT / relative_file).resolve()
        if ROOT.resolve() not in output.parents:
            raise SystemExit(f"Запрещённый путь вывода: {relative_file}")

        if output.exists() and not args.force:
            print(f"[SKIP] {output.relative_to(ROOT)} уже существует")
            skipped += 1
            continue

        voice_id = validate_voice_id(role, voices.get(role))
        spoken_text = f"{direction} {text}".strip()
        print(f"[{processed + 1}/{len(lines)}] {role}: {text}")
        if args.dry_run:
            print(f"       -> {output.relative_to(ROOT)}")
            processed += 1
            continue

        audio = request_audio(api_key, args.model, voice_id, spoken_text)
        output.parent.mkdir(parents=True, exist_ok=True)
        temporary = output.with_suffix(output.suffix + ".part")
        temporary.write_bytes(audio)
        temporary.replace(output)
        print(f"[OK] {output.relative_to(ROOT)} ({len(audio):,} bytes)")
        processed += 1

    print(f"\nГотово. Создано: {processed}; пропущено: {skipped}.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("\nОстановлено пользователем.", file=sys.stderr)
        raise SystemExit(130)
    except Exception as exc:
        print(f"\nОШИБКА: {exc}", file=sys.stderr)
        raise SystemExit(1)
