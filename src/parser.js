/**
 * Tabaco City TRD - QR Code Identifier Extractor
 * Extracts lookup identifiers (UUID, plate/MTOP, application no, vehicle type hint)
 * from scanned QR codes. Never fabricates verified driver/operator credentials —
 * all authoritative franchise data is retrieved strictly from the Supabase database.
 */

export function parseQRCode(rawText, currentMode = 'pedicab') {
  if (!rawText) {
    return createUnverifiedShell(currentMode, '');
  }

  const text = rawText.trim();

  // 1. Try parsing JSON format
  try {
    let jsonStr = text;
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) jsonStr = jsonMatch[0];

    const json = JSON.parse(jsonStr);
    if (typeof json === 'object' && json !== null) {
      const vehicleType = detectVehicleType(json.vehicleType || json.vehicle_type || json.type || text, currentMode);
      const plateNo = String(json.plateNo || json.plate_no || json.plate || json.city_plate_number || json.city_plate_no || json.mtop_number || json.body_no || '—').trim();
      const driverId = String(json.driverId || json.driver_id || json.id || '').trim();
      const applicationNo = String(json.applicationNo || json.application_no || json.app_no || '').trim();

      return {
        ...createUnverifiedShell(vehicleType, text),
        plateNo: plateNo || '—',
        driverId,
        applicationNo
      };
    }
  } catch {
    // Not valid JSON, continue to next parsers
  }

  // 2. Try URL Query Parameter Parsing (e.g. https://domain.com/?plate=123&driver_id=...)
  if (text.includes('?') || text.startsWith('http://') || text.startsWith('https://')) {
    try {
      const urlStr = text.startsWith('http') ? text : `http://dummy.local/?${text.split('?')[1] || text}`;
      const url = new URL(urlStr);
      const params = url.searchParams;

      const plate = params.get('plate') || params.get('plate_no') || params.get('plateNo') || params.get('mtop') || '';
      const type = params.get('type') || params.get('vehicle_type') || params.get('vehicleType') || '';
      const driverId = params.get('driver_id') || params.get('driverId') || params.get('id') || '';
      const appNo = params.get('app_no') || params.get('application_no') || params.get('applicationNo') || '';

      if (plate || driverId || appNo) {
        const vehicleType = detectVehicleType(type || plate || text, currentMode);
        return {
          ...createUnverifiedShell(vehicleType, text),
          plateNo: plate.trim() || '—',
          driverId: driverId.trim(),
          applicationNo: appNo.trim()
        };
      }
    } catch {
      // Not a valid URL query
    }
  }

  // 3. Try Key-Value / Multi-Line Parsing (e.g. "City Plate Number: 1234")
  const extracted = extractKeyValuePairs(text);
  if (extracted.plateNo || extracted.driverId || extracted.applicationNo) {
    const vehicleType = detectVehicleType(extracted.vehicleType || extracted.plateNo || text, currentMode);
    return {
      ...createUnverifiedShell(vehicleType, text),
      plateNo: extracted.plateNo || '—',
      driverId: extracted.driverId || '',
      applicationNo: extracted.applicationNo || ''
    };
  }

  // 4. Try Delimited Segment Parsing (e.g. "TRD:TRICYCLE:1243:...")
  const rawSegments = text.split(/[:|,\n\r]+/).map(s => s.trim()).filter(Boolean);
  if (rawSegments.length >= 2) {
    let vehicleType = detectVehicleType(text, currentMode);
    let plateNo = '';

    for (const seg of rawSegments) {
      const s = seg.toUpperCase();
      if (s === 'TRD' || s === 'TABACOROUTE' || s === 'FRANCHISE' || s === 'QR') continue;
      if (s === 'PEDICAB' || s === 'TRICYCLE') {
        vehicleType = s === 'TRICYCLE' ? 'Tricycle' : 'Pedicab';
        continue;
      }
      if (!plateNo && (/^[A-Za-z]{0,3}[-_ ]?\d{2,6}[-_ ]?[A-Za-z]{0,3}$/.test(seg) || /^[A-Za-z0-9\-_]{2,10}$/.test(seg))) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(seg) && !/^\d{2}\/\d{2}\/\d{4}$/.test(seg)) {
          plateNo = seg;
        }
      }
    }

    if (plateNo) {
      return {
        ...createUnverifiedShell(vehicleType, text),
        plateNo
      };
    }
  }

  // 5. Raw text plate extraction (for plain plate/MTOP QR codes)
  const vehicleType = detectVehicleType(text, currentMode);
  let extractedPlate = '—';
  if (/^[A-Za-z0-9\-_ ]{2,15}$/.test(text)) {
    extractedPlate = text.trim();
  } else {
    const numMatch = text.match(/\b[A-Za-z]{0,3}[-_ ]?\d{2,6}[-_ ]?[A-Za-z]{0,3}\b/);
    extractedPlate = numMatch ? numMatch[0].trim() : '—';
  }

  return {
    ...createUnverifiedShell(vehicleType, text),
    plateNo: extractedPlate
  };
}

export function detectVehicleType(str = '', fallbackMode = 'Pedicab') {
  const s = String(str).toLowerCase();
  if (s.includes('tricycle') || s.includes('trike') || s.includes('toda')) return 'Tricycle';
  if (s.includes('pedicab') || s.includes('padyak') || s.includes('poda')) return 'Pedicab';

  // Plate prefix detection
  if (/\b[tT][\s\-_]?\d+|\b\d+[\s\-_]?[tT][rR]\b|\b[tT][rR][\s\-_]?\d+/i.test(s)) return 'Tricycle';
  if (/\b[pP][\s\-_]?\d+|\b[pP][eE][dD][\s\-_]?\d+/i.test(s)) return 'Pedicab';

  return (fallbackMode && String(fallbackMode).toLowerCase().includes('tri')) ? 'Tricycle' : 'Pedicab';
}

function extractKeyValuePairs(text) {
  const result = {};

  const patterns = [
    { key: 'plateNo', regex: /(?:city\s*plate(?:\s*(?:no\.?|number))?|cityplate(?:\s*(?:no\.?|number))?|plate\s*no\.?|plate\s*number|mtop(?:\s*(?:no\.?|number))?|body\s*no\.?|unit\s*(?:id|no\.?)|plate)\s*[:=\-]\s*([^\r\n|,;]+)/i },
    { key: 'vehicleType', regex: /(?:vehicle\s*type|vehicle_type|vehicleType|type|vehicle|veh)\s*[:=\-]\s*([^\r\n|,;]+)/i },
    { key: 'driverId', regex: /(?:driver\s*id|driver_id|driverId|franchise_id)\s*[:=\-]\s*([^\r\n|,;]+)/i },
    { key: 'applicationNo', regex: /(?:application\s*(?:no\.?|number)|app_no|applicationNo)\s*[:=\-]\s*([^\r\n|,;]+)/i }
  ];

  for (const p of patterns) {
    const match = text.match(p.regex);
    if (match && match[1]) {
      result[p.key] = match[1].trim();
    }
  }

  if (result.plateNo) {
    result.plateNo = result.plateNo.replace(/^(?:City Plate Number|CityPlate Number|City Plate No\.?|Plate No\.?)\s*[:=\-]?\s*/i, '').trim();
  }

  return result;
}

function createUnverifiedShell(modeOrType = 'Pedicab', raw = '') {
  const isTri = String(modeOrType).toLowerCase().includes('tri');
  const vehicleType = isTri ? 'Tricycle' : 'Pedicab';
  return {
    type: 'franchise',
    vehicleType,
    vehicleTitle: `${vehicleType} Unregistered Unit`,
    operator: '—',
    driver: '—',
    driverPhoto: null,
    driverLicenseRef: '',
    licenseNo: '',
    driverId: '',
    driverRole: '',
    applicationNo: '',
    plateNo: '—',
    route: '—',
    expiry: '—',
    touristGuide: 'No',
    availability: 'Unregistered',
    status: 'Unregistered',
    fareFee: null,
    fareMatrix: null,
    fromDatabase: false,
    raw
  };
}
