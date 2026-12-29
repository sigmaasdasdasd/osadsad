# Fish Audio для «Обратного кадра»

## Безопасность

API-ключ, который был отправлен в чат, нужно удалить в Fish Audio и создать новый. Не добавляй ключ в HTML, JSON, GitHub или этот репозиторий.

## Что уже готово

18 дополнительных реплик уже лежат в корне репозитория и подключены к таймлайну как MP3. В очереди остаётся одна фраза без MP3: «Поздно. Ты уже в радиусе.».

## Подготовка на Windows 11

1. Установи Python 3.10 или новее.
2. Скопируй `fish-voices.example.json` в `fish-voices.local.json`.
3. Открой каждую страницу голоса Fish Audio. В URL вида `https://fish.audio/m/XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` скопируй 32 символа после `/m/` в локальный JSON.
4. В PowerShell задай новый ключ только в текущем окне:

```powershell
$env:FISH_API_KEY = "НОВЫЙ_КЛЮЧ_ИЗ_FISH_AUDIO"
```

5. Сначала проверь очередь:

```powershell
python tools\fish_audio_generate.py --dry-run
```

6. Для бесплатного тестового запроса (fair-use лимиты Fish Audio):

```powershell
python tools\fish_audio_generate.py --model s3-pro-free --limit 1
```

7. Для обычной генерации:

```powershell
python tools\fish_audio_generate.py --model s3-pro
```

Существующие MP3 пропускаются. Чтобы пересоздать все записи выбранными голосами, используй `--force`.

## Роли в локальном конфиге

- `kai`: Ноль
- `vesper`: Веспер
- `narrator`: Диктор
- `commentator`: Комментатор

Один и тот же ID можно назначить нескольким ролям, но для сериала лучше выбрать четыре отличающихся голоса. Файл `fish-voices.local.json` исключён из Git.

API: `POST https://api.fish.audio/v1/tts`, модель передаётся заголовком `model`, голос — параметром `reference_id`, результат сохраняется в MP3.
