"""The InkFlow TRMNL integration."""
from __future__ import annotations

import logging
from typing import Any

import aiohttp
import voluptuous as vol

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import CONF_HOST, CONF_PORT, DOMAIN
from .coordinator import InkFlowDataUpdateCoordinator

_LOGGER = logging.getLogger(__name__)

PLATFORMS: list[Platform] = [
    Platform.SENSOR,
    Platform.IMAGE,
    Platform.BUTTON,
]

SERVICE_SEND_MESSAGE = "send_message"
SERVICE_REFRESH = "refresh"

ATTR_DEVICE_ID = "device_id"
ATTR_TITLE = "title"
ATTR_MESSAGE = "message"

SCHEMA_SEND_MESSAGE = vol.Schema(
    {
        vol.Optional(ATTR_DEVICE_ID): cv.string,
        vol.Optional(ATTR_TITLE, default="Notice Board"): cv.string,
        vol.Required(ATTR_MESSAGE): cv.string,
    }
)

SCHEMA_REFRESH = vol.Schema(
    {
        vol.Optional(ATTR_DEVICE_ID): cv.string,
    }
)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up InkFlow from a config entry."""
    hass.data.setdefault(DOMAIN, {})

    host = entry.data[CONF_HOST]
    port = entry.data[CONF_PORT]

    coordinator = InkFlowDataUpdateCoordinator(hass, host=host, port=port)
    await coordinator.async_config_entry_first_refresh()

    hass.data[DOMAIN][entry.entry_id] = coordinator

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    # Register services
    async def handle_send_message(call: ServiceCall) -> None:
        """Handle sending a notification or notice to the InkFlow display."""
        device_id = call.data.get(ATTR_DEVICE_ID)
        title = call.data.get(ATTR_TITLE)
        message = call.data.get(ATTR_MESSAGE)

        session = async_get_clientsession(hass)
        url = f"http://{host}:{port}/api/message"
        payload: dict[str, Any] = {"title": title, "message": message}
        if device_id:
            payload["deviceId"] = device_id

        try:
            async with session.post(url, json=payload) as resp:
                if resp.status == 200:
                    _LOGGER.info("Successfully sent message to InkFlow: %s", title)
                    await coordinator.async_request_refresh()
                else:
                    _LOGGER.error("Failed to send message to InkFlow: HTTP %s", resp.status)
        except Exception as err:
            _LOGGER.exception("Error posting message to InkFlow: %s", err)

    async def handle_refresh(call: ServiceCall) -> None:
        """Handle forcing a manual screen re-render."""
        device_id = call.data.get(ATTR_DEVICE_ID)
        session = async_get_clientsession(hass)
        url = f"http://{host}:{port}/api/display/refresh"
        payload = {"deviceId": device_id} if device_id else {}

        try:
            async with session.post(url, json=payload) as resp:
                if resp.status == 200:
                    _LOGGER.info("Triggered refresh for InkFlow device %s", device_id or "all")
                    await coordinator.async_request_refresh()
                else:
                    _LOGGER.error("Failed to trigger refresh on InkFlow: HTTP %s", resp.status)
        except Exception as err:
            _LOGGER.exception("Error triggering refresh on InkFlow: %s", err)

    if not hass.services.has_service(DOMAIN, SERVICE_SEND_MESSAGE):
        hass.services.async_register(
            DOMAIN,
            SERVICE_SEND_MESSAGE,
            handle_send_message,
            schema=SCHEMA_SEND_MESSAGE,
        )

    if not hass.services.has_service(DOMAIN, SERVICE_REFRESH):
        hass.services.async_register(
            DOMAIN,
            SERVICE_REFRESH,
            handle_refresh,
            schema=SCHEMA_REFRESH,
        )

    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok:
        hass.data[DOMAIN].pop(entry.entry_id)

    return unload_ok
