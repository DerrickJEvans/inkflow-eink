# Home Assistant Add-on: InkFlow TRMNL E-Ink Server

InkFlow is a universal self-hosted e-ink server that generates pixel-perfect screens for TRMNL BYOS hardware, ESP32 microcontrollers (Seeed Studio XIAO), Arduino Uno R4 WiFi, and Raspberry Pi displays.

## 🚀 Key Highlights

- **Embedded Web Dashboard (Ingress)**: Manage screen carousels, rearrange widgets via drag-and-drop, and preview dithered layouts directly inside Home Assistant's sidebar.
- **Universal Hardware Compatibility**: Works natively with official TRMNL devices as well as open hardware microcontrollers and Raspberry Pi clients.
- **Zero Local CPU Overhead**: Runs strictly as a headless network rendering server. Standalone GPIO/display drivers are *not* run on the Home Assistant host, keeping resource consumption near zero.
- **Persistent Storage**: All layout customizations, active device carousels, and cached e-ink bitmaps persist across container restarts and add-on updates in `/data/inkflow`.
- **AI-Powered Widgets**: Native optional support for Google Gemini and local Ollama broadsheets and telemetry advisor summaries.

---

## ⚙️ Configuration Options

Under the **Configuration** tab in the Home Assistant Add-on page:

| Field | Type | Default | Description |
|---|---|---|---|
| `port` | integer | `5000` | TCP host port that your physical e-ink displays poll for bitmaps and telemetry. |
| `gemini_api_key` | string | `""` | *(Optional)* Google Gemini API key for AI Daily Briefing and AI Telemetry Advisor widgets. |
| `ollama_host` | string | `""` | *(Optional)* Local Ollama server URL (e.g. `http://192.168.1.50:11434`) if running self-hosted LLMs. |

---

## 📟 Connecting Physical Hardware Displays

Configure your physical e-ink displays on your local WiFi network to point to your Home Assistant instance:

* **Server URL**: `http://<YOUR_HOME_ASSISTANT_IP>:5000`
* **Endpoints**:
  * **Seeed Studio XIAO / ESP32-S3 & Arduino Uno R4 WiFi**: `GET /api/display/raw`
  * **Official TRMNL BYOS Hardware**: `GET /api/display` and `GET /api/setup`
  * **Raspberry Pi Python Client**: `GET /api/display/raw` (Monochrome) or `GET /api/display/image.png` (4-level Grayscale)

### Auto-Registration
When an e-ink display makes its first request, InkFlow auto-registers the screen by its MAC address. It automatically captures:
- Battery Voltage (V)
- WiFi Signal Strength (RSSI dBm)
- Client Firmware Type
- Local mDNS Hostname and IP

---

## 🏠 Home Assistant Custom Integration (HACS)

Pair this add-on with the **InkFlow Custom Integration** to expose devices directly to Home Assistant Core:

### Installation
1. In Home Assistant, open **HACS** → **Integrations** → 3 dots (**⋮**) → **Custom repositories**.
2. Add `https://github.com/DerrickJEvans/inkflow-eink` as Category: **Integration**.
3. Search for **InkFlow TRMNL E-Ink**, click **Download**, and restart Home Assistant.
4. Go to **Settings** → **Devices & Services** → **Add Integration** → search for **InkFlow TRMNL E-Ink**.
5. Set Host to `localhost` and Port to `5000`.

### Entities Provided
* `sensor.<device_id>_battery_voltage` (V)
* `sensor.<device_id>_wifi_signal_rssi` (dBm)
* `sensor.<device_id>_client_type`
* `sensor.<device_id>_last_seen`
* `sensor.<device_id>_current_screen`
* `image.<device_id>_live_screen_preview` (Live visual representation of the physical screen)
* `button.<device_id>_refresh_screen`
* `button.<device_id>_next_screen`
* `button.<device_id>_previous_screen`

---

## 💡 Lovelace Dashboard Cards

### Live Screen Preview Card
```yaml
type: picture-entity
entity: image.lounge_display_live_screen_preview
name: Lounge Display Preview
show_state: false
show_name: true
tap_action:
  action: more-info
```

### Telemetry Summary Card
```yaml
type: entities
title: 📟 E-Ink Lounge Screen
entities:
  - entity: image.lounge_display_live_screen_preview
  - entity: sensor.lounge_display_battery_voltage
  - entity: sensor.lounge_display_wifi_signal_rssi
  - entity: sensor.lounge_display_current_screen
  - entity: button.lounge_display_next_screen
```

---

## 🤖 Automation Examples

### 1. Push Household Alerts to Screen Notice Board
```yaml
alias: "Laundry: Notify E-Ink Display when Washing Machine Finishes"
trigger:
  - platform: state
    entity_id: sensor.washing_machine_status
    to: "finished"
action:
  - action: inkflow.send_message
    data:
      title: "🧺 Laundry Complete"
      message: "The washing cycle has finished. Please empty the machine."
```

### 2. Next Screen on Button Press or Motion
```yaml
alias: "Desk Motion: Next E-Ink Screen"
trigger:
  - platform: state
    entity_id: binary_sensor.desk_motion_sensor
    to: "on"
action:
  - action: button.press
    target:
      entity_id: button.lounge_display_next_screen
```

### 3. Low Battery Notification
```yaml
alias: "Alert: E-Ink Display Low Battery"
trigger:
  - platform: numeric_state
    entity_id: sensor.lounge_display_battery_voltage
    below: 3.60
action:
  - action: notify.notify
    data:
      title: "🔋 E-Ink Battery Low"
      message: "The Lounge e-ink display battery is at {{ states('sensor.lounge_display_battery_voltage') }}V. Please recharge soon."
```
