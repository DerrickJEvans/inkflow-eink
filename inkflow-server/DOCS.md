# Home Assistant Add-on: InkFlow TRMNL E-Ink Server

InkFlow is a self-hosted e-ink server that generates pixel-perfect screens for TRMNL BYOS hardware, ESP32 microcontrollers, and Raspberry Pi displays.

## Features

- **Built-in Web Dashboard**: Manage layouts, configure active widgets, and live-preview e-ink screens directly inside Home Assistant using **Ingress**.
- **TRMNL BYOS Compatible**: Fully compatible with official TRMNL devices as well as open hardware (InkFlow ESP32, Arduino Uno R4 WiFi, Seeed XIAO, Raspberry Pi).
- **Persistent Storage**: Device configurations and screen cache are safely stored across add-on upgrades in `/data/inkflow`.
- **AI-Powered Widgets**: Optional support for Google Gemini and local Ollama briefings.

## Hardware Setup

To connect your TRMNL or InkFlow hardware:

1. Put your TRMNL / ESP32 display into configuration/AP mode.
2. In the device WiFi portal or config file:
   - **API Host**: `http://<YOUR_HOME_ASSISTANT_IP>:5000`
   - **API Path**: `/api/display` (or `/api/display/raw` for raw 1-bit ESP32 clients)
3. Once the display connects, it will auto-register and appear in the InkFlow dashboard.

## Home Assistant Integration

You can pair this add-on with the **InkFlow Custom Integration** (available in this repository under `custom_components/inkflow`) to:
- Monitor device battery voltage, WiFi signal (RSSI), and check-in timestamps.
- View a live preview image entity on your Lovelace dashboard.
- Send messages and notifications directly to your screens from automations via the `inkflow.send_message` action.
