#!/usr/bin/env bash
set -e

echo "===================================================="
echo "   🚀 Starting InkFlow Server for Home Assistant 🚀"
echo "===================================================="

OPTIONS_FILE="/data/options.json"
DATA_DIR="/data/inkflow"
mkdir -p "$DATA_DIR/cache"

# Ensure persistent config.json exists
if [ ! -f "$DATA_DIR/config.json" ]; then
  if [ -f "/app/config.example.json" ]; then
    echo "[InkFlow Addon] Initializing config.json from config.example.json..."
    cp /app/config.example.json "$DATA_DIR/config.json"
  else
    echo "[InkFlow Addon] Creating default config.json..."
    echo '{"devices":[],"settings":{}}' > "$DATA_DIR/config.json"
  fi
fi

# Link persistent data to /app directory
rm -rf /app/cache
ln -sf "$DATA_DIR/cache" /app/cache
ln -sf "$DATA_DIR/config.json" /app/config.json

# Read configuration from Home Assistant Addon options
if [ -f "$OPTIONS_FILE" ]; then
  PORT=$(jq -r '.port // 5000' "$OPTIONS_FILE")
  AI_PROVIDER=$(jq -r '.ai_provider // "none"' "$OPTIONS_FILE")
  GEMINI_KEY=$(jq -r '.gemini_api_key // ""' "$OPTIONS_FILE")
  OLLAMA_URL=$(jq -r '.ollama_url // ""' "$OPTIONS_FILE")

  export PORT
  if [ -n "$GEMINI_KEY" ] && [ "$GEMINI_KEY" != "null" ] && [ "$GEMINI_KEY" != '""' ]; then
    export GEMINI_API_KEY="$GEMINI_KEY"
  fi
  if [ -n "$OLLAMA_URL" ] && [ "$OLLAMA_URL" != "null" ] && [ "$OLLAMA_URL" != '""' ]; then
    export OLLAMA_HOST="$OLLAMA_URL"
  fi
fi

echo "[InkFlow Addon] Running server on port ${PORT:-5000}..."
exec node /app/server.js
