"""DataUpdateCoordinator for InkFlow."""
from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

import async_timeout
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .const import DOMAIN, SCAN_INTERVAL_SECONDS

_LOGGER = logging.getLogger(__name__)


class InkFlowDataUpdateCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Class to manage fetching InkFlow data from the local API."""

    def __init__(self, hass: HomeAssistant, host: str, port: int) -> None:
        """Initialize the coordinator."""
        self.host = host
        self.port = port
        self.base_url = f"http://{host}:{port}"

        super().__init__(
            hass,
            _LOGGER,
            name=DOMAIN,
            update_interval=timedelta(seconds=SCAN_INTERVAL_SECONDS),
        )

    async def _async_update_data(self) -> dict[str, Any]:
        """Fetch settings and device telemetry from InkFlow server."""
        session = async_get_clientsession(self.hass)
        url = f"{self.base_url}/api/settings"

        try:
            async with async_timeout.timeout(10):
                response = await session.get(url)
                if response.status != 200:
                    raise UpdateFailed(f"Error communicating with InkFlow: HTTP {response.status}")
                data = await response.json()
        except Exception as err:
            raise UpdateFailed(f"Error fetching data from InkFlow server at {url}: {err}") from err

        devices_map: dict[str, Any] = {}
        for dev in data.get("devices", []):
            dev_id = dev.get("id")
            if not dev_id:
                continue

            dev_id_str = str(dev_id).upper()
            battery_val = dev.get("batteryVoltage")
            parsed_battery = None
            if battery_val is not None:
                try:
                    parsed_battery = float(str(battery_val).replace("V", "").strip())
                except ValueError:
                    parsed_battery = None

            rssi_val = dev.get("rssi")
            parsed_rssi = None
            if rssi_val is not None:
                try:
                    parsed_rssi = int(rssi_val)
                except ValueError:
                    parsed_rssi = None

            active_plugins = dev.get("activePlugins", [])
            plugin_idx = int(dev.get("currentPluginIndex", 0)) if dev.get("currentPluginIndex") is not None else 0
            current_plugin = active_plugins[plugin_idx] if 0 <= plugin_idx < len(active_plugins) else "default"

            devices_map[dev_id_str] = {
                "id": dev_id_str,
                "raw_id": dev_id,
                "name": dev.get("name", f"InkFlow {dev_id_str}"),
                "width": int(dev.get("width", 800)),
                "height": int(dev.get("height", 480)),
                "refresh_rate": int(dev.get("refreshRate", 1800)),
                "battery_voltage": parsed_battery,
                "rssi": parsed_rssi,
                "fw_version": dev.get("fwVersion", "Unknown"),
                "client_type": dev.get("clientType", "InkFlow Client"),
                "last_seen": dev.get("lastSeen"),
                "last_ip": dev.get("lastIp"),
                "active_plugins": active_plugins,
                "current_plugin": current_plugin,
            }

        return {
            "devices": devices_map,
            "settings": data.get("settings", {}),
        }
