"""Support for InkFlow live screen preview image entities."""
from __future__ import annotations

import logging
from homeassistant.components.image import ImageEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .coordinator import InkFlowDataUpdateCoordinator

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up InkFlow image entities."""
    coordinator: InkFlowDataUpdateCoordinator = hass.data[DOMAIN][entry.entry_id]

    entities: list[InkFlowScreenImage] = []
    devices = coordinator.data.get("devices", {})

    for dev_id in devices:
        entities.append(InkFlowScreenImage(coordinator, dev_id, hass))

    async_add_entities(entities)


class InkFlowScreenImage(CoordinatorEntity[InkFlowDataUpdateCoordinator], ImageEntity):
    """Representation of an InkFlow Screen live preview image."""

    def __init__(
        self,
        coordinator: InkFlowDataUpdateCoordinator,
        device_id: str,
        hass: HomeAssistant,
    ) -> None:
        """Initialize the image entity."""
        CoordinatorEntity.__init__(self, coordinator)
        ImageEntity.__init__(self, hass)
        self.device_id = device_id
        self._attr_unique_id = f"inkflow_{device_id}_screen_image"
        self._attr_name = "Live Screen Preview"
        self._attr_image_last_updated = dt_util.utcnow()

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

    def _handle_coordinator_update(self) -> None:
        """Handle updated data from the coordinator."""
        self._attr_image_last_updated = dt_util.utcnow()
        self.async_write_ha_state()

    async def async_image(self) -> bytes | None:
        """Fetch bytes for the current rendered e-ink image."""
        session = async_get_clientsession(self.hass)
        url = f"http://{self.coordinator.host}:{self.coordinator.port}/api/display/image.png?device={self.device_id}&force=false"

        try:
            async with session.get(url) as response:
                if response.status == 200:
                    return await response.read()
                _LOGGER.error("Failed to load screen image from %s: HTTP %s", url, response.status)
        except Exception as err:
            _LOGGER.exception("Error fetching display image for %s: %s", self.device_id, err)

        return None
