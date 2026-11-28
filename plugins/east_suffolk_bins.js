// east_suffolk_bins.js - East Suffolk Council Bin Collection Dates Plugin (Cloud 9 Mobile API)
const { fetchJson } = require('../http_util');

const CLOUD9_API_BASE = 'https://apps.cloud9technologies.com/eastsuffolk/citizenmobile/mobileapi';
const CLOUD9_HEADERS = {
  'Authorization': 'Basic Y2xvdWQ5OmlkQmNWNGJvcjU=',
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'x-api-version': '2'
};

// Helper to escape XML special characters
const escapeXml = (unsafe) => {
  if (!unsafe) return "";
  return unsafe.toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
};

function cloud9Request(path) {
  return fetchJson(`${CLOUD9_API_BASE}${path}`, {
    method: 'GET',
    headers: CLOUD9_HEADERS,
    timeout: 15000
  });
}

// Parse YYYY-MM-DD as local midnight to avoid UTC timezone day-shift issues
function parseLocalDate(dateStr) {
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length === 3 && !parts.some(Number.isNaN)) {
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  const d = new Date(dateStr);
  d.setHours(0, 0, 0, 0);
  return d;
}

// Extract YYYY-MM-DD string from ISO or UK date strings
function extractIsoDate(value) {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  const isoMatch = trimmed.match(/(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const ukMatch = trimmed.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
  if (ukMatch) return `${ukMatch[3]}-${ukMatch[2]}-${ukMatch[1]}`;
  return null;
}

// Resolve a property UPRN using Cloud 9's postcode address lookup
async function lookupUprnByPostcode(postcode, addressFilter) {
  const cleanPostcode = postcode.trim().toUpperCase();
  const data = await cloud9Request(`/addresses?postcode=${encodeURIComponent(cleanPostcode)}`);
  const addresses = Array.isArray(data && data.addresses) ? data.addresses : [];

  if (addresses.length === 0) {
    throw new Error(`No addresses found for postcode "${cleanPostcode}"`);
  }

  const filter = (addressFilter || '').trim().toLowerCase();
  if (!filter) {
    return {
      uprn: String(addresses[0].uprn),
      address: addresses[0].fullAddress || addresses[0].addressLine1 || cleanPostcode
    };
  }

  // Prefer exact house number/word token match, then substring match
  const escaped = filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRegex = new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`, 'i');

  const match =
    addresses.find(a => wordRegex.test(`${a.addressLine1 || ''} ${a.addressLine2 || ''} ${a.fullAddress || ''}`)) ||
    addresses.find(a => `${a.addressLine1 || ''} ${a.addressLine2 || ''} ${a.fullAddress || ''}`.toLowerCase().includes(filter));

  if (!match || !match.uprn) {
    throw new Error(`No address matching "${addressFilter}" found in postcode "${cleanPostcode}"`);
  }

  return {
    uprn: String(match.uprn),
    address: match.fullAddress || match.addressLine1 || cleanPostcode
  };
}

// Map collection descriptions to clean types and colors
const parseBinType = (rawType) => {
  // Strip emojis
  let clean = rawType.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1F1E6}-\u{1F1FF}\u{1F191}-\u{1F251}\u{1F004}\u{1F0CF}\u{1F170}-\u{1F171}\u{1F17E}-\u{1F17F}\u{1F18E}\u{3030}\u{2B50}\u{2B55}\u{2934}-\u{2935}\u{2B05}-\u{2B07}\u{2190}-\u{21FF}]/gu, '').trim();
  
  let parts = clean.split(' - ');
  let name = parts[0].trim();
  let container = parts[1] ? parts[1].trim() : '';
  
  name = name.replace(/\s+/g, ' ');
  
  let color = 'grey';
  let shortName = name;
  
  const lowerName = name.toLowerCase();
  if (lowerName.includes('general waste') || lowerName.includes('refuse') || lowerName.includes('rubbish') || lowerName.includes('residual')) {
    color = 'grey';
    shortName = 'General Waste';
  } else if (lowerName.includes('container recycling') || (lowerName.includes('recycling') && !lowerName.includes('paper'))) {
    color = 'blue';
    shortName = 'Recycling';
  } else if (lowerName.includes('paper and cardboard') || lowerName.includes('paper') || lowerName.includes('cardboard')) {
    color = 'green';
    shortName = 'Paper & Card';
  } else if (lowerName.includes('food waste') || lowerName.includes('food')) {
    color = 'food';
    shortName = 'Food Waste';
  } else if (lowerName.includes('garden waste') || lowerName.includes('garden')) {
    color = 'garden';
    shortName = 'Garden Waste';
  }
  
  const defaultContainer = color === 'food' ? 'Outdoor Caddy' : 'Standard Bin';
  return {
    fullName: name,
    shortName,
    container: container ? container.replace(/ - standard bin| - outdoor caddy/gi, '').trim() : defaultContainer,
    color
  };
};

// Generate realistic future collection dates for mock display matching East Suffolk weekly schedule
const getMockCollections = () => {
  const collections = [];
  const today = new Date();
  
  // Find next Thursday
  const nextThursday = new Date(today);
  const dayOffset = (4 - today.getDay() + 7) % 7 || 7;
  nextThursday.setDate(today.getDate() + dayOffset);
  
  // Generate 4 weeks matching the screenshot structure
  const mockWeeks = [
    {
      bins: [
        { shortName: 'General Waste', container: 'Standard Bin', color: 'grey' },
        { shortName: 'Food Waste', container: 'Outdoor Caddy', color: 'food' }
      ]
    },
    {
      bins: [
        { shortName: 'Recycling', container: 'Standard Bin', color: 'blue' },
        { shortName: 'Garden Waste', container: 'Standard Bin', color: 'garden' },
        { shortName: 'Food Waste', container: 'Outdoor Caddy', color: 'food' }
      ]
    },
    {
      bins: [
        { shortName: 'Paper & Card', container: 'Standard Bin', color: 'green' },
        { shortName: 'Food Waste', container: 'Outdoor Caddy', color: 'food' }
      ]
    },
    {
      bins: [
        { shortName: 'General Waste', container: 'Standard Bin', color: 'grey' },
        { shortName: 'Garden Waste', container: 'Standard Bin', color: 'garden' },
        { shortName: 'Food Waste', container: 'Outdoor Caddy', color: 'food' }
      ]
    }
  ];
  
  mockWeeks.forEach((week, idx) => {
    const d = new Date(nextThursday);
    d.setDate(nextThursday.getDate() + idx * 7);
    collections.push({
      date: d.toISOString().split('T')[0],
      bins: week.bins
    });
  });
  
  return collections;
};

// Render bin vectors in 4-level grayscale
const drawBinIcon = (binColor, cx, cy, scale = 1.0) => {
  let lidFill = '#000000';
  let bodyFill = '#ffffff';
  let isCaddy = false;
  
  if (binColor === 'grey') {
    lidFill = '#333333'; // Dark gray/black lid
    bodyFill = '#cccccc'; // Medium-light body
  } else if (binColor === 'blue') {
    lidFill = '#666666'; // Dark-medium lid (blue in gray)
    bodyFill = '#f2f2f2'; // Very light body
  } else if (binColor === 'green') {
    lidFill = '#b3b3b3'; // Light gray lid (green in gray)
    bodyFill = '#ffffff'; // White body
  } else if (binColor === 'garden') {
    lidFill = '#808080'; // Medium gray lid
    bodyFill = '#ffffff';
  } else if (binColor === 'food') {
    isCaddy = true;
  }
  
  if (isCaddy) {
    return `
      <g transform="translate(${cx}, ${cy}) scale(${scale})">
        <!-- Caddy Body -->
        <rect x="-10" y="-7" width="20" height="17" rx="2" fill="#666666" stroke="black" stroke-width="1.8" />
        <!-- Caddy Lid -->
        <rect x="-12" y="-11" width="24" height="4" rx="1.5" fill="#333333" stroke="black" stroke-width="1.5" />
        <!-- Handle -->
        <path d="M-9 1 L-9 -14 L9 -14 L9 1" fill="none" stroke="black" stroke-width="1.2" stroke-linecap="round" />
        <!-- Food Symbol (Apple Core) -->
        <path d="M-2.5 -3 L2.5 -3 A2.5 2.5 0 0 1 1 0 A2.5 2.5 0 0 1 2.5 3 L-2.5 3 A2.5 2.5 0 0 1 -1 0 A2.5 2.5 0 0 1 -2.5 -3 Z" fill="white" />
      </g>
    `;
  } else {
    return `
      <g transform="translate(${cx}, ${cy}) scale(${scale})">
        <!-- Wheels -->
        <circle cx="-9" cy="17" r="3.5" fill="black" />
        <circle cx="9" cy="17" r="3.5" fill="black" />
        <circle cx="-9" cy="17" r="1.2" fill="white" />
        <circle cx="9" cy="17" r="1.2" fill="white" />
        
        <!-- Bin Body -->
        <polygon points="-12,-15 12,-15 9,15 -9,15" fill="${bodyFill}" stroke="black" stroke-width="1.8" />
        
        <!-- Body texture lines -->
        <line x1="-5" y1="-10" x2="-3.5" y2="10" stroke="black" stroke-width="1" opacity="0.25" />
        <line x1="0" y1="-10" x2="0" y2="10" stroke="black" stroke-width="1" opacity="0.25" />
        <line x1="5" y1="-10" x2="3.5" y2="10" stroke="black" stroke-width="1" opacity="0.25" />
        
        <!-- Bin Lid -->
        <path d="M-14,-15 L14,-15 L11,-19 L-11,-19 Z" fill="${lidFill}" stroke="black" stroke-width="1.8" stroke-linejoin="round" />
        <rect x="-3.5" y="-22" width="7" height="3" fill="black" rx="1" />
        
        <!-- Handle -->
        <path d="M-12,-11 L-15,-11 L-15,-3" fill="none" stroke="black" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    `;
  }
};

module.exports = {
  id: "east_suffolk_bins",
  name: "East Suffolk Bins",
  description: "Shows upcoming scheduled bin collections via the East Suffolk mobile app API (UPRN or postcode).",
  configFields: [
    { 
      key: "uprn", 
      label: "Property UPRN (optional if Postcode set)", 
      type: "text", 
      default: "", 
      helpUrl: "https://www.findmyaddress.co.uk/", 
      helpLabel: "🔍 Find UPRN" 
    },
    {
      key: "postcode",
      label: "Postcode (used if UPRN is blank)",
      type: "text",
      default: ""
    },
    {
      key: "address",
      label: "House Number or Name (optional filter)",
      type: "text",
      default: ""
    }
  ],

  async fetchData(settings) {
    let uprn = (settings.uprn || "").trim();
    const postcode = (settings.postcode || "").trim();
    const addressFilter = (settings.address || "").trim();
    let resolvedAddress = "";
    
    if (!uprn && !postcode) {
      console.log("[East Suffolk Bins] No UPRN or postcode configured, returning mock schedule.");
      return {
        uprn: "MOCK_MODE",
        isMock: true,
        collections: getMockCollections()
      };
    }
    
    try {
      // 1. Resolve UPRN from postcode if UPRN was not provided directly
      if (!uprn && postcode) {
        const resolved = await lookupUprnByPostcode(postcode, addressFilter);
        uprn = resolved.uprn;
        resolvedAddress = resolved.address;
      }

      // 2. Fetch collection schedule from the East Suffolk Cloud 9 mobile API
      const payload = await cloud9Request(`/wastecollections/${encodeURIComponent(uprn)}`);
      const collectionData = (payload && (payload.wasteCollectionDates || payload.WasteCollectionDates)) || payload;

      if (!collectionData || typeof collectionData !== 'object') {
        throw new Error("Invalid response payload from Cloud 9 API");
      }

      // Collect all non-null container detail entries (container1CollectionDetails .. container10CollectionDetails or collections map)
      const detailEntries = [];
      if (collectionData.collections && typeof collectionData.collections === 'object') {
        Object.values(collectionData.collections).forEach(entry => {
          if (entry && typeof entry === 'object') detailEntries.push(entry);
        });
      } else {
        Object.keys(collectionData).forEach(key => {
          if (!key.toLowerCase().endsWith('collectiondetails')) return;
          const val = collectionData[key];
          if (Array.isArray(val)) {
            val.forEach(item => { if (item && typeof item === 'object') detailEntries.push(item); });
          } else if (val && typeof val === 'object') {
            detailEntries.push(val);
          }
        });
      }

      // Group collections by date
      const grouped = {};
      const changeReasons = new Set();

      detailEntries.forEach(details => {
        const rawType = details.containerDescription || details.containerName || details.collectionType || '';
        if (!rawType) return;

        // Gather single and/or array dates supported by Cloud 9 API
        const rawDates = [];
        if (details.collectionDate) rawDates.push(details.collectionDate);
        if (details.nextCollectionDate) rawDates.push(details.nextCollectionDate);
        if (Array.isArray(details.collectionDates)) rawDates.push(...details.collectionDates);
        if (Array.isArray(details.futureCollections)) {
          details.futureCollections.forEach(fc => {
            if (typeof fc === 'string') rawDates.push(fc);
            else if (fc && typeof fc === 'object') {
              rawDates.push(fc.collectionDate || fc.nextCollectionDate || fc.date);
            }
          });
        }

        if (details.dateChanged && details.dateChangeReason) {
          changeReasons.add(String(details.dateChangeReason).trim());
        }

        const parsed = parseBinType(rawType);
        const order = typeof details.order === 'number' ? details.order : 99;

        rawDates.forEach(dVal => {
          const isoDate = extractIsoDate(dVal);
          if (!isoDate) return;

          if (!grouped[isoDate]) {
            grouped[isoDate] = {
              date: isoDate,
              dateChanged: false,
              bins: []
            };
          }
          if (details.dateChanged) {
            grouped[isoDate].dateChanged = true;
          }
          if (!grouped[isoDate].bins.some(b => b.shortName === parsed.shortName)) {
            grouped[isoDate].bins.push({ ...parsed, order });
          }
        });
      });

      let collections = Object.values(grouped)
        .map(col => ({
          date: col.date,
          dateChanged: col.dateChanged,
          bins: col.bins.sort((a, b) => a.order - b.order).map(({ order, ...bin }) => bin)
        }))
        .sort((a, b) => parseLocalDate(a.date) - parseLocalDate(b.date));

      if (collections.length === 0) {
        console.log(`[East Suffolk Bins] No collections found for UPRN ${uprn}, using mock data.`);
        return {
          uprn,
          address: resolvedAddress,
          isMock: false,
          warning: "No active collections found in council calendar.",
          collections: getMockCollections()
        };
      }

      // Filter out past dates if upcoming dates are available
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const upcoming = collections.filter(c => parseLocalDate(c.date) >= today);
      if (upcoming.length > 0) {
        collections = upcoming;
      }

      const warning = changeReasons.size > 0
        ? `Schedule change: ${Array.from(changeReasons).join('; ')}`
        : undefined;

      return {
        uprn,
        address: resolvedAddress,
        isMock: false,
        warning,
        collections: collections.slice(0, 4)
      };
      
    } catch (e) {
      console.error("[East Suffolk Bins] Error fetching live schedule, using fallback mock data:", e.message);
      return {
        uprn: uprn || postcode,
        isMock: true,
        error: e.message,
        collections: getMockCollections()
      };
    }
  },

  renderSVG(data, width, height) {
    const padding = 20;
    const isFullScreen = height > 300;
    const collections = data.collections || [];
    
    // Date formatting helpers
    const getDaysRemainingText = (dateStr) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const colDate = parseLocalDate(dateStr);
      
      const diffTime = colDate - today;
      const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
      
      if (diffDays === 0) return "TODAY";
      if (diffDays === 1) return "TOMORROW";
      if (diffDays < 0) return `${Math.abs(diffDays)}d ago`;
      if (diffDays < 7) return `In ${diffDays} days`;
      const weeks = Math.floor(diffDays / 7);
      const remDays = diffDays % 7;
      if (remDays === 0) {
        return `In ${weeks} week${weeks > 1 ? 's' : ''}`;
      } else {
        return `In ${weeks}w ${remDays}d`;
      }
    };
    
    const formatDateLabel = (dateStr) => {
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const d = parseLocalDate(dateStr);
      return `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}`;
    };

    if (isFullScreen) {
      // 1. Elegant Card-based Full-Screen Dashboard Layout
      const maxCards = 4;
      const activeCollections = collections.slice(0, maxCards);
      const cardCount = activeCollections.length;
      
      let cardsHtml = '';
      const cardGap = 20;
      const cardWidth = cardCount <= 1
        ? Math.min(360, width - padding * 2)
        : Math.floor((width - padding * 2 - cardGap * (cardCount - 1)) / cardCount);
      const cardHeight = 340;
      const totalCardsWidth = cardCount * cardWidth + Math.max(0, cardCount - 1) * cardGap;
      const offsetX = Math.floor((width - totalCardsWidth) / 2);
      const startY = 85;

      activeCollections.forEach((col, idx) => {
        const startX = offsetX + idx * (cardWidth + cardGap);
        const daysText = getDaysRemainingText(col.date);
        const dateText = formatDateLabel(col.date);
        
        let headerBg = 'black';
        let headerText = 'white';
        let isUrgent = daysText === 'TODAY' || daysText === 'TOMORROW';
        
        if (isUrgent) {
          headerBg = 'black';
          headerText = 'white';
        } else {
          headerBg = 'none';
          headerText = 'black';
        }
        
        // Draw the bin icons side by side if there are multiple bins, otherwise draw a large single bin
        let binsIconHtml = '';
        let textDetailsHtml = '';
        
        const binCount = col.bins.length;
        if (binCount === 1) {
          binsIconHtml = drawBinIcon(col.bins[0].color, cardWidth / 2, 130, 1.8);
          textDetailsHtml = `
            <text x="${cardWidth / 2}" y="240" font-family="sans-serif" font-size="15" font-weight="bold" fill="black" text-anchor="middle">${escapeXml(col.bins[0].shortName)}</text>
            <text x="${cardWidth / 2}" y="260" font-family="sans-serif" font-size="11" fill="black" opacity="0.5" text-anchor="middle">${escapeXml(col.bins[0].container)}</text>
          `;
        } else if (binCount === 2) {
          // Stack names vertically to prevent horizontal overflow (e.g. "General Waste & Food Waste")
          const name1 = col.bins[0].shortName.replace(' Waste', '');
          const name2 = col.bins[1].shortName.replace(' Waste', '');
          
          binsIconHtml = `
            ${drawBinIcon(col.bins[0].color, cardWidth / 2 - 28, 130, 1.25)}
            ${drawBinIcon(col.bins[1].color, cardWidth / 2 + 28, 130, 1.25)}
          `;
          textDetailsHtml = `
            <text x="${cardWidth / 2}" y="235" font-family="sans-serif" font-size="14.5" font-weight="bold" fill="black" text-anchor="middle">${escapeXml(name1)}</text>
            <text x="${cardWidth / 2}" y="258" font-family="sans-serif" font-size="14.5" font-weight="bold" fill="black" text-anchor="middle">${escapeXml(name2)}</text>
          `;
        } else {
          // 3 bins: stack names vertically to completely eliminate horizontal wrapping / overflow issues
          const name1 = col.bins[0].shortName.replace(' Waste', '');
          const name2 = col.bins[1].shortName.replace(' Waste', '');
          const name3 = col.bins[2].shortName.replace(' Waste', '');
          
          binsIconHtml = `
            ${drawBinIcon(col.bins[0].color, cardWidth / 2 - 38, 130, 1.0)}
            ${drawBinIcon(col.bins[1].color, cardWidth / 2, 130, 1.0)}
            ${drawBinIcon(col.bins[2].color, cardWidth / 2 + 38, 130, 1.0)}
          `;
          textDetailsHtml = `
            <text x="${cardWidth / 2}" y="222" font-family="sans-serif" font-size="13.5" font-weight="bold" fill="black" text-anchor="middle">${escapeXml(name1)}</text>
            <text x="${cardWidth / 2}" y="244" font-family="sans-serif" font-size="13.5" font-weight="bold" fill="black" text-anchor="middle">${escapeXml(name2)}</text>
            <text x="${cardWidth / 2}" y="266" font-family="sans-serif" font-size="13.5" font-weight="bold" fill="black" text-anchor="middle">${escapeXml(name3)}</text>
          `;
        }
        
        cardsHtml += `
          <!-- Card ${idx + 1} -->
          <g transform="translate(${startX}, ${startY})">
            <!-- Card Frame -->
            <rect x="0" y="0" width="${cardWidth}" height="${cardHeight}" rx="8" fill="none" stroke="black" stroke-width="1.5" />
            
            <!-- Card Header -->
            ${headerBg !== 'none' ? `
              <path d="M 0 8 A 8 8 0 0 1 8 0 L ${cardWidth - 8} 0 A 8 8 0 0 1 ${cardWidth} 8 L ${cardWidth} 36 L 0 36 Z" fill="${headerBg}" />
            ` : `
              <line x1="0" y1="36" x2="${cardWidth}" y2="36" stroke="black" stroke-width="1" opacity="0.3" />
            `}
            
            <!-- Header Text -->
            <text x="${cardWidth / 2}" y="23" font-family="sans-serif" font-size="12" font-weight="bold" fill="${headerText}" text-anchor="middle" letter-spacing="0.5">${daysText}</text>
            
            <!-- Bin Vector Icons -->
            ${binsIconHtml}
            
            <!-- Bin Type Details -->
            ${textDetailsHtml}
            
            <!-- Date Capsule Badge -->
            <rect x="15" y="295" width="${cardWidth - 30}" height="30" rx="15" fill="none" stroke="black" stroke-width="1" stroke-dasharray="${isUrgent ? 'none' : '3,3'}" />
            <text x="${cardWidth / 2}" y="314" font-family="sans-serif" font-size="12" font-weight="bold" fill="black" text-anchor="middle">${dateText}</text>
          </g>
        `;
      });
      
      if (activeCollections.length === 0) {
        cardsHtml = `
          <rect x="${padding}" y="${startY}" width="${width - padding * 2}" height="${cardHeight}" rx="8" fill="none" stroke="black" stroke-width="1" stroke-dasharray="4,4" opacity="0.4" />
          <text x="${width / 2}" y="${startY + cardHeight / 2}" font-family="sans-serif" font-size="16" font-weight="bold" text-anchor="middle" fill="black" opacity="0.5">No upcoming bin collections scheduled.</text>
        `;
      }

      // Title Subtitle Label
      let subtitle = data.address
        ? `SCHEDULED SERVICE CALENDAR (${data.address})`
        : `SCHEDULED SERVICE CALENDAR (UPRN: ${data.uprn})`;
      if (data.isMock) {
        subtitle = "DEMONSTRATION CALENDAR (FALLBACK MOCK DATA)";
      }
      if (data.warning) {
        subtitle += ` - ${data.warning}`;
      }

      return `
        <g>
          <!-- Title Banner -->
          <rect x="0" y="0" width="${width}" height="52" fill="black" />
          <g transform="translate(${padding}, 17)" fill="white">
            <!-- Trash Can Icon -->
            <path d="M6,19c0,1.1,0.9,2,2,2h8c1.1,0,2-0.9,2-2V7H6V19z M8,9h8v10H8V9z M15.5,4l-1-1h-5l-1,1H5v2h14V4H15.5z" transform="scale(0.85)" />
          </g>
          <text x="${padding + 22}" y="35" font-family="sans-serif" font-size="20" font-weight="bold" fill="white" letter-spacing="1">EAST SUFFOLK BIN SCHEDULE</text>
          
          <!-- Sub-Header Info -->
          <text x="${padding}" y="74" font-family="sans-serif" font-size="10" font-weight="bold" fill="black" opacity="0.45" letter-spacing="0.5">${escapeXml(subtitle.toUpperCase())}</text>
          
          <!-- Rendered Cards -->
          ${cardsHtml}
        </g>
      `;
    } else {
      // 2. Compact Grid Cell Layout (e.g. 400x240)
      const compactPadding = 15;
      const maxRows = 3;
      const activeCollections = collections.slice(0, maxRows);
      
      let listHtml = '';
      const rowHeight = 44;
      const startY = 48;
      
      activeCollections.forEach((col, idx) => {
        const yPos = startY + idx * rowHeight;
        const daysText = getDaysRemainingText(col.date);
        const dateText = formatDateLabel(col.date);
        
        let labelStyle = 'font-weight="bold"';
        if (daysText === 'TODAY' || daysText === 'TOMORROW') {
          labelStyle = 'font-weight="bold" fill="black"';
        }
        
        // Draw the bin icons
        let iconsHtml = '';
        col.bins.slice(0, 3).forEach((bin, bIdx) => {
          iconsHtml += drawBinIcon(bin.color, compactPadding + 10 + bIdx * 18, 16, 0.7);
        });
        
        // Label list
        const names = col.bins.map(b => b.shortName).join(', ');
        
        listHtml += `
          <!-- Row ${idx + 1} -->
          <g transform="translate(0, ${yPos})">
            <!-- Bin Icons -->
            ${iconsHtml}
            
            <!-- Collection Info -->
            <text x="${compactPadding + 15 + Math.min(col.bins.length, 3) * 18}" y="20" font-family="sans-serif" font-size="12.5" font-weight="bold" fill="black">${escapeXml(names)}</text>
            
            <!-- Date & Days remaining -->
            <text x="${width - compactPadding}" y="15" font-family="sans-serif" font-size="11.5" ${labelStyle} text-anchor="end">${daysText}</text>
            <text x="${width - compactPadding}" y="27" font-family="sans-serif" font-size="10" fill="black" opacity="0.5" text-anchor="end">${dateText}</text>
            
            <!-- Separator Line -->
            ${idx < activeCollections.length - 1 ? `
              <line x1="${compactPadding}" y1="36" x2="${width - compactPadding}" y2="36" stroke="black" stroke-width="0.5" opacity="0.15" />
            ` : ''}
          </g>
        `;
      });
      
      if (activeCollections.length === 0) {
        listHtml = `
          <text x="${width / 2}" y="${height / 2 + 10}" font-family="sans-serif" font-size="12" font-weight="bold" text-anchor="middle" fill="black" opacity="0.5">No upcoming bin collections.</text>
        `;
      }

      return `
        <g>
          <!-- Compact Header -->
          <rect x="0" y="0" width="${width}" height="32" fill="black" />
          <g transform="translate(${compactPadding}, 9)" fill="white">
            <path d="M6,19c0,1.1,0.9,2,2,2h8c1.1,0,2-0.9,2-2V7H6V19z M15.5,4l-1-1h-5l-1,1H5v2h14V4H15.5z" transform="scale(0.55)" />
          </g>
          <text x="${compactPadding + 16}" y="21" font-family="sans-serif" font-size="13" font-weight="bold" fill="white">BIN COLLECTIONS</text>
          
          <!-- Compact List -->
          ${listHtml}
        </g>
      `;
    }
  }
};
