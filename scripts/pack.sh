#!/bin/sh
# Архив релиза в формате каталога LearnHarness: файлы под префиксом ml-club/dist/, без data/ и служебных файлов.
# Тот же архив годится для ручной установки: распаковать в папку plugins приложения.
set -eu
cd "$(dirname "$0")/.."
VERSION=$(node -p 'require("./dist/manifest.json").version')
OUT="ml-club-$VERSION.zip"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/ml-club/dist"
cp dist/manifest.json dist/main.js dist/backend.cjs dist/styles.css "$STAGE/ml-club/dist/"
rm -f "$OUT"
(cd "$STAGE" && zip -q -X -r -D "$OLDPWD/$OUT" ml-club)
shasum -a 256 "$OUT"
