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

# Read configuration from Home Assistant Addon options using Node.js natively
if [ -f "$OPTIONS_FILE" ]; then
  PORT=$(node -e "try { const o = require('$OPTIONS_FILE'); console.log(o.port || 5000); } catch(e) { console.log(5000); }")
  GEMINI_KEY=$(node -e "try { const o = require('$OPTIONS_FILE'); console.log(o.gemini_api_key || ''); } catch(e) { console.log(''); }")
  OLLAMA_URL=$(node -e "try { const o = require('$OPTIONS_FILE'); console.log(o.ollama_url || ''); } catch(e) { console.log(''); }")

  export PORT
  if [ -n "$GEMINI_KEY" ] && [ "$GEMINI_KEY" != "null" ]; then
    export GEMINI_API_KEY="$GEMINI_KEY"
  fi
  if [ -n "$OLLAMA_URL" ] && [ "$OLLAMA_URL" != "null" ]; then
    export OLLAMA_HOST="$OLLAMA_URL"
  fi
fi

echo "[InkFlow Addon] Running server on port ${PORT:-5000}..."
exec node /app/server.js
