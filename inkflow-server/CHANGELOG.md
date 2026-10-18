# Changelog

## [1.0.5] - 2026-10-18
- Prioritize client IPv4 addresses over reverse-proxy / IPv6 link-local addresses.
- Prevent browser web previews from overwriting physical device IP and telemetry.
- Widen network address input field (span 2 columns) with monospace font and hover tooltip.
- Clean trailing commas and whitespace from X-Forwarded-For headers.

## [1.0.0] - 2026-10-18
- Initial release as a Home Assistant Add-on.
- Support for Ingress embedded dashboard.
- Configurable environment options (Port, Gemini API Key, Ollama Host).
- Persistent storage for `config.json` and cached e-ink bitmaps in `/data/inkflow`.
- Direct TRMNL BYOS and ESP32 HTTP support on port 5000.
