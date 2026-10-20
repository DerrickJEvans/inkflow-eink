// server.js - Main Express Server and API Endpoints
require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const { renderDeviceImage, PLUGINS, loadPlugins } = require('./renderer');
const scheduler = require('./scheduler');
const aiCore = require('./ai_core');
const dns = require('dns');

const app = express();
const PORT = process.env.PORT || 5000;
const HOST = process.env.HOST || '0.0.0.0';

// Ensure directories exist
const CACHE_DIR = path.join(__dirname, 'cache');
const PUBLIC_DIR = path.join(__dirname, 'public');
if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
if (!fs.existsSync(PUBLIC_DIR)) fs.mkdirSync(PUBLIC_DIR, { recursive: true });

// Middleware
app.use((req, res, next) => {
  console.log(`📡 [${new Date().toISOString()}] ${req.method} ${req.path} - IP: ${req.ip} - UA: ${req.headers['user-agent'] || 'none'}`);
  next();
});
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve index.html with Home Assistant Ingress base href and token injection
app.get(['/', '/index.html'], (req, res) => {
  const ingressPath = req.headers['x-ingress-path'] || '';
  let html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  if (ingressPath) {
    const cleanIngress = ingressPath.endsWith('/') ? ingressPath : ingressPath + '/';
    html = html.replace('<head>', `<head>\n  <base href="${cleanIngress}">\n  <script>window.__INGRESS_PATH__ = "${cleanIngress}";</script>`);
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

app.use(express.static(PUBLIC_DIR));

// Load configuration
let configPath = path.join(__dirname, 'config.json');
let configExamplePath = path.join(__dirname, 'config.example.json');
let config = { devices: [], settings: {} };

// Configuration is stored in the project directory.
// The /boot/firmware workaround for OverlayFS is no longer needed
// since overlayroot has been disabled and writes persist normally.

if (!fs.existsSync(configPath) && fs.existsSync(configExamplePath)) {
  try {
    fs.copyFileSync(configExamplePath, configPath);
    console.log(`Created config.json at: ${configPath}`);
  } catch (err) {
    console.error(`Error copying config.example.json to ${configPath}:`, err);
    // If copying to boot partition failed, fallback to local config.json
    const localConfigPath = path.join(__dirname, 'config.json');
    if (configPath !== localConfigPath) {
      try {
        fs.copyFileSync(configExamplePath, localConfigPath);
        configPath = localConfigPath;
        console.log(`Created fallback local config.json at: ${configPath}`);
      } catch (localErr) {
        console.error("Error creating local fallback config.json:", localErr);
      }
    }
  }
}

function saveConfig() {
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    console.error(`Error saving config.json to ${configPath}:`, err);
  }
}

/**
 * Records widget telemetry timestamps (lastUpdated, lastRendered, lastDelivered)
 */
function updateWidgetStat(deviceId, pluginId, eventType) {
  if (!deviceId || !pluginId || !eventType) return;
  const targetId = deviceId.replace(/:/g, '').toUpperCase();
  const device = (config.devices || []).find(d => d.id && d.id.toUpperCase() === targetId);
  if (!device) return;

  if (!device.widgetStats) device.widgetStats = {};
  if (!device.widgetStats[pluginId]) device.widgetStats[pluginId] = {};

  device.widgetStats[pluginId][eventType] = new Date().toISOString();
  saveConfig();
}

/**
 * Ensures widgetStats structure exists and falls back lastUpdated to cache file mtime if missing
 */
function populateWidgetStats(device) {
  if (!device) return;
  if (!device.widgetStats) device.widgetStats = {};
  const activePlugins = device.activePlugins || [];
  for (const pluginId of activePlugins) {
    if (!device.widgetStats[pluginId]) device.widgetStats[pluginId] = {};
    const stats = device.widgetStats[pluginId];
    if (!stats.lastUpdated || stats.lastUpdated === 'undefined') {
      const devIdLower = (device.id || '').toLowerCase();
      const devIdUpper = (device.id || '').toUpperCase();
      const path1 = path.join(CACHE_DIR, `data_${devIdLower}_${pluginId}.json`);
      const path2 = path.join(CACHE_DIR, `data_${devIdUpper}_${pluginId}.json`);
      const path3 = path.join(CACHE_DIR, `data_${device.id}_${pluginId}.json`);
      const cachePath = [path1, path2, path3].find(p => fs.existsSync(p));
      if (cachePath) {
        try {
          const fileStat = fs.statSync(cachePath);
          stats.lastUpdated = new Date(fileStat.mtimeMs).toISOString();
        } catch (e) {}
      }
    }
  }
}

function cleanSingleIp(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let ip = raw.trim().replace(/^[\[\s]+|[\]\s,]+$/g, '');
  if (!ip) return null;

  if (ip.startsWith('::ffff:')) {
    ip = ip.substring(7);
  }
  if (ip === '::1') {
    ip = '127.0.0.1';
  }
  // Strip port from IPv4 if present (e.g. 192.168.1.1:5000)
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d+$/.test(ip)) {
    ip = ip.split(':')[0];
  }
  // Remove zone index from IPv6 if present (e.g. fe80::1%eth0)
  if (ip.includes('%')) {
    ip = ip.split('%')[0];
  }
  return ip;
}

function extractBestIp(req) {
  const forwarded = req.headers ? req.headers['x-forwarded-for'] : null;
  const forwardedCandidates = [];
  if (forwarded) {
    if (typeof forwarded === 'string') {
      forwardedCandidates.push(...forwarded.split(','));
    } else if (Array.isArray(forwarded)) {
      forwardedCandidates.push(...forwarded);
    }
  }
  const cleanedForwarded = forwardedCandidates.map(c => cleanSingleIp(c)).filter(Boolean);
  const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;

  if (cleanedForwarded.length > 0) {
    const lanIpv4 = cleanedForwarded.find(ip => ipv4Regex.test(ip) && !ip.startsWith('172.30.') && !ip.startsWith('172.17.') && ip !== '127.0.0.1');
    if (lanIpv4) return lanIpv4;

    const anyIpv4 = cleanedForwarded.find(ip => ipv4Regex.test(ip) && !ip.startsWith('172.30.') && !ip.startsWith('172.17.'));
    if (anyIpv4) return anyIpv4;

    return cleanedForwarded[0];
  }

  if (req.socket && req.socket.remoteAddress) {
    return cleanSingleIp(req.socket.remoteAddress);
  }
  return null;
}

if (fs.existsSync(configPath)) {
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    // Normalize all device IDs to uppercase and deduplicate on startup
    if (config && Array.isArray(config.devices)) {
      const seen = new Set();
      let deduplicated = false;
      config.devices = config.devices.filter(d => {
        if (!d.id) return false;
        const normalizedId = d.id.toUpperCase();
        d.id = normalizedId;
        if (seen.has(normalizedId)) {
          console.log(`[Startup] Deduplicated duplicate device ID: ${normalizedId}`);
          deduplicated = true;
          return false;
        }
        seen.add(normalizedId);
        return true;
      });
      if (deduplicated) {
        console.log("[Startup] Cleaned duplicate devices and auto-saved config.json.");
      }
      config.devices.forEach(d => {
        if (d.lastIp) {
          d.lastIp = cleanSingleIp(d.lastIp);
        }
        populateWidgetStats(d);
      });
      saveConfig();
    }
  } catch (err) {
    console.error("Error reading config.json, using defaults", err);
  }
}

const clearDeviceJsonCache = (deviceId) => {
  try {
    if (fs.existsSync(CACHE_DIR)) {
      const files = fs.readdirSync(CACHE_DIR);
      files.forEach(file => {
        if (file.startsWith(`data_${deviceId}_`) && file.endsWith('.json')) {
          fs.unlinkSync(path.join(CACHE_DIR, file));
        }
      });
      console.log(`[Cache] Cleared JSON data cache for device: ${deviceId}`);
    }
  } catch (err) {
    console.error(`[Cache] Failed to clear JSON cache for device ${deviceId}:`, err);
  }
};

const clearAllJsonCache = () => {
  try {
    if (fs.existsSync(CACHE_DIR)) {
      const files = fs.readdirSync(CACHE_DIR);
      files.forEach(file => {
        if (file.startsWith('data_') && file.endsWith('.json')) {
          fs.unlinkSync(path.join(CACHE_DIR, file));
        }
      });
      console.log(`[Cache] Cleared all JSON data cache files.`);
    }
  } catch (err) {
    console.error(`[Cache] Failed to clear JSON cache:`, err);
  }
};

// Start background scheduler for decoupled cache updates
scheduler.start(config, saveConfig, updateWidgetStat);

// Memory cache for compiled screen data
const imageCache = {};

/**
 * Records device connection network details and resolves local mDNS hostname asynchronously
 */
const recordDeviceConnection = (device, req) => {
  try {
    const reqPath = req.path || "";
    const userAgent = req.headers ? (req.headers['user-agent'] || "") : "";
    const fw = req.headers ? req.headers['fw-version'] : null;

    // Distinguish browser preview requests from real device requests
    const isHardware = device.clientType && device.clientType !== "Web Preview / API";
    const isBrowserPreview = (reqPath === '/api/display/image.png' || reqPath === '/api/display/image.bmp') &&
      !userAgent.toLowerCase().includes('python') &&
      (!fw || !fw.includes('InkFlow'));

    // If this is a hardware device already identified, ignore browser preview requests for lastIp & lastSeen
    if (isHardware && isBrowserPreview) {
      return;
    }

    let ip = extractBestIp(req);
    if (!ip) return;
    
    let changed = false;
    if (device.lastIp !== ip) {
      device.lastIp = ip;
      changed = true;
    }
    
    const nowStr = new Date().toISOString();
    if (device.lastSeen !== nowStr) {
      device.lastSeen = nowStr;
      changed = true;
    }

    // Capture telemetry headers from physical TRMNL BYOS hardware
    const battery = req.headers ? req.headers['battery-voltage'] : null;
    const rssi = req.headers ? req.headers['rssi'] : null;

    // Identify Client Firmware Type Symmetrically
    let clientType = device.clientType || "InkFlow C++ Client";

    if (reqPath === '/api/display/raw') {
      if (fw && fw.includes('InkFlow-XIAO')) {
        clientType = "InkFlow XIAO Client";
      } else if (fw && fw.includes('InkFlow-R4')) {
        clientType = "InkFlow UNO R4 Client";
      } else {
        clientType = "InkFlow C++ Client";
      }
    } else if (reqPath === '/api/display/image.png') {
      if (userAgent.toLowerCase().includes('python-requests') || (fw && fw.includes('InkFlow-Python'))) {
        clientType = "InkFlow Python Client";
      } else {
        // Prevent browser previews from overwriting identified physical hardware client types
        const isHardware = device.clientType && device.clientType !== "Web Preview / API";
        clientType = isHardware ? device.clientType : "Web Preview / API";
      }
    } else if (reqPath === '/api/display' || reqPath === '/api/setup') {
      clientType = "Official TRMNL Firmware";
    }

    if (device.clientType !== clientType) {
      device.clientType = clientType;
      changed = true;
      console.log(`[Device Telemetry][${device.id}] Identified Client Type: ${clientType}`);
    }

    if (battery && device.batteryVoltage !== battery) {
      device.batteryVoltage = battery;
      changed = true;
      console.log(`[Device Telemetry][${device.id}] Updated Battery Voltage: ${battery}`);
    }
    if (fw && device.fwVersion !== fw) {
      device.fwVersion = fw;
      changed = true;
      console.log(`[Device Telemetry][${device.id}] Updated Firmware Version: ${fw}`);
    }
    if (rssi && device.rssi !== rssi) {
      device.rssi = rssi;
      changed = true;
      console.log(`[Device Telemetry][${device.id}] Updated WiFi RSSI: ${rssi} dBm`);
    }
    
    if (changed) {
      saveConfig();
    }
    
    // Asynchronously perform reverse lookup to resolve local mDNS or domain names
    if (ip && ip !== '127.0.0.1' && !ip.toLowerCase().startsWith('fe80:')) {
      dns.reverse(ip, (err, hostnames) => {
        if (!err && hostnames && hostnames.length > 0) {
          const resolvedHost = hostnames[0];
          if (device.lastHostname !== resolvedHost) {
            device.lastHostname = resolvedHost;
            saveConfig();
            console.log(`[Network Diagnostics] Resolved hostname for device ${device.id}: ${resolvedHost}`);
          }
        }
      });
    }
  } catch (err) {
    console.error("[Network Diagnostics] Error recording device connection:", err);
  }
};

/**
 * Gets or creates a device config based on ID
 */
const getOrCreateDevice = (rawDeviceId, req = {}) => {
  const deviceId = rawDeviceId.replace(/:/g, '').toUpperCase();
  let device = config.devices.find(d => d.id === deviceId);
  const query = req.query || {};
  const headers = req.headers || {};
  let changed = false;

  // Resolve friendly name from custom headers or queries
  const rawName = headers['device-name'] || query.name;
  let customName = null;
  if (rawName) {
    try {
      customName = decodeURIComponent(rawName);
    } catch(e) {
      customName = rawName;
    }
  }

  if (!device) {
    // Auto-Register new device!
    const width = parseInt(query.width) || 800;
    const height = parseInt(query.height) || 480;
    const friendlyName = customName || `Auto-Registered ${deviceId.toUpperCase()}`;

     device = {
      id: deviceId,
      name: friendlyName,
      width: width,
      height: height,
      refreshRate: 1800, // 30 minutes default
      activePlugins: ["system", "weather", "rss", "notes"],
      rotationIntervals: {
        "system": 30,
        "weather": 30,
        "rss": 30,
        "notes": 30,
        "ai_advisor": 30,
        "ai_briefing": 30,
        "xkcd": 30,
        "feynman_quote": 30,
        "world_clock": 30,
        "tfl": 30,
        "uk_trains": 30
      }
    };

    config.devices.push(device);
    changed = true;
    console.log(`[Auto-Registration] Registered new device: ${deviceId} (${width}x${height}) with friendly name: ${friendlyName}`);
  } else if (customName && device.name !== customName) {
    device.name = customName;
    changed = true;
    console.log(`[Device Telemetry][${device.id}] Dynamically updated name from client device config: ${customName}`);
  }

  if (changed) {
    saveConfig();
  }

  return device;
};

/**
 * Evaluates whether the device is currently within its configured sleep/quiet period.
 * Returns an object { isSleeping: boolean, remainingSecs: number }
 */
const checkDeviceSleepStatus = (device) => {
  if (!device || !device.sleepPeriodEnabled) {
    return { isSleeping: false, remainingSecs: 0 };
  }

  const startStr = device.sleepPeriodStart || "22:00";
  const endStr = device.sleepPeriodEnd || "07:00";
  const tz = device.sleepPeriodTimezone || (config.settings && config.settings.world_clock && config.settings.world_clock.timezone) || "Europe/London";

  try {
    const options = {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    };
    const formatter = new Intl.DateTimeFormat('en-GB', options);
    const parts = formatter.formatToParts(new Date());
    const hour = parseInt(parts.find(p => p.type === 'hour').value, 10);
    const minute = parseInt(parts.find(p => p.type === 'minute').value, 10);
    const second = parseInt(parts.find(p => p.type === 'second').value, 10);

    const [startH, startM] = startStr.split(':').map(Number);
    const [endH, endM] = endStr.split(':').map(Number);

    const currentMinutes = hour * 60 + minute;
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    let isSleeping = false;
    if (startMinutes === endMinutes) {
      isSleeping = false;
    } else if (startMinutes < endMinutes) {
      isSleeping = currentMinutes >= startMinutes && currentMinutes < endMinutes;
    } else {
      isSleeping = currentMinutes >= startMinutes || currentMinutes < endMinutes;
    }

    if (!isSleeping) {
      return { isSleeping: false, remainingSecs: 0 };
    }

    const currentSecs = hour * 3600 + minute * 60 + second;
    const endSecs = endH * 3600 + endM * 60;

    let remainingSecs = 0;
    if (endSecs > currentSecs) {
      remainingSecs = endSecs - currentSecs;
    } else {
      remainingSecs = (24 * 3600 - currentSecs) + endSecs;
    }

    return { isSleeping: true, remainingSecs: Math.max(60, remainingSecs) };
  } catch (err) {
    console.error(`[Sleep Period] Error evaluating sleep status for ${device.id}:`, err);
    // Fallback to server local time
    const now = new Date();
    const hour = now.getHours();
    const minute = now.getMinutes();
    const second = now.getSeconds();

    const [startH, startM] = startStr.split(':').map(Number);
    const [endH, endM] = endStr.split(':').map(Number);

    const currentMinutes = hour * 60 + minute;
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    let isSleeping = false;
    if (startMinutes !== endMinutes) {
      if (startMinutes < endMinutes) {
        isSleeping = currentMinutes >= startMinutes && currentMinutes < endMinutes;
      } else {
        isSleeping = currentMinutes >= startMinutes || currentMinutes < endMinutes;
      }
    }

    if (isSleeping) {
      const currentSecs = hour * 3600 + minute * 60 + second;
      const endSecs = endH * 3600 + endM * 60;
      let remainingSecs = 0;
      if (endSecs > currentSecs) {
        remainingSecs = endSecs - currentSecs;
      } else {
        remainingSecs = (24 * 3600 - currentSecs) + endSecs;
      }
      return { isSleeping: true, remainingSecs: Math.max(60, remainingSecs) };
    }
    return { isSleeping: false, remainingSecs: 0 };
  }
};

/**
 * Checks cache validity and rebuilds if needed
 */
const fetchDeviceDisplayData = async (device, forceRefresh = false, advanceIndex = true) => {
  if (forceRefresh) {
    clearDeviceJsonCache(device.id);
  }
  const cacheKey = device.id;
  const now = Date.now();
  const cached = imageCache[cacheKey];
  
  // Check if device is in sleep period
  const sleepStatus = checkDeviceSleepStatus(device);
  let refreshRate;

  if (sleepStatus.isSleeping) {
    refreshRate = sleepStatus.remainingSecs;
    console.log(`[Sleep Period] Device ${device.id} is asleep. Sleep duration set to ${refreshRate}s.`);
  } else {
    // Resolve dynamic refresh rate for Carousel Mode
    refreshRate = device.refreshRate || 1800;
    if (device.activePlugins && device.activePlugins.length > 0) {
      const activePlugins = device.activePlugins.filter(pId => PLUGINS[pId]);
      if (activePlugins.length > 0) {
        const currentIndex = device.currentPluginIndex || 0;
        const currentPlugin = activePlugins[currentIndex % activePlugins.length];
        if (device.rotationIntervals && device.rotationIntervals[currentPlugin]) {
          refreshRate = parseInt(device.rotationIntervals[currentPlugin]) || refreshRate;
        } else if (activePlugins.length > 1 || device.layoutMode === 'rotation') {
          // Fall back to a standard 30-second carousel rotation if not configured
          refreshRate = 30;
        }
      }
    }
  }
  
  const cacheDurationMs = refreshRate * 1000;

  // Serve cached render if still fresh — BUT if quiet hours have just started and the
  // cached image is normal content (not the sleep screen), bypass the cache immediately
  // so the sleep screen appears without waiting up to one full rotation interval.
  const cachedIsSleepScreen = cached && cached.data && cached.data.imageId === 'sleep_screen';
  if (cached && !forceRefresh && (now - cached.timestamp < cacheDurationMs)) {
    if (sleepStatus.isSleeping && !cachedIsSleepScreen) {
      console.log(`[Sleep Period] Device ${device.id} has entered quiet hours. Bypassing stale cache to render sleep screen immediately.`);
    } else if (!sleepStatus.isSleeping && cachedIsSleepScreen) {
      console.log(`[Sleep Period] Device ${device.id} has exited quiet hours. Bypassing sleep screen cache to render active content immediately.`);
    } else {
      return cached.data;
    }
  }

  console.log(`[Renderer] Compiling screen elements for device: ${device.id} (Interval: ${refreshRate}s)...`);
  try {
    const activePluginsList = (device.activePlugins || []).filter(pId => PLUGINS[pId]);
    const totalImages = activePluginsList.length;
    const renderedIndex = totalImages > 0 ? (parseInt(device.currentPluginIndex) || 0) : 0;
    
    const crypto = require('crypto');
    // Include the render timestamp so the signature changes each time the server produces a
    // fresh render. This ensures time-sensitive plugins (world clock, train times, TfL, etc.)
    // always cause the client to re-fetch when the server-side cache expires and new content
    // is rendered — without the client needing to know anything about plugin refresh rates.
    const signature = crypto.createHash('md5')
      .update(activePluginsList.join(',') + '_' + JSON.stringify(config.settings) + '_' + (device.cacheBuster || '') + '_' + now.toString())
      .digest('hex');

    // Create a temporary device representation with sleep status injected
    const deviceToRender = {
      ...device,
      isSleeping: sleepStatus.isSleeping,
      sleepRemainingSecs: sleepStatus.remainingSecs
    };

    const rendered = await renderDeviceImage(deviceToRender, config.settings);
    rendered.carouselSignature = signature;
    rendered.imageIndex = renderedIndex;
    rendered.totalImages = totalImages;
    rendered.imageId = sleepStatus.isSleeping ? 'sleep_screen' : (activePluginsList[renderedIndex] || 'default');

    // Record lastRendered telemetry timestamp for active plugin(s)
    if (!sleepStatus.isSleeping) {
      if (device.layoutMode === 'grid') {
        activePluginsList.forEach(pId => updateWidgetStat(device.id, pId, 'lastRendered'));
      } else if (activePluginsList[renderedIndex]) {
        updateWidgetStat(device.id, activePluginsList[renderedIndex], 'lastRendered');
      }
    }

    saveConfig();
    
    // Update local cache and include the calculated refresh rate
    imageCache[cacheKey] = {
      timestamp: now,
      data: rendered,
      refreshRate: refreshRate
    };

    // Save persistent PNG copy in cache folder for absolute URLs
    fs.writeFileSync(path.join(CACHE_DIR, `${device.id}.png`), rendered.png);
    fs.writeFileSync(path.join(CACHE_DIR, `${device.id}.raw`), rendered.raw);

    // In Carousel Mode, advance the plugin index for the NEXT poll request, but ONLY if we are NOT sleeping!
    if (!sleepStatus.isSleeping && advanceIndex && device.activePlugins && device.activePlugins.length > 1) {
      const activePlugins = device.activePlugins.filter(pId => PLUGINS[pId]);
      if (activePlugins.length > 1) {
        const currentIndex = parseInt(device.currentPluginIndex) || 0;
        device.currentPluginIndex = (currentIndex + 1) % activePlugins.length;
        saveConfig();
        console.log(`[Rotation] Advanced device ${device.id} to plugin index ${device.currentPluginIndex} for the next refresh.`);
      }
    }

    return rendered;
  } catch (err) {
    console.error(`[Renderer] Error rendering image for ${device.id}:`, err);
    if (cached) {
      console.log(`[Renderer] Serving stale cache due to render failure.`);
      return cached.data;
    }
    throw err;
  }
};

/**
 * Resolves the dynamic battery deep sleep interval for the device.
 * Checks TfL and UK Train caches for disruptions/delays.
 * Returns 300 (5 minutes) if active disruption is found, else 1800 (30 minutes).
 */
const resolveDeepSleepInterval = (device, currentRate = 1800) => {
  try {
    const activePlugins = device.activePlugins || [];
    for (const pluginId of activePlugins) {
      if (pluginId === 'tfl') {
        const cachePath = path.join(CACHE_DIR, `data_${device.id}_tfl.json`);
        if (fs.existsSync(cachePath)) {
          const data = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
          if (data && Array.isArray(data.lines)) {
            const hasDisruption = data.lines.some(l => l.severity !== 10);
            if (hasDisruption) {
              console.log(`[Deep Sleep] TfL disruption detected for ${device.id}. Deep sleep interval set to 300s.`);
              return 300;
            }
          }
        }
      }
      if (pluginId === 'uk_trains') {
        const cachePath = path.join(CACHE_DIR, `data_${device.id}_uk_trains.json`);
        if (fs.existsSync(cachePath)) {
          const data = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
          if (data) {
            if (Array.isArray(data.alerts) && data.alerts.length > 0) {
              console.log(`[Deep Sleep] UK Trains alert detected for ${device.id}. Deep sleep interval set to 300s.`);
              return 300;
            }
            if (Array.isArray(data.services)) {
              const hasDelay = data.services.some(s => {
                if (s.isCancelled) return true;
                const status = (s.status || "").toLowerCase();
                if (status.includes("delayed") || status.includes("late") || status.includes("cancel")) return true;
                return false;
              });
              if (hasDelay) {
                console.log(`[Deep Sleep] UK Trains delay/cancellation detected for ${device.id}. Deep sleep interval set to 300s.`);
                return 300;
              }
            }
          }
        }
      }
    }
  } catch (err) {
    console.error(`[Deep Sleep] Error resolving sleep interval for ${device.id}:`, err);
  }
  return currentRate;
};

// ==========================================
//              API ENDPOINTS
// ==========================================

// Get list of all loaded plugins
app.get('/api/plugins', (req, res) => {
  try {
    const list = Object.keys(PLUGINS).map(key => ({
      id: PLUGINS[key].id,
      name: PLUGINS[key].name,
      description: PLUGINS[key].description,
      configFields: PLUGINS[key].configFields || []
    }));
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: "Failed to load plugins list" });
  }
});

// Symmetrical Deletion and Cleanup of AI-Generated widgets
app.delete('/api/plugins/:pluginId', (req, res) => {
  try {
    const { pluginId } = req.params;
    if (!pluginId) return res.status(400).json({ error: "Plugin ID is required" });

    // Protect core system plugins from deletion
    const corePluginIds = ['weather', 'system', 'rss', 'notes', 'tfl', 'uk_trains', 'xkcd', 'world_clock', 'ai_briefing', 'ai_advisor', 'airport_board', 'tide_timetable', 'uk_fuel'];
    if (corePluginIds.includes(pluginId)) {
      return res.status(403).json({ error: "Cannot delete core system plugins." });
    }

    const pluginFilePath = path.join(__dirname, 'plugins', `${pluginId}.js`);
    if (fs.existsSync(pluginFilePath)) {
      fs.unlinkSync(pluginFilePath);
      console.log(`[AI Widget Cleanup] Deleted plugin file: ${pluginFilePath}`);
    } else {
      return res.status(404).json({ error: "Widget plugin file not found on disk." });
    }

    // Hot-reload plugins to sync and prune memory dictionary PLUGINS
    loadPlugins();

    let configUpdated = false;

    // Remove plugin from all devices' activePlugins rotation lists and rotation intervals
    if (config.devices && Array.isArray(config.devices)) {
      config.devices.forEach(device => {
        if (device.activePlugins && Array.isArray(device.activePlugins)) {
          const originalLength = device.activePlugins.length;
          device.activePlugins = device.activePlugins.filter(id => id !== pluginId);
          if (device.activePlugins.length === 0) {
            device.activePlugins = ["system"]; // fallback
          }
          if (device.activePlugins.length !== originalLength) {
            configUpdated = true;
            // Align rotation sequence index if needed
            if (device.currentPluginIndex >= device.activePlugins.length) {
              device.currentPluginIndex = 0;
            }
          }
        }
        if (device.rotationIntervals && device.rotationIntervals[pluginId]) {
          delete device.rotationIntervals[pluginId];
          configUpdated = true;
        }
      });
    }

    // Clean up settings for this plugin
    if (config.settings && config.settings[pluginId]) {
      delete config.settings[pluginId];
      configUpdated = true;
    }

    if (configUpdated) {
      saveConfig();
    }

    // Clean up all JSON data cache files associated with this plugin
    try {
      if (fs.existsSync(CACHE_DIR)) {
        const files = fs.readdirSync(CACHE_DIR);
        files.forEach(file => {
          if (file.endsWith(`_${pluginId}.json`)) {
            fs.unlinkSync(path.join(CACHE_DIR, file));
            console.log(`[AI Widget Cleanup] Purged JSON cache file: ${file}`);
          }
        });
      }
    } catch (cacheErr) {
      console.error(`[AI Widget Cleanup] Error purging caches for plugin ${pluginId}:`, cacheErr);
    }

    // Invalidate screen imageCache in memory for all devices
    config.devices.forEach(d => {
      delete imageCache[d.id];
    });

    res.json({ success: true, message: `Dynamic widget '${pluginId}' deleted successfully and rotation sequences cleaned up.` });
  } catch (err) {
    console.error(`[AI Widget Cleanup] Error during deletion of plugin ${pluginId}:`, err);
    res.status(500).json({ error: `Deletion failed: ${err.message}` });
  }
});

// AI Widget Builder endpoint
app.post('/api/ai/build', async (req, res) => {
  try {
    const { prompt } = req.body;
    if (!prompt) {
      return res.status(400).json({ error: "Prompt is required" });
    }

    console.log(`[AI Widget Builder] Request received: "${prompt}"`);

    // Call Gemini to generate plugin code
    const result = await aiCore.generatePluginCode(prompt);
    if (!result.success) {
      return res.status(500).json({ error: result.error });
    }

    const { pluginId, code } = result;

    // Write file to plugins directory
    const pluginFilePath = path.join(__dirname, 'plugins', `${pluginId}.js`);
    fs.writeFileSync(pluginFilePath, code, 'utf8');
    console.log(`[AI Widget Builder] Successfully saved generated plugin to ${pluginFilePath}`);

    // Dynamic hot reload of all plugins!
    loadPlugins();

    // Verify it loaded successfully
    if (!PLUGINS[pluginId]) {
      return res.status(500).json({ error: "Plugin was written but failed to compile and load dynamically." });
    }

    // Invalidate the cache for all devices so they show up
    config.devices.forEach(d => {
      delete imageCache[d.id];
    });

    res.json({
      success: true,
      message: `Widget '${PLUGINS[pluginId].name}' (${pluginId}) generated and registered successfully!`,
      pluginId: pluginId,
      plugin: {
        id: pluginId,
        name: PLUGINS[pluginId].name,
        description: PLUGINS[pluginId].description
      }
    });
  } catch (err) {
    console.error("[AI Widget Builder] Endpoint error:", err);
    res.status(500).json({ error: err.message });
  }
});

// AI Widget Refiner endpoint
app.post('/api/ai/refine', async (req, res) => {
  try {
    const { pluginId, prompt } = req.body;
    if (!pluginId || !prompt) {
      return res.status(400).json({ error: "Plugin ID and prompt are required" });
    }

    console.log(`[AI Widget Refiner] Request received for plugin '${pluginId}': "${prompt}"`);

    // Verify file exists
    const pluginFilePath = path.join(__dirname, 'plugins', `${pluginId}.js`);
    if (!fs.existsSync(pluginFilePath)) {
      return res.status(404).json({ error: `Plugin file not found at: ${pluginFilePath}` });
    }

    // Read current code
    const existingCode = fs.readFileSync(pluginFilePath, 'utf8');

    // Call Gemini to refine code
    const result = await aiCore.refinePluginCode(pluginId, existingCode, prompt);
    if (!result.success) {
      return res.status(500).json({ error: result.error });
    }

    const { code } = result;

    // Write refined code back
    fs.writeFileSync(pluginFilePath, code, 'utf8');
    console.log(`[AI Widget Refiner] Successfully saved refined plugin to ${pluginFilePath}`);

    // Dynamic hot reload of all plugins!
    loadPlugins();

    // Verify it compiled successfully
    if (!PLUGINS[pluginId]) {
      return res.status(500).json({ error: "Plugin was written but failed to compile and load dynamically after refinement." });
    }

    // Invalidate the cache for all devices so they show up
    config.devices.forEach(d => {
      delete imageCache[d.id];
    });

    res.json({
      success: true,
      message: `Widget '${PLUGINS[pluginId].name}' (${pluginId}) refined and updated successfully!`,
      pluginId: pluginId,
      plugin: {
        id: pluginId,
        name: PLUGINS[pluginId].name,
        description: PLUGINS[pluginId].description
      }
    });
  } catch (err) {
    console.error("[AI Widget Refiner] Endpoint error:", err);
    res.status(500).json({ error: err.message });
  }
});

// Get host Raspberry Pi system metrics
app.get('/api/system-stats', async (req, res) => {
  try {
    const stats = await PLUGINS.system.fetchData({});
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: "Failed to gather system statistics" });
  }
});

let ollamaPullState = {
  active: false,
  model: null,
  status: 'idle',
  percent: 0,
  error: null
};

// GET Live Google Gemini Available Models List
app.get('/api/ai/gemini/models', async (req, res) => {
  try {
    const dotenv = require('dotenv');
    let geminiKey = process.env.GEMINI_API_KEY;
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
      const parsed = dotenv.parse(fs.readFileSync(envPath));
      if (parsed.GEMINI_API_KEY) geminiKey = parsed.GEMINI_API_KEY;
    }

    if (!geminiKey || geminiKey === 'your_gemini_api_key_here') {
      return res.json({
        available: false,
        error: 'GEMINI_API_KEY is not configured',
        models: [
          { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
          { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
          { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite' },
          { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' }
        ]
      });
    }

    // Temporarily bypass certificate verification for local SSL environment issues if encountered
    const oldTlsSetting = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

    try {
      const apiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiKey}`);
      if (oldTlsSetting !== undefined) process.env.NODE_TLS_REJECT_UNAUTHORIZED = oldTlsSetting;
      else delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;

      if (!apiRes.ok) {
        throw new Error(`Google API returned status ${apiRes.status}`);
      }

      const data = await apiRes.json();
      const rawModels = data.models || [];
      const models = rawModels
        .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => {
          const id = m.name.replace(/^models\//, '');
          return {
            id: id,
            name: m.displayName || id,
            description: m.description || ''
          };
        });

      res.json({ available: true, models });
    } catch (fetchErr) {
      if (oldTlsSetting !== undefined) process.env.NODE_TLS_REJECT_UNAUTHORIZED = oldTlsSetting;
      else delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      throw fetchErr;
    }
  } catch (err) {
    console.error('[Gemini Models API] Error listing models:', err.message);
    res.json({
      available: false,
      error: err.message,
      models: [
        { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro (Fallback)' },
        { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash (Fallback)' },
        { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite (Fallback)' },
        { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash (Fallback)' }
      ]
    });
  }
});

// GET AI Configuration and Environment Variables (Masked)
app.get('/api/ai/env', (req, res) => {
  try {
    const dotenv = require('dotenv');
    let envVars = {};
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
      envVars = dotenv.parse(fs.readFileSync(envPath));
    }

    const geminiKey = envVars.GEMINI_API_KEY || '';
    const groqKey = envVars.GROQ_API_KEY || '';

    // Simple helper to mask credentials
    const maskKey = (key) => {
      if (!key) return '';
      if (key.length <= 10) return '••••••••';
      return `${key.substring(0, 6)}••••••••${key.substring(key.length - 4)}`;
    };

    res.json({
      geminiKey: maskKey(geminiKey),
      hasGeminiKey: !!geminiKey,
      groqKey: maskKey(groqKey),
      hasGroqKey: !!groqKey,
      widgetBuilderProvider: envVars.WIDGET_BUILDER_AI_PROVIDER || 'gemini',
      dynamicWidgetsProvider: envVars.DYNAMIC_WIDGETS_AI_PROVIDER || 'gemini',
      widgetBuilderGeminiModel: envVars.WIDGET_BUILDER_GEMINI_MODEL || 'gemini-2.5-pro',
      dynamicWidgetsGeminiModel: envVars.DYNAMIC_WIDGETS_GEMINI_MODEL || 'gemini-2.5-flash-lite',
      widgetBuilderEngine: aiCore.getWidgetBuilderEngine(),
      dynamicWidgetsEngine: aiCore.getDynamicWidgetsEngine(),
      ollamaHost: envVars.OLLAMA_HOST || 'http://127.0.0.1:11434',
      ollamaModel: envVars.OLLAMA_MODEL || 'llama3.2:1b'
    });
  } catch (err) {
    console.error("[AI Env Config] Error getting env variables:", err);
    res.status(500).json({ error: "Failed to read environment configurations" });
  }
});

// POST AI Configuration and Environment Variables
app.post('/api/ai/env', (req, res) => {
  try {
    const { geminiKey, groqKey, widgetBuilderProvider, dynamicWidgetsProvider, widgetBuilderGeminiModel, dynamicWidgetsGeminiModel, ollamaHost, ollamaModel } = req.body;
    const dotenv = require('dotenv');
    const envPath = path.join(__dirname, '.env');
    
    let currentEnv = {};
    if (fs.existsSync(envPath)) {
      currentEnv = dotenv.parse(fs.readFileSync(envPath));
    }

    // Capture and validate incoming credentials
    let finalGeminiKey = geminiKey;
    if (geminiKey.includes('•••')) {
      finalGeminiKey = currentEnv.GEMINI_API_KEY || ''; // preserve existing
    }
    
    let finalGroqKey = groqKey;
    if (groqKey.includes('•••')) {
      finalGroqKey = currentEnv.GROQ_API_KEY || ''; // preserve existing
    }

    // Merge changes
    const updatedEnv = {
      ...currentEnv,
      GEMINI_API_KEY: finalGeminiKey,
      GROQ_API_KEY: finalGroqKey,
      WIDGET_BUILDER_AI_PROVIDER: widgetBuilderProvider || 'gemini',
      DYNAMIC_WIDGETS_AI_PROVIDER: dynamicWidgetsProvider || 'gemini',
      WIDGET_BUILDER_GEMINI_MODEL: widgetBuilderGeminiModel || 'gemini-2.5-pro',
      DYNAMIC_WIDGETS_GEMINI_MODEL: dynamicWidgetsGeminiModel || 'gemini-2.5-flash-lite',
      OLLAMA_HOST: ollamaHost || 'http://127.0.0.1:11434',
      OLLAMA_MODEL: ollamaModel || 'llama3.2:1b'
    };

    // Construct .env file string
    let envContent = '';
    for (const [key, val] of Object.entries(updatedEnv)) {
      envContent += `${key}=${val}\n`;
    }

    fs.writeFileSync(envPath, envContent, 'utf8');
    console.log("[AI Env Config] Environmental variables updated. Initiating memory hot-reload...");

    // Trigger AI Config reload dynamically in server memory!
    const reloadSuccess = aiCore.reloadAiConfig();

    if (reloadSuccess) {
      res.json({ success: true, message: "AI Engine configurations updated and hot-reloaded successfully!" });
    } else {
      res.status(500).json({ error: "Configuration saved to disk, but failed to hot-reload in-memory generative clients." });
    }
  } catch (err) {
    console.error("[AI Env Config] Error writing env variables:", err);
    res.status(500).json({ error: `Save failed: ${err.message}` });
  }
});

// GET Local Ollama Status & Downloaded Models
app.get('/api/ai/ollama/status', async (req, res) => {
  try {
    const ollamaHost = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
    
    // Asynchronously ping Ollama tags API
    const response = await fetch(`${ollamaHost}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) {
      throw new Error(`Ollama returned HTTP status ${response.status}`);
    }
    
    const data = await response.json();
    const models = (data.models || []).map(m => {
      // Human-readable size converter (GB)
      const sizeGB = m.size ? `${(m.size / (1024 * 1024 * 1024)).toFixed(2)} GB` : 'Unknown size';
      return {
        name: m.name,
        size: sizeGB,
        parameter_size: m.details ? m.details.parameter_size : 'Unknown',
        quantization_level: m.details ? m.details.quantization_level : 'Unknown'
      };
    });
    
    res.json({
      online: true,
      host: ollamaHost,
      models: models
    });
  } catch (err) {
    res.json({
      online: false,
      host: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
      error: `Local Ollama instance unreachable: ${err.message}`
    });
  }
});

// POST Pull New Local Ollama Model (Background stream reader)
app.post('/api/ai/ollama/pull', async (req, res) => {
  try {
    const { model } = req.body;
    if (!model) {
      return res.status(400).json({ error: "Model name is required" });
    }
    
    const ollamaHost = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
    
    // Check if a download is already in progress
    if (ollamaPullState.active && ollamaPullState.status !== 'completed' && ollamaPullState.status !== 'failed') {
      return res.status(400).json({ error: `Model pull in progress: actively downloading ${ollamaPullState.model}` });
    }
    
    // Spawn background task asynchronously to pull model and parse progress
    ollamaPullState = {
      active: true,
      model: model,
      status: 'connecting',
      percent: 0,
      error: null
    };
    
    // Asynchronous background trigger
    (async () => {
      try {
        console.log(`[Ollama Admin] Triggering background pull for: "${model}"`);
        const response = await fetch(`${ollamaHost}/api/pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: model, stream: true })
        });
        
        if (!response.ok) {
          throw new Error(`HTTP pull request failed with code ${response.status}`);
        }
        
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          
          const chunk = decoder.decode(value, { stream: true });
          const lines = chunk.split('\n');
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const parsed = JSON.parse(line);
              if (parsed.error) {
                throw new Error(parsed.error);
              }
              ollamaPullState.status = parsed.status || 'downloading';
              if (parsed.total && parsed.completed) {
                ollamaPullState.percent = Math.round((parsed.completed / parsed.total) * 100);
              }
            } catch (errLine) {
              // Ignore line parsing error for broken chunks
            }
          }
        }
        
        ollamaPullState.status = 'completed';
        ollamaPullState.percent = 100;
        console.log(`[Ollama Admin] Background pull successfully completed for: "${model}"`);
      } catch (errPull) {
        console.error(`[Ollama Admin] Background pull failed for: "${model}":`, errPull.message);
        ollamaPullState.status = 'failed';
        ollamaPullState.error = errPull.message;
      }
    })();
    
    res.json({ success: true, message: `Model download for '${model}' started asynchronously in the background.` });
  } catch (err) {
    console.error("[Ollama Admin] Pull endpoint error:", err);
    res.status(500).json({ error: err.message });
  }
});

// GET Active Ollama Pull Status (Polling endpoint)
app.get('/api/ai/ollama/pull-status', (req, res) => {
  res.json(ollamaPullState);
});

// Get global settings and devices
app.get('/api/settings', (req, res) => {
  if (config && Array.isArray(config.devices)) {
    config.devices.forEach(populateWidgetStats);
  }
  res.json({
    ...config,
    aiEngines: {
      widgetBuilder: aiCore.getWidgetBuilderEngine(),
      dynamicWidgets: aiCore.getDynamicWidgetsEngine()
    }
  });
});

// Update global settings and devices
app.post('/api/settings', (req, res) => {
  try {
    const { devices, settings } = req.body;
    
    if (devices) {
      // Merge incoming devices with existing ones to avoid deleting auto-registered devices
      devices.forEach(incomingDevice => {
        let existingDevice = config.devices.find(d => d.id === incomingDevice.id);
        if (existingDevice) {
          // Update properties of the existing device
          Object.assign(existingDevice, incomingDevice);
        } else {
          // Add new device
          config.devices.push(incomingDevice);
        }
      });
    }
    
    if (settings) {
      config.settings = settings;
      clearAllJsonCache();
    }
    
    // Invalidate ALL device image caches on settings change
    config.devices.forEach(d => {
      delete imageCache[d.id];
    });
    
    saveConfig();
    res.json({ success: true, message: "Settings saved successfully!" });
  } catch (err) {
    console.error("Error saving settings:", err);
    res.status(500).json({ error: "Failed to update configuration settings" });
  }
});

// Direct PNG Display URL - polls & serves PNG directly
app.get('/api/display/image.png', async (req, res) => {
  try {
    const deviceId = req.query.device || (config.devices[0] ? config.devices[0].id : 'default_screen');
    const force = req.query.force === 'true';
    
    const device = getOrCreateDevice(deviceId, req);
    recordDeviceConnection(device, req);

    // Handle manual next/prev button actions
    const action = req.query.action;
    if (action && device.activePlugins && device.activePlugins.length > 1) {
      const activePlugins = device.activePlugins.filter(pId => PLUGINS[pId]);
      if (activePlugins.length > 1) {
        const len = activePlugins.length;
        const currentIndex = parseInt(device.currentPluginIndex) || 0;
        if (action === 'prev') {
          device.currentPluginIndex = (currentIndex - 2 + len) % len;
          console.log(`[Buttons] Button Action 'prev': Changed plugin index from ${currentIndex} to ${device.currentPluginIndex}`);
        } else if (action === 'next') {
          console.log(`[Buttons] Button Action 'next': Keeping plugin index at ${device.currentPluginIndex} to render it`);
        }
        saveConfig();
      }
    }

    const advanceIndex = req.query.advance === 'true';
    const data = await fetchDeviceDisplayData(device, force, advanceIndex);
    
    const cached = imageCache[device.id];
    const sleepStatus = checkDeviceSleepStatus(device);
    const activeRate = (cached && cached.refreshRate && cached.data && cached.data.imageId !== 'sleep_screen') ? cached.refreshRate : (device.refreshRate || 1800);
    const sleepInterval = sleepStatus.isSleeping ? sleepStatus.remainingSecs : resolveDeepSleepInterval(device, activeRate);

    const activePluginsList = (device.activePlugins || []).filter(pId => PLUGINS[pId]);
    const totalImages = activePluginsList.length;
    const renderedIndex = totalImages > 0 ? (parseInt(device.currentPluginIndex) || 0) : 0;
    const crypto = require('crypto');
    const signature = crypto.createHash('md5')
      .update(activePluginsList.join(',') + '_' + JSON.stringify(config.settings) + '_' + (device.cacheBuster || '') + '_' + (cached ? cached.timestamp : Date.now()).toString())
      .digest('hex');

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('X-Refresh-Rate', sleepInterval.toString());
    res.setHeader('X-Trmnl-Deep-Sleep', sleepInterval.toString());
    res.setHeader('X-Carousel-Signature', data.carouselSignature || signature);
    res.setHeader('X-Image-ID', data.imageId || (activePluginsList[renderedIndex] || 'default'));
    res.setHeader('X-Image-Index', (data.imageIndex !== undefined ? data.imageIndex : renderedIndex).toString());
    res.setHeader('X-Total-Images', (data.totalImages !== undefined ? data.totalImages : totalImages).toString());
    
    // Add all potential temperature-profile header variants
    res.setHeader('X-Temperature-Profile', '1');
    res.setHeader('X-Temp-Profile', '1');
    res.setHeader('X-Trmnl-Temperature-Profile', '1');
    res.setHeader('X-Trmnl-Temp-Profile', '1');
    res.setHeader('temperature-profile', '1');
    res.setHeader('temp-profile', '1');
    
    const deliveredPlugin = data.imageId;
    if (deliveredPlugin && deliveredPlugin !== 'sleep_screen' && deliveredPlugin !== 'default') {
      updateWidgetStat(device.id, deliveredPlugin, 'lastDelivered');
    }

    res.send(data.png);
  } catch (err) {
    console.error(err);
    res.status(500).send("Render engine error");
  }
});

app.get('/api/display/image.bmp', async (req, res) => {
  try {
    const deviceId = req.query.device || (config.devices[0] ? config.devices[0].id : 'default_screen');
    const force = req.query.force === 'true';
    
    const device = getOrCreateDevice(deviceId, req);
    recordDeviceConnection(device, req);

    // Handle manual next/prev button actions
    const action = req.query.action;
    if (action && device.activePlugins && device.activePlugins.length > 1) {
      const activePlugins = device.activePlugins.filter(pId => PLUGINS[pId]);
      if (activePlugins.length > 1) {
        const len = activePlugins.length;
        const currentIndex = parseInt(device.currentPluginIndex) || 0;
        if (action === 'prev') {
          device.currentPluginIndex = (currentIndex - 2 + len) % len;
          console.log(`[Buttons] Button Action 'prev': Changed plugin index from ${currentIndex} to ${device.currentPluginIndex}`);
        } else if (action === 'next') {
          console.log(`[Buttons] Button Action 'next': Keeping plugin index at ${device.currentPluginIndex} to render it`);
        }
        saveConfig();
      }
    }

    const advanceIndex = req.query.advance === 'true';
    const data = await fetchDeviceDisplayData(device, force, advanceIndex);
    
    const cached = imageCache[device.id];
    const sleepStatus = checkDeviceSleepStatus(device);
    const activeRate = (cached && cached.refreshRate && cached.data && cached.data.imageId !== 'sleep_screen') ? cached.refreshRate : (device.refreshRate || 1800);
    const sleepInterval = sleepStatus.isSleeping ? sleepStatus.remainingSecs : resolveDeepSleepInterval(device, activeRate);

    const activePluginsList = (device.activePlugins || []).filter(pId => PLUGINS[pId]);
    const totalImages = activePluginsList.length;
    const renderedIndex = totalImages > 0 ? (parseInt(device.currentPluginIndex) || 0) : 0;
    const crypto = require('crypto');
    const signature = crypto.createHash('md5')
      .update(activePluginsList.join(',') + '_' + JSON.stringify(config.settings) + '_' + (device.cacheBuster || '') + '_' + (cached ? cached.timestamp : Date.now()).toString())
      .digest('hex');

    res.setHeader('Content-Type', 'image/bmp');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('X-Refresh-Rate', sleepInterval.toString());
    res.setHeader('X-Trmnl-Deep-Sleep', sleepInterval.toString());
    res.setHeader('X-Carousel-Signature', data.carouselSignature || signature);
    res.setHeader('X-Image-ID', data.imageId || (activePluginsList[renderedIndex] || 'default'));
    res.setHeader('X-Image-Index', (data.imageIndex !== undefined ? data.imageIndex : renderedIndex).toString());
    res.setHeader('X-Total-Images', (data.totalImages !== undefined ? data.totalImages : totalImages).toString());
    
    // Add all potential temperature-profile header variants
    res.setHeader('X-Temperature-Profile', '1');
    res.setHeader('X-Temp-Profile', '1');
    res.setHeader('X-Trmnl-Temperature-Profile', '1');
    res.setHeader('X-Trmnl-Temp-Profile', '1');
    res.setHeader('temperature-profile', '1');
    res.setHeader('temp-profile', '1');

    // Add compatibility headers
    res.setHeader('X-Maximum-Compatibility', '1');
    res.setHeader('X-Compatibility', '1');
    res.setHeader('X-Trmnl-Maximum-Compatibility', '1');
    
    const deliveredPluginBmp = data.imageId;
    if (deliveredPluginBmp && deliveredPluginBmp !== 'sleep_screen' && deliveredPluginBmp !== 'default') {
      updateWidgetStat(device.id, deliveredPluginBmp, 'lastDelivered');
    }

    res.send(data.bmp);
  } catch (err) {
    console.error(err);
    res.status(500).send("Render engine error");
  }
});

// Single widget preview PNG renderer
app.get('/api/display/preview-plugin.png', async (req, res) => {
  try {
    const pluginId = req.query.plugin;
    if (!pluginId || !PLUGINS[pluginId]) {
      return res.status(404).send("Plugin not found");
    }

    const width = parseInt(req.query.width) || 800;
    const height = parseInt(req.query.height) || 480;
    const ditherMode = req.query.dither || 'floyd-steinberg';

    // Clear JSON cache for this specific plugin under preview_temp to force fresh fetches
    const cacheFile = path.join(CACHE_DIR, `data_preview_temp_${pluginId}.json`);
    if (fs.existsSync(cacheFile)) {
      try {
        fs.unlinkSync(cacheFile);
      } catch (e) {
        console.error("Failed to clear preview cache:", e);
      }
    }

    const mockDevice = {
      id: 'preview_temp',
      name: 'Preview',
      width,
      height,
      activePlugins: [pluginId],
      layoutMode: 'rotation',
      currentPluginIndex: 0,
      ditherMode
    };

    const data = await renderDeviceImage(mockDevice, config.settings);

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.send(data.png);
  } catch (err) {
    console.error("Preview render engine error:", err);
    res.status(500).send("Preview render engine error");
  }
});

// Direct RAW 1-bit monochrome byte stream URL (for ESP32, UNO R4, and Python clients)
app.get('/api/display/raw', async (req, res) => {
  try {
    const deviceId = req.query.device || (config.devices[0] ? config.devices[0].id : 'default_screen');
    const force = req.query.force === 'true';
    console.log(`[DEBUG] GET /api/display/raw - deviceId: ${deviceId}, Query:`, req.query);

    const device = getOrCreateDevice(deviceId, req);
    recordDeviceConnection(device, req);

    if (req.query.dither) {
      device.ditherMode = req.query.dither;
    }

    // Handle manual next/prev button actions
    const action = req.query.action;
    if (action && device.activePlugins && device.activePlugins.length > 1) {
      const activePlugins = device.activePlugins.filter(pId => PLUGINS[pId]);
      if (activePlugins.length > 1) {
        const len = activePlugins.length;
        const currentIndex = parseInt(device.currentPluginIndex) || 0;
        if (action === 'prev') {
          device.currentPluginIndex = (currentIndex - 2 + len) % len;
          console.log(`[Buttons] Button Action 'prev': Changed plugin index from ${currentIndex} to ${device.currentPluginIndex}`);
        } else if (action === 'next') {
          console.log(`[Buttons] Button Action 'next': Keeping plugin index at ${device.currentPluginIndex} to render it`);
        }
        saveConfig();
      }
    }

    const data = await fetchDeviceDisplayData(device, force, true);

    const cached = imageCache[device.id];
    const sleepStatus = checkDeviceSleepStatus(device);
    const activeRate = (cached && cached.refreshRate && cached.data && cached.data.imageId !== 'sleep_screen') ? cached.refreshRate : (device.refreshRate || 1800);
    const sleepInterval = sleepStatus.isSleeping ? sleepStatus.remainingSecs : resolveDeepSleepInterval(device, activeRate);

    const activePluginsList = (device.activePlugins || []).filter(pId => PLUGINS[pId]);
    const totalImages = activePluginsList.length;
    const renderedIndex = totalImages > 0 ? (parseInt(device.currentPluginIndex) || 0) : 0;
    const crypto = require('crypto');
    const signature = crypto.createHash('md5')
      .update(activePluginsList.join(',') + '_' + JSON.stringify(config.settings) + '_' + (device.cacheBuster || '') + '_' + (cached ? cached.timestamp : Date.now()).toString())
      .digest('hex');

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('X-Refresh-Rate', sleepInterval.toString());
    res.setHeader('X-Trmnl-Deep-Sleep', sleepInterval.toString());
    res.setHeader('X-Carousel-Signature', data.carouselSignature || signature);
    res.setHeader('X-Image-ID', data.imageId || (activePluginsList[renderedIndex] || 'default'));
    res.setHeader('X-Image-Index', (data.imageIndex !== undefined ? data.imageIndex : renderedIndex).toString());
    res.setHeader('X-Total-Images', (data.totalImages !== undefined ? data.totalImages : totalImages).toString());
    
    const deliveredPluginRaw = data.imageId;
    if (deliveredPluginRaw && deliveredPluginRaw !== 'sleep_screen' && deliveredPluginRaw !== 'default') {
      updateWidgetStat(device.id, deliveredPluginRaw, 'lastDelivered');
    }

    res.send(data.raw);
  } catch (err) {
    console.error(err);
    res.status(500).send("Render engine error");
  }
});

// TRMNL Official BYOS Protocol endpoint (expected by TRMNL firmware)
app.all('/api/display', async (req, res) => {
  try {
    // TRMNL hardware passes Access-Token and ID in headers
    // But since this is a private network, we fall back to auto-registration
    const mac = req.headers['id'] || req.headers['x-device-id'] || req.body?.device_id || req.query.device || (config.devices[0] ? config.devices[0].id : 'default_screen');
    const device = getOrCreateDevice(mac, req);
    recordDeviceConnection(device, req);
    
    // Trigger render to keep files up to date
    await fetchDeviceDisplayData(device, false, true);

    const isLocalHost = req.headers.host && (
      req.headers.host.includes(':5000') ||
      req.headers.host.includes('192.168.') ||
      req.headers.host.includes('10.') ||
      req.headers.host.includes('172.') ||
      req.headers.host.includes('.local') ||
      req.headers.host.includes('localhost') ||
      req.headers.host.includes('127.0.0.1')
    );
    const protocol = isLocalHost ? 'http' : (req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http');
    const serverIp = req.headers.host;
    
    const ditherMode = device.ditherMode || 'floyd-steinberg';
    const is4Gray = ditherMode === '4gray' || ditherMode === '4-gray';
    const ext = is4Gray ? 'png' : 'bmp';

    const imageUrl = `${protocol}://${serverIp}/api/display/image.${ext}?device=${device.id}`;

    const cached = imageCache[device.id];
    const sleepStatus = checkDeviceSleepStatus(device);
    const activeRate = (cached && cached.refreshRate && cached.data && cached.data.imageId !== 'sleep_screen') ? cached.refreshRate : (device.refreshRate || 1800);
    const sleepInterval = sleepStatus.isSleeping ? sleepStatus.remainingSecs : resolveDeepSleepInterval(device, activeRate);

    res.setHeader('X-Trmnl-Deep-Sleep', sleepInterval.toString());
    
    // Add all potential temperature-profile header variants
    res.setHeader('X-Temperature-Profile', is4Gray ? '0' : '1');
    res.setHeader('X-Temp-Profile', is4Gray ? '0' : '1');
    res.setHeader('X-Trmnl-Temperature-Profile', is4Gray ? '0' : '1');
    res.setHeader('X-Trmnl-Temp-Profile', is4Gray ? '0' : '1');
    res.setHeader('temperature-profile', is4Gray ? '0' : '1');
    res.setHeader('temp-profile', is4Gray ? '0' : '1');

    // Add compatibility headers
    res.setHeader('X-Maximum-Compatibility', is4Gray ? '0' : '1');
    res.setHeader('X-Compatibility', is4Gray ? '0' : '1');
    res.setHeader('X-Trmnl-Maximum-Compatibility', is4Gray ? '0' : '1');

    // Return official TRMNL BYOS response format
    res.json({
      status: 0, // Return standard success status inside JSON body (0 = success in TRMNL BYOS)
      image_url: imageUrl,
      filename: `screen-${device.id}-${Math.floor(Date.now() / 1000)}.${ext}`, // Standard BYOS field name
      image_name: `screen-${device.id}-${Math.floor(Date.now() / 1000)}.${ext}`, // Backwards compatibility field
      update_firmware: false,
      firmware_url: null,
      refresh_rate: parseInt(sleepInterval) || 1800, // Return standard integer refresh rate
      reset_firmware: false,
      // Return all key variations to ensure compatibility
      temp_profile: is4Gray ? 0 : 1,
      temperature_profile: is4Gray ? 0 : 1,
      "temperature-profile": is4Gray ? 0 : 1,
      temperatureProfile: is4Gray ? 0 : 1,
      tempProfile: is4Gray ? 0 : 1,
      
      // Maximum Compatibility flags to force refresh mode 1
      maximum_compatibility: is4Gray ? false : true,
      compatibility: is4Gray ? false : true,
      compatible: is4Gray ? false : true,
      maximumCompatibility: is4Gray ? false : true,
      "maximum-compatibility": is4Gray ? false : true
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ status: 500, error: "Setup failed" });
  }
});

// TRMNL Setup Endpoint (supports both GET and POST for official TRMNL BYOS hardware registration)
app.all('/api/setup', (req, res) => {
  try {
    const mac = req.headers['id'] || req.query.device || (config.devices[0] ? config.devices[0].id : 'default_screen');
    console.log(`[TRMNL Setup] Device ${mac} initiated setup via ${req.method}.`);
    
    // Auto-Register or get existing device in E-Ink configuration
    const device = getOrCreateDevice(mac, req);
    recordDeviceConnection(device, req);
    
    // Generate friendly ID from the MAC/Device ID
    const friendlyId = mac.replace(/:/g, '').slice(-6).toUpperCase();
    
    // Construct the immediate setup/rendering image URL
    const isLocalHost = req.headers.host && (
      req.headers.host.includes(':5000') ||
      req.headers.host.includes('192.168.') ||
      req.headers.host.includes('10.') ||
      req.headers.host.includes('172.') ||
      req.headers.host.includes('.local') ||
      req.headers.host.includes('localhost') ||
      req.headers.host.includes('127.0.0.1')
    );
    const protocol = isLocalHost ? 'http' : (req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http');
    const serverIp = req.headers.host;

    const ditherMode = device.ditherMode || 'floyd-steinberg';
    const is4Gray = ditherMode === '4gray' || ditherMode === '4-gray';
    const ext = is4Gray ? 'png' : 'bmp';
    const filename = `setup-${device.id}.${ext}`;
    const imageUrl = `${protocol}://${serverIp}/api/display/image.${ext}?device=${device.id}`;
    
    // Return official TRMNL BYOS registration response format
    res.json({
      status: 200,
      setup: false,
      api_key: device.id,
      friendly_id: friendlyId,
      image_url: imageUrl,
      filename: filename,
      message: "Welcome to InkFlow E-Ink Server!"
    });
  } catch (err) {
    console.error("[TRMNL Setup] Error in registration handler:", err);
    res.status(500).json({ status: 500, error: "Setup failed" });
  }
});

// TRMNL Log Endpoint
app.post('/api/log', (req, res) => {
  const mac = req.headers['id'] || 'unknown';
  console.log(`[Device Log][${mac}]:`, JSON.stringify(req.body));
  res.json({ status: 0 });
});

// Serve client scripts and modules to standalone displays for zero-friction provisioning
const serveClientFile = (fileName) => {
  return (req, res) => {
    const filePath = path.join(__dirname, 'client', fileName);
    if (fs.existsSync(filePath)) {
      res.sendFile(filePath);
    } else {
      res.status(404).send(`${fileName} not found on server. Ensure the client/ folder is checked out.`);
    }
  };
};

app.get('/client.py', serveClientFile('client.py'));
app.get('/drivers.py', serveClientFile('drivers.py'));
app.get('/portal.py', serveClientFile('portal.py'));
app.get('/graphics.py', serveClientFile('graphics.py'));
app.get('/cache_manager.py', serveClientFile('cache_manager.py'));
app.get('/config.py', serveClientFile('config.py'));
app.get('/setup_client.sh', serveClientFile('setup_client.sh'));
app.get('/inkflow-client.sh', serveClientFile('inkflow-client.sh'));

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '1.0.0',
    uptime: process.uptime(),
    devicesCount: (config.devices || []).length
  });
});

// Home Assistant / Notification Message Endpoint
app.post('/api/message', async (req, res) => {
  try {
    const { deviceId, title, message, items } = req.body;
    if (!config.settings) config.settings = {};
    if (!config.settings.notes) config.settings.notes = {};
    if (title) config.settings.notes.title = title;
    if (message) config.settings.notes.items = message;
    if (items) config.settings.notes.items = Array.isArray(items) ? items.join('\n') : items;
    saveConfig();
    clearAllJsonCache();

    if (deviceId) {
      const device = config.devices.find(d => d.id === deviceId);
      if (device) {
        delete imageCache[device.id];
        await fetchDeviceDisplayData(device, true, false);
      }
    } else {
      (config.devices || []).forEach(d => delete imageCache[d.id]);
    }
    res.json({ success: true, message: "Message updated and screen refreshed!" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Force manual refresh endpoint (called from control panel)
app.post('/api/display/refresh', async (req, res) => {
  try {
    const { deviceId } = req.body;
    if (!deviceId) return res.status(400).json({ error: "Device ID required" });

    if (deviceId.toLowerCase() === 'default_screen') {
      return res.status(400).json({ error: "Cannot refresh the default setup screen" });
    }

    const device = config.devices.find(d => d.id === deviceId);
    if (!device) return res.status(404).json({ error: "Device not found" });

    // Update cache buster to invalidate client-side cache
    device.cacheBuster = Date.now().toString();
    saveConfig();

    const data = await fetchDeviceDisplayData(device, true, false);
    res.json({ success: true, message: "Screen compiled and dithered successfully!" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Flush client cache endpoint (called from control panel)
app.post('/api/display/flush-cache', async (req, res) => {
  try {
    const { deviceId } = req.body;
    if (!deviceId) return res.status(400).json({ error: "Device ID required" });

    if (deviceId.toLowerCase() === 'default_screen') {
      return res.status(400).json({ error: "Cannot flush cache for the default setup screen" });
    }

    const device = config.devices.find(d => d.id === deviceId);
    if (!device) return res.status(404).json({ error: "Device not found" });

    // Update cache buster to invalidate client-side cache
    device.cacheBuster = Date.now().toString();
    saveConfig();

    // Re-compile server-side cached image immediately with the new signature
    await fetchDeviceDisplayData(device, true, false);

    res.json({ success: true, message: "Device cache invalidated successfully!" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete device manual trigger
app.post('/api/display/delete', (req, res) => {
  try {
    const { deviceId } = req.body;
    if (!deviceId) return res.status(400).json({ error: "Device ID required" });

    if (deviceId.toLowerCase() === 'default_screen') {
      return res.status(400).json({ error: "The default screen is protected and cannot be deleted" });
    }

    const idx = config.devices.findIndex(d => d.id === deviceId);
    if (idx === -1) return res.status(404).json({ error: "Device not found" });

    config.devices.splice(idx, 1);
    delete imageCache[deviceId];
    saveConfig();
    console.log(`[Device Management] Deleted device: ${deviceId}`);
    res.json({ success: true, message: `Device '${deviceId}' deleted successfully` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Automatically prunes devices that have not been seen for a configured threshold of days
 */
const cleanupStaleDevices = () => {
  try {
    const cleanupSettings = (config.settings && config.settings.deviceCleanup) || { enabled: false, maxOfflineDays: 7 };
    if (!cleanupSettings.enabled) return;

    const maxDays = parseInt(cleanupSettings.maxOfflineDays) || 7;
    const thresholdMs = maxDays * 24 * 60 * 60 * 1000;
    const now = Date.now();
    
    const initialCount = config.devices.length;
    
    // Filter out devices where lastSeen is older than threshold
    // Keep 'default_screen' as a safety safeguard!
    config.devices = config.devices.filter(device => {
      if (device.id.toLowerCase() === 'default_screen') return true;
      if (!device.lastSeen) return true; // keep if never seen yet
      
      const lastSeenMs = new Date(device.lastSeen).getTime();
      const offlineDuration = now - lastSeenMs;
      
      const shouldKeep = offlineDuration < thresholdMs;
      if (!shouldKeep) {
        delete imageCache[device.id];
        console.log(`[Auto-Cleanup] Pruned stale device: ${device.id} (Offline for ${Math.round(offlineDuration / (3600 * 1000 * 24))} days)`);
      }
      return shouldKeep;
    });

    if (config.devices.length !== initialCount) {
      saveConfig();
    }
  } catch (err) {
    console.error("[Auto-Cleanup] Error pruning stale devices:", err);
  }
};

// Run stale device cleanup checks on startup
cleanupStaleDevices();

// Run stale device cleanup checks every 12 hours
setInterval(cleanupStaleDevices, 12 * 60 * 60 * 1000);

// Start Server
app.listen(PORT, HOST, () => {
  console.log(`====================================================`);
  console.log(`   🚀 InkFlow E-Ink Server Running! 🚀`);
  console.log(`   Local Address: http://localhost:${PORT}`);
  console.log(`   Host Network:  http://${HOST}:${PORT}`);
  console.log(`====================================================`);
});
