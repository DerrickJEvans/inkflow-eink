"""Support for InkFlow sensors."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import UnitOfElectricPotential, UnitOfInformation, SIGNAL_STRENGTH_DECIBELS_MILLIWATT
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import InkFlowDataUpdateCoordinator

SENSOR_DESCRIPTIONS: tuple[SensorEntityDescription, ...] = (
    SensorEntityDescription(
        key="battery_voltage",
        name="Battery Voltage",
        device_class=SensorDeviceClass.VOLTAGE,
        native_unit_of_measurement=UnitOfElectricPotential.VOLT,
        state_class=SensorStateClass.MEASUREMENT,
    ),
    SensorEntityDescription(
        key="rssi",
        name="WiFi Signal (RSSI)",
        device_class=SensorDeviceClass.SIGNAL_STRENGTH,
        native_unit_of_measurement=SIGNAL_STRENGTH_DECIBELS_MILLIWATT,
        state_class=SensorStateClass.MEASUREMENT,
    ),
    SensorEntityDescription(
        key="current_plugin",
        name="Current Screen",
        icon="mdi:view-dashboard-outline",
    ),
    SensorEntityDescription(
        key="client_type",
        name="Client Hardware",
        icon="mdi:chip",
    ),
    SensorEntityDescription(
        key="fw_version",
        name="Firmware Version",
        icon="mdi:tag-outline",
    ),
    SensorEntityDescription(
        key="last_seen",
        name="Last Seen",
        device_class=SensorDeviceClass.TIMESTAMP,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up InkFlow sensors based on a config entry."""
    coordinator: InkFlowDataUpdateCoordinator = hass.data[DOMAIN][entry.entry_id]

    entities: list[InkFlowSensor] = []
    devices = coordinator.data.get("devices", {})

    for dev_id in devices:
        for description in SENSOR_DESCRIPTIONS:
            entities.append(InkFlowSensor(coordinator, dev_id, description))

    async_add_entities(entities)


class InkFlowSensor(CoordinatorEntity[InkFlowDataUpdateCoordinator], SensorEntity):
    """Representation of an InkFlow sensor."""

    def __init__(
        self,
        coordinator: InkFlowDataUpdateCoordinator,
        device_id: str,
        description: SensorEntityDescription,
    ) -> None:
        """Initialize the sensor."""
        super().__init__(coordinator)
        self.device_id = device_id
        self.entity_description = description
        self._attr_unique_id = f"inkflow_{device_id}_{description.key}"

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

    @property
    def native_value(self) -> Any:
        """Return the state of the sensor."""
        dev = self.coordinator.data.get("devices", {}).get(self.device_id, {})
        val = dev.get(self.entity_description.key)

        if self.entity_description.key == "last_seen" and val:
            try:
                return datetime.fromisoformat(val.replace("Z", "+00:00"))
            except ValueError:
                return None

        return val
