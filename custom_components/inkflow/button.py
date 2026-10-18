"""Support for InkFlow buttons (Refresh, Next Screen, Previous Screen)."""
from __future__ import annotations

import logging
from homeassistant.components.button import ButtonEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import InkFlowDataUpdateCoordinator

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up InkFlow buttons."""
    coordinator: InkFlowDataUpdateCoordinator = hass.data[DOMAIN][entry.entry_id]

    entities: list[ButtonEntity] = []
    devices = coordinator.data.get("devices", {})

    for dev_id in devices:
        entities.append(InkFlowRefreshButton(coordinator, dev_id))
        entities.append(InkFlowNextButton(coordinator, dev_id))
        entities.append(InkFlowPrevButton(coordinator, dev_id))

    async_add_entities(entities)


class InkFlowBaseButton(CoordinatorEntity[InkFlowDataUpdateCoordinator], ButtonEntity):
    """Base button for InkFlow devices."""

    def __init__(self, coordinator: InkFlowDataUpdateCoordinator, device_id: str) -> None:
        """Initialize the base button."""
        super().__init__(coordinator)
        self.device_id = device_id

    @property
    def device_info(self) -> DeviceInfo:
        """Return device information."""
        dev = self.coordinator.data.get("devices", {}).get(self.device_id, {})
        return DeviceInfo(
            identifiers={(DOMAIN, self.device_id)},
            name=dev.get("name", f"InkFlow {self.device_id}"),
            manufacturer="InkFlow / TRMNL",
            model=dev.get("client_type", "E-Ink Display"),
            sw_version=dev.get("fw_version", "1.0.0"),
            configuration_url=f"http://{self.coordinator.host}:{self.coordinator.port}",
        )


class InkFlowRefreshButton(InkFlowBaseButton):
    """Button to force screen re-rendering."""

    def __init__(self, coordinator: InkFlowDataUpdateCoordinator, device_id: str) -> None:
        """Initialize refresh button."""
        super().__init__(coordinator, device_id)
        self._attr_unique_id = f"inkflow_{device_id}_refresh_button"
        self._attr_name = "Refresh Screen"
        self._attr_icon = "mdi:refresh"

    async def async_press(self) -> None:
        """Handle button press."""
        session = async_get_clientsession(self.hass)
        url = f"http://{self.coordinator.host}:{self.coordinator.port}/api/display/refresh"

        try:
            async with session.post(url, json={"deviceId": self.device_id}) as resp:
                if resp.status == 200:
                    await self.coordinator.async_request_refresh()
                else:
                    _LOGGER.error("Failed to refresh device %s: HTTP %s", self.device_id, resp.status)
        except Exception as err:
            _LOGGER.exception("Error triggering refresh button for %s: %s", self.device_id, err)


class InkFlowNextButton(InkFlowBaseButton):
    """Button to cycle to the next screen."""

    def __init__(self, coordinator: InkFlowDataUpdateCoordinator, device_id: str) -> None:
        """Initialize next screen button."""
        super().__init__(coordinator, device_id)
        self._attr_unique_id = f"inkflow_{device_id}_next_button"
        self._attr_name = "Next Screen"
        self._attr_icon = "mdi:skip-next"

    async def async_press(self) -> None:
        """Handle button press."""
        session = async_get_clientsession(self.hass)
        url = f"http://{self.coordinator.host}:{self.coordinator.port}/api/display/image.png?device={self.device_id}&action=next"

        try:
            async with session.get(url) as resp:
                if resp.status == 200:
                    await self.coordinator.async_request_refresh()
                else:
                    _LOGGER.error("Failed to advance screen for %s: HTTP %s", self.device_id, resp.status)
        except Exception as err:
            _LOGGER.exception("Error triggering next button for %s: %s", self.device_id, err)


class InkFlowPrevButton(InkFlowBaseButton):
    """Button to cycle to the previous screen."""

    def __init__(self, coordinator: InkFlowDataUpdateCoordinator, device_id: str) -> None:
        """Initialize previous screen button."""
        super().__init__(coordinator, device_id)
        self._attr_unique_id = f"inkflow_{device_id}_prev_button"
        self._attr_name = "Previous Screen"
        self._attr_icon = "mdi:skip-previous"

    async def async_press(self) -> None:
        """Handle button press."""
        session = async_get_clientsession(self.hass)
        url = f"http://{self.coordinator.host}:{self.coordinator.port}/api/display/image.png?device={self.device_id}&action=prev"

        try:
            async with session.get(url) as resp:
                if resp.status == 200:
                    await self.coordinator.async_request_refresh()
                else:
                    _LOGGER.error("Failed to reverse screen for %s: HTTP %s", self.device_id, resp.status)
        except Exception as err:
            _LOGGER.exception("Error triggering prev button for %s: %s", self.device_id, err)
