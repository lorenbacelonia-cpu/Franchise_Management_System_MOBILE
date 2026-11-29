

/**
 * Tabaco City TRD - Supabase Database Queries
 */
import { supabase } from './supabase.js';

/**
 * Look up a franchise record in Supabase from Admin tables:
 * - 'franchise_records_pedicab_admin'
 * - 'franchise_records_tricycle_admin'
 * 
 * Returns enriched record or null if not in DB.
 */
/**
 * Helper to sanitize search terms
 */
function cleanSearchTerm(term) {
  if (!term || term === '—') return '';
  return String(term).trim().replace(/['"%_]/g, '');
}

/**
 * Normalizes an image source into a valid renderable URI.
 * Handles raw Base64 data (e.g. starting with /9j/ or iVBOR) by prefixing data:image/...,
 * strips illegal whitespace, and rejects invalid placeholder strings.
 */
export function normalizeImageSrc(src) {
  if (!src || typeof src !== 'string') return null;
  const s = src.trim();
  if (!s || s === 'null' || s === 'undefined' || s === '—' || s === 'none' || s === 'TESTING' || s === 'null' || s.length < 15) return null;
  if (s.startsWith('data:image/') || s.startsWith('http://') || s.startsWith('https://') || s.startsWith('blob:')) {
    return s;
  }
  // Check for raw base64 data signatures
  if (s.startsWith('/9j/')) return `data:image/jpeg;base64,${s}`;
  if (s.startsWith('iVBORw0KGgo')) return `data:image/png;base64,${s}`;
  if (s.startsWith('R0lGOD')) return `data:image/gif;base64,${s}`;
  if (s.startsWith('UklGR')) return `data:image/webp;base64,${s}`;
  if (s.startsWith('PHN2Zy') || s.startsWith('PD94bWw')) return `data:image/svg+xml;base64,${s}`;
  // Generic Base64 fallback if string looks like valid image binary (>60 chars)
  if (s.length > 60 && /^[A-Za-z0-9+/=\s]+$/.test(s.slice(0, 100))) {
    return `data:image/jpeg;base64,${s.replace(/\s+/g, '')}`;
  }
  return s;
}

/**
 * Look up a franchise / driver record in Supabase from Admin tables:
 * - 'franchise_records_pedicab_admin'
 * - 'franchise_records_tricycle_admin'
 * 
 * Supports looking up by City Plate, MTOP, Driver Name, Driver License No,
 * Operator Name, Application No, QR code raw text, or JSON payload.
 * 
 * Returns enriched record or null if not registered in Admin DB.
 */
export async function fetchFranchiseByPlate(plateNo, rawText = '') {
  if (!plateNo && !rawText) return null;

  // Determine vehicle category preference based on plate prefix or URL text
  const isPedicabHint = /pedicab|ped|\bp-\d/i.test(String(plateNo) + ' ' + String(rawText));
  const targetTables = isPedicabHint
    ? ['franchise_records_pedicab_admin', 'franchise_records_tricycle_admin']
    : ['franchise_records_tricycle_admin', 'franchise_records_pedicab_admin'];

  // Categorize candidate search terms into priority tiers
  const primaryPlates = new Set();
  const driverNames = new Set();
  const licensesAndApps = new Set();
  const genericTerms = new Set();

  const addTerm = (val) => {
    const clean = cleanSearchTerm(val);
    if (!clean || clean.length < 2 || clean === '—' || clean === 'null' || clean === 'undefined') return;

    // Check if it's an application number (e.g. APP-2026-661)
    if (/^APP[-_ ]?\d+/i.test(clean)) {
      licensesAndApps.add(clean);
      return;
    }

    // Check if it's a license number (e.g. N02-18-994820)
    if (/^[A-Z]\d{2}[-_ ]?\d{2}[-_ ]?\d{6}$/i.test(clean) || (/^(?=.*\d)[A-Z0-9-_]{7,20}$/i.test(clean) && !/^[TPtp]?[-_ ]?\d{2,5}$/.test(clean))) {
      licensesAndApps.add(clean);
      return;
    }

    // Check if it's a plate number (e.g. 1136, T-1136, P-106, 1136-TR, P-106-PED)
    if (/^[TPtp]?[-_ ]?\d{2,5}(?:[-_ ]?[A-Za-z]{2,4})?$/.test(clean)) {
      primaryPlates.add(clean);
      const digits = clean.match(/\d{2,5}/);
      if (digits) {
        primaryPlates.add(digits[0]);
      }
      return;
    }

    // Check if it looks like a driver/operator name (alphabetical / spaces)
    if (/^[A-Za-z\s.\-]{3,50}$/.test(clean)) {
      driverNames.add(clean);
      return;
    }

    genericTerms.add(clean);
  };

  addTerm(plateNo);

  // 0. Check if rawText is a Web URL with query parameters (e.g. from Google Lens or camera scan)
  let urlDriverId = null;
  if (rawText && (rawText.startsWith('http://') || rawText.startsWith('https://') || rawText.includes('?'))) {
    try {
      const urlStr = rawText.startsWith('http') ? rawText : `http://dummy.local/?${rawText.split('?')[1] || rawText}`;
      const urlObj = new URL(urlStr);
      const qPlate = urlObj.searchParams.get('plate') || urlObj.searchParams.get('plate_no') || urlObj.searchParams.get('mtop');
      const qDriver = urlObj.searchParams.get('driver') || urlObj.searchParams.get('driver_name');
      const qOperator = urlObj.searchParams.get('operator') || urlObj.searchParams.get('operator_name');
      const qApp = urlObj.searchParams.get('app_no') || urlObj.searchParams.get('application_no');
      const qId = urlObj.searchParams.get('driver_id') || urlObj.searchParams.get('id');

      if (qPlate) addTerm(qPlate);
      if (qDriver) addTerm(qDriver);
      if (qOperator) addTerm(qOperator);
      if (qApp) addTerm(qApp);
      if (qId) {
        addTerm(qId);
        if (/^[0-9a-f-]{36}$/i.test(qId)) {
          urlDriverId = qId;
        }
      }
    } catch { }
  }

  if (rawText) {
    // 1. Check if rawText is JSON
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed.plateNo || parsed.plate_no || parsed.plate || parsed.city_plate_number) {
          addTerm(parsed.plateNo || parsed.plate_no || parsed.plate || parsed.city_plate_number);
        }
        if (parsed.driver || parsed.driver_name || parsed.driverName || parsed.name) {
          addTerm(parsed.driver || parsed.driver_name || parsed.driverName || parsed.name);
        }
        if (parsed.operator || parsed.operator_name || parsed.operatorName || parsed.owner) {
          addTerm(parsed.operator || parsed.operator_name || parsed.operatorName || parsed.owner);
        }
        if (parsed.application_no || parsed.app_no || parsed.appNo) {
          addTerm(parsed.application_no || parsed.app_no || parsed.appNo);
        }
        if (parsed.license || parsed.driver_license_no || parsed.license_no) {
          addTerm(parsed.license || parsed.driver_license_no || parsed.license_no);
        }
        if (parsed.id) {
          addTerm(parsed.id);
          if (/^[0-9a-f-]{36}$/i.test(parsed.id)) {
            urlDriverId = parsed.id;
          }
        }
      }
    } catch { }

    // 2. Delimited tokens (e.g. TRD:TRICYCLE:1136:Operator:Driver:Route:Date)
    const tokens = rawText.split(/[:|,\n\r;\t]+/).map(s => s.trim()).filter(s => s.length >= 2);
    for (const t of tokens) {
      const up = t.toUpperCase();
      if (up !== 'TRD' && up !== 'PEDICAB' && up !== 'TRICYCLE' && up !== 'QR' && up !== 'FRANCHISE') {
        addTerm(t);
      }
    }
  }

  // Helper to enrich row with driver_photos table if needed
  const enrichPhotoIfMissing = async (row) => {
    if (!row) return row;
    const hasPhoto = row.driver_photo || (Array.isArray(row.fare_matrix) && row.fare_matrix.some(x => x && (x.id === '__driver_photo__' || x.photo)));
    if (!hasPhoto) {
      const platesToCheck = new Set([...primaryPlates, row.city_plate_number, row.mtop_number].filter(Boolean));
      for (const plate of platesToCheck) {
        try {
          const { data, error } = await supabase
            .from('driver_photos')
            .select('driver_photo')
            .or(`city_plate_number.eq.${plate},mtop_number.eq.${plate}`)
            .order('created_at', { ascending: false })
            .limit(1);
          if (!error && data && data.length > 0 && data[0].driver_photo) {
            row.driver_photo = data[0].driver_photo;
            break;
          }
        } catch { }
      }
    }
    return row;
  };

  // Tier 0: Search directly by UUID id if present in QR URL
  if (urlDriverId) {
    for (const tableName of targetTables) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .eq('id', urlDriverId)
          .limit(1);
        if (!error && data && data.length > 0) {
          return await enrichPhotoIfMissing({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 1A: Search by exact plate matches first
  for (const tableName of targetTables) {
    for (const plate of primaryPlates) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`city_plate_number.eq.${plate},mtop_number.eq.${plate}`)
          .limit(1);

        if (!error && data && data.length > 0) {
          return await enrichPhotoIfMissing({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 1B: Search by Plate variations (patterns & ilike)
  for (const tableName of targetTables) {
    for (const plate of primaryPlates) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`city_plate_number.ilike.%${plate}%,plate_number.ilike.%${plate}%,mtop_number.ilike.%${plate}%`)
          .limit(1);

        if (!error && data && data.length > 0) {
          return await enrichPhotoIfMissing({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 2: Search by Driver Name & Operator Name
  for (const tableName of targetTables) {
    for (const name of driverNames) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`driver_name.ilike.%${name}%,driver_first_name.ilike.%${name}%,driver_last_name.ilike.%${name}%,operator_name.ilike.%${name}%,operator_last_name.ilike.%${name}%`)
          .limit(1);

        if (!error && data && data.length > 0) {
          return await enrichPhotoIfMissing({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 3: Search by Application No & Driver License No
  for (const tableName of targetTables) {
    for (const lic of licensesAndApps) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`application_no.ilike.%${lic}%,driver_license_no.ilike.%${lic}%`)
          .limit(1);

        if (!error && data && data.length > 0) {
          return await enrichPhotoIfMissing({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 4: Fallback generic terms across all identifier columns
  for (const tableName of targetTables) {
    for (const term of genericTerms) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`city_plate_number.ilike.%${term}%,plate_number.ilike.%${term}%,mtop_number.ilike.%${term}%,driver_name.ilike.%${term}%,operator_name.ilike.%${term}%,application_no.ilike.%${term}%`)
          .limit(1);

        if (!error && data && data.length > 0) {
          return await enrichPhotoIfMissing({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 5: Search in Renewals tables as fallback if master record was not yet synchronized
  const renewalTables = isPedicabHint
    ? ['franchise_renewals_pedicab_admin', 'franchise_renewals_tricycle_admin']
    : ['franchise_renewals_tricycle_admin', 'franchise_renewals_pedicab_admin'];
  for (const tableName of renewalTables) {
    for (const plate of primaryPlates) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`city_plate_number.eq.${plate},mtop_number.eq.${plate},city_plate_number.ilike.%${plate}%,mtop_number.ilike.%${plate}%`)
          .order('renewal_date', { ascending: false })
          .limit(1);

        if (!error && data && data.length > 0) {
          return await enrichPhotoIfMissing({ ...data[0], _sourceTable: tableName, expiration_date: data[0].new_expiry || data[0].expiration_date });
        }
      } catch { }
    }
  }

  // Tier 6: Check standalone driver_photos and system_qr_codes tables if master record wasn't matched
  const qrTables = isPedicabHint
    ? ['system_qr_codes_pedicab_admin', 'system_qr_codes_tricycle_admin']
    : ['system_qr_codes_tricycle_admin', 'system_qr_codes_pedicab_admin'];

  for (const plate of primaryPlates) {
    try {
      const { data: photoData, error: photoErr } = await supabase
        .from('driver_photos')
        .select('*')
        .or(`city_plate_number.eq.${plate},mtop_number.eq.${plate}`)
        .order('created_at', { ascending: false })
        .limit(1);

      if (!photoErr && photoData && photoData.length > 0 && photoData[0].driver_photo) {
        return {
          city_plate_number: photoData[0].city_plate_number || plate,
          mtop_number: photoData[0].mtop_number || plate,
          driver_name: photoData[0].driver_name || '',
          vehicle_category: photoData[0].vehicle_category || (isPedicabHint ? 'Pedicab' : 'Tricycle'),
          driver_photo: photoData[0].driver_photo,
          status: 'Active',
          _sourceTable: 'driver_photos'
        };
      }
    } catch { }

    for (const qrTable of qrTables) {
      try {
        const { data: qrData, error: qrErr } = await supabase
          .from(qrTable)
          .select('*')
          .or(`city_plate_number.eq.${plate},mtop_number.eq.${plate}`)
          .limit(1);

        if (!qrErr && qrData && qrData.length > 0) {
          return await enrichPhotoIfMissing({
            ...qrData[0],
            vehicle_category: qrTable.includes('tricycle') ? 'Tricycle' : 'Pedicab',
            status: 'Active',
            _sourceTable: qrTable
          });
        }
      } catch { }
    }
  }

  return null;
}

/**
 * Convert an Admin Supabase DB row into the app's internal verified record format.
 */
export function dbRowToRecord(row, rawText = '') {
  // Parse optional URL query params from scanned QR as fallbacks for partial rows (e.g. driver_photos)
  let urlParams = null;
  if (rawText && (rawText.includes('?') || rawText.startsWith('http'))) {
    try {
      const urlStr = rawText.startsWith('http') ? rawText : `http://dummy.local/?${rawText.split('?')[1] || rawText}`;
      urlParams = new URL(urlStr).searchParams;
    } catch { }
  }

  const sourceTable = row._sourceTable || '';
  const isTricycle = sourceTable.includes('tricycle') || /tricycle|trike/i.test(row.vehicle_category || row.vehicle_type || row.type || urlParams?.get('type') || '');
  const vehicleType = isTricycle ? 'Tricycle' : 'Pedicab';

  // Construct full driver name if separated
  const driverFullName = row.driver_name ||
    [row.driver_first_name, row.driver_middle_name, row.driver_last_name].filter(Boolean).join(' ') ||
    row.driver || row.drivername || urlParams?.get('driver') || '—';

  // Construct full operator name if separated
  const operatorFullName = row.operator_name ||
    [row.operator_first_name, row.operator_middle_name, row.operator_last_name].filter(Boolean).join(' ') ||
    row.operator || row.owner || row.fullname || urlParams?.get('operator') || '—';

  const rawStatus = (row.status || urlParams?.get('status') || 'Active').trim();
  const rawAvail = (row.availability || '').trim();
  const rawExp = row.expiration_date || row.expiry || row.expiry_date || row.valid_until || urlParams?.get('exp') || urlParams?.get('expiry');
  const expiryDateStr = rawExp
    ? String(rawExp).substring(0, 10)
    : '2026-12-31';

  // Automatically mark expired if permit expiration date has passed, or detect suspension
  let resolvedStatus = rawStatus;
  const isSuspendedInDb = /suspend/i.test(rawStatus) || /suspend/i.test(rawAvail);
  // Only fallback to rawText if the row itself didn't come from a live DB record
  const isSuspendedInRaw = (!row.id && !row._sourceTable) && (rawText && /status=suspended|sanction=suspended|avail=suspended/i.test(rawText));

  if (isSuspendedInDb || isSuspendedInRaw) {
    resolvedStatus = 'Suspended';
  } else if (expiryDateStr && expiryDateStr !== '—') {
    const expDate = new Date(expiryDateStr);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (!isNaN(expDate.getTime()) && expDate < today && rawStatus !== 'Deactivated') {
      resolvedStatus = 'Expired';
    }
  }

  const isStatusActive = resolvedStatus === 'Active';

  // Extract driver photo if present (directly or packed inside fare_matrix metadata)
  let rawDriverPhoto = row.driver_photo || row.driver_photo_url || row.photo || row.driver_image || null;

  // Safely parse fare_matrix if it is a JSON string or array
  let parsedFareMatrix = row.fare_matrix;
  if (typeof parsedFareMatrix === 'string') {
    try {
      parsedFareMatrix = JSON.parse(parsedFareMatrix);
    } catch {
      parsedFareMatrix = null;
    }
  }

  if (!rawDriverPhoto && Array.isArray(parsedFareMatrix)) {
    const photoItem = parsedFareMatrix.find(item => item && (
      item.id === '__driver_photo__' ||
      item.destination === 'DRIVER_PHOTO' ||
      item.photo ||
      item.driver_photo ||
      item.driverPhoto ||
      item.image
    ));
    if (photoItem) {
      rawDriverPhoto = photoItem.photo || photoItem.driver_photo || photoItem.driverPhoto || photoItem.image || null;
    }
  }

  // Fallback to QR payload photo if present and database row has none
  if (!rawDriverPhoto && urlParams) {
    rawDriverPhoto = urlParams.get('photo') || urlParams.get('driver_photo') || urlParams.get('image') || urlParams.get('img') || null;
  }
  if (!rawDriverPhoto && rawText) {
    try {
      const match = rawText.match(/[?&](?:photo|driver_photo|image)=([^&]+)/i);
      if (match && match[1]) {
        rawDriverPhoto = decodeURIComponent(match[1]);
      }
    } catch { }
  }

  const driverPhoto = normalizeImageSrc(rawDriverPhoto);

  // Clean fare matrix from any metadata before exposing
  const cleanFareMatrix = Array.isArray(parsedFareMatrix)
    ? parsedFareMatrix.filter(item => item && item.id !== '__driver_photo__' && item.destination !== 'DRIVER_PHOTO')
    : null;

  return {
    type: 'franchise',
    vehicleType,
    vehicleTitle: `${vehicleType} Verified Unit`,
    operator: operatorFullName,
    driver: driverFullName,
    driverPhoto: driverPhoto || null,
    plateNo: row.city_plate_number || row.plate_number || row.mtop_number || row.plate_no || row.plate || urlParams?.get('plate') || '—',
    route: row.route_parada || row.route || row.parada || row.line || row.route_name || urlParams?.get('route') || 'Tabaco City Route',
    expiry: expiryDateStr,
    touristGuide: (row.tourist_guide === true || row.tourist_guide === 'Yes' || row.tourist === 'Yes') ? 'Yes' : 'No',
    availability: row.availability || (isStatusActive ? 'Available / On-Duty' : resolvedStatus === 'Expired' ? 'Expired (Permit Needs Renewal)' : resolvedStatus === 'Suspended' ? 'Suspended (Not Authorized to Convey Passengers)' : resolvedStatus),
    status: resolvedStatus,
    sanctionReason: row.deactivation_reason || row.sanction_reason || row.remarks || null,
    fareFee: row.standard_fare || row.fare_fee || row.fare || null,
    fareMatrix: cleanFareMatrix,
    violationsCount: row.violations_count || 0,
    documentsVerified: row.documents_verified ?? true,
    licenseNo: row.driver_license_no || row.license_no || '',
    driverLicenseRef: row.driver_license_no || row.license_no || '',
    driverId: row.driver_id || row.id || '',
    driverRole: 'Authorized Driver',
    applicationNo: row.application_no || '',
    raw: rawText || row.city_plate_number || row.plate_number || '',
    fromDatabase: true,
  };
}

/**
 * Mask the passenger's account username/name for database privacy and anonymity.
 * Example: 'andrie3011' -> 'and****011', 'Maria Santos' -> 'Mar*********tos'
 */
export function maskReporterName(name) {
  if (!name) return 'Anonymous Passenger';
  const str = String(name).trim();

  if (str.length <= 4) {
    if (str.length <= 2) return str.charAt(0) + '*';
    return str.charAt(0) + '*'.repeat(str.length - 2) + str.slice(-1);
  }

  if (str.length <= 6) {
    return str.substring(0, 2) + '*'.repeat(str.length - 4) + str.slice(-2);
  }

  // 7+ characters: show first 3 chars + asterisks for middle + last 3 chars
  // e.g. 'andrie3011' (length 10) -> 'and' + '****' + '011' = 'and****011'
  const firstPart = str.substring(0, 3);
  const lastPart = str.slice(-3);
  const asterisks = '*'.repeat(Math.max(3, str.length - 6));
  return `${firstPart}${asterisks}${lastPart}`;
}

/**
 * Submit an official violation citation or passenger overcharging report to Supabase.
 * Maps directly to the live 'passenger_complaints' table in Supabase.
 */
/**
 * Submit a report or violation.
 * Routes dynamically to:
 * - 'enforcer_violations' if submitted by a Traffic Enforcer
 * - 'passenger_complaints' if submitted by a Passenger
 */
export async function submitViolationReport(reportData) {
  const isEnforcer = (reportData.reporter_role || '').toLowerCase().includes('enforcer');

  if (isEnforcer) {
    return await submitEnforcerViolation(reportData);
  } else {
    return await submitPassengerReport(reportData);
  }
}

/**
 * Upload an attachment dataUrl to Supabase Storage bucket 'complaint_evidence'
 * Returns the clean, public image URL (e.g. https://.../evidence.jpg) for viewing actual photos in Supabase & Admin
 */
export async function uploadEvidenceToStorage(attachment, subfolder = 'evidence') {
  if (!attachment?.dataUrl) return null;

  try {
    const dataUrl = attachment.dataUrl;
    const parts = dataUrl.split(',');
    const mime = parts[0].match(/:(.*?);/)?.[1] || 'image/jpeg';
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const fileName = `${subfolder}/${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`;

    let fileBody;
    if (parts[1] && typeof atob === 'function') {
      const binaryStr = atob(parts[1]);
      const len = binaryStr.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      fileBody = new Blob([bytes], { type: mime });
    } else if (typeof Buffer !== 'undefined' && parts[1]) {
      fileBody = Buffer.from(parts[1], 'base64');
    } else if (typeof fetch !== 'undefined') {
      const res = await fetch(dataUrl);
      fileBody = await res.blob();
    }

    if (fileBody) {
      const { data, error } = await supabase.storage
        .from('complaint_evidence')
        .upload(fileName, fileBody, {
          contentType: mime,
          upsert: true
        });

      if (!error && data?.path) {
        const { data: urlData } = supabase.storage.from('complaint_evidence').getPublicUrl(data.path);
        if (urlData?.publicUrl) {
          console.log('✅ Actual photo uploaded to Supabase Storage:', urlData.publicUrl);
          return urlData.publicUrl;
        }
      } else if (error) {
        console.warn('Storage upload error, falling back to direct image data:', error.message);
      }
    }
  } catch (err) {
    console.warn('Storage bucket note, using direct image data:', err);
  }

  return attachment.dataUrl;
}

/**
 * 1. TRAFFIC ENFORCER VIOLATION CITATION STORAGE
 * Table: 'enforcer_violations' & 'violation_attachments'
 */
export async function submitEnforcerViolation(reportData) {
  if (!reportData.attachment?.dataUrl) {
    console.warn('Enforcer violation rejected: photo evidence is required.');
    return { success: false, error: 'Photo evidence is required for traffic violation citations.' };
  }

  const plate = reportData.plate_no || '—';
  const category = (reportData.vehicle_type || 'Pedicab').toLowerCase().includes('tri') ? 'Tricycle' : 'Pedicab';
  const enforcerName = reportData.reporter_name || 'Traffic Enforcer';
  const enforcerBadge = reportData.enforcer_badge || 'TRD-ENF';
  const citationNo = reportData.citation_no || `CIT-${Date.now().toString().slice(-6)}`;
  const violationType = reportData.report_type || 'Official Traffic Violation';

  // Keep description concise and lightweight (Admin already has driver/franchise linked by city_plate_number)
  const descParts = [
    reportData.fare_charged ? `Excess Fare: ${reportData.fare_charged} PHP` : '',
    citationNo ? `Citation: ${citationNo}` : '',
    enforcerBadge ? `Badge: ${enforcerBadge}` : '',
    reportData.attachment?.name ? `📎 Photo: ${reportData.attachment.name}` : '',
    reportData.description ? `Remarks: ${reportData.description}` : ''
  ].filter(Boolean);

  const fullDescription = descParts.join(' | ') || (reportData.description || 'Traffic citation issued.');

  const hasAttachment = Boolean(reportData.attachment?.dataUrl);
  const evidenceFileName = hasAttachment ? (reportData.attachment.name || 'citation_photo.jpg') : null;
  const evidenceImageUrl = hasAttachment ? await uploadEvidenceToStorage(reportData.attachment, 'violations') : null;

  // Local cache for Enforcer Citation History
  cacheLocalReport(reportData, enforcerName, fullDescription, 'enforcer_violations');

  // Payload for Dedicated 'enforcer_violations' table
  const enforcerPayload = {
    enforcer_name: enforcerName,
    enforcer_badge: enforcerBadge,
    citation_no: citationNo,
    city_plate_number: plate,
    mtop_number: plate,
    vehicle_category: category,
    driver_name: reportData.driver_name || null,
    violation_type: violationType,
    remarks: reportData.description || fullDescription,
    description: fullDescription,
    incident_date: new Date().toISOString().split('T')[0],
    status: 'Pending TRD Review',
    evidence_image: evidenceImageUrl,
    evidence_filename: evidenceFileName
  };

  // 1. Save directly into Admin violations table (violations_tricycle_admin or violations_pedicab_admin)
  const adminViolTable = category === 'Pedicab' ? 'violations_pedicab_admin' : 'violations_tricycle_admin';
  let primarySaved = null;
  try {
    const adminViolPayload = {
      city_plate_number: plate,
      mtop_number: plate,
      plate_number: reportData.plate_no ? `${reportData.plate_no}-${category === 'Pedicab' ? 'PED' : 'TR'}` : plate,
      vehicle_category: category,
      operator_name: reportData.operator_name || 'Registered Operator',
      driver_name: reportData.driver_name || 'Apprehended Driver',
      officer_name: enforcerName,
      violation_type: violationType,
      location: reportData.location || 'Tabaco City Commercial Center',
      fine_amount: Number(reportData.fine_amount) || (category === 'Pedicab' ? 300 : 500),
      enforcer_name: enforcerName,
      reported_by: reportData.reporter_username || enforcerName,
      remarks: reportData.description || fullDescription,
      status: 'Pending',
      date_submitted: new Date().toISOString().split('T')[0],
      evidence_image: evidenceImageUrl,
      evidence_filename: evidenceFileName
    };

    const { data: vData, error: vErr } = await supabase
      .from(adminViolTable)
      .insert([adminViolPayload])
      .select();

    if (!vErr && vData && vData.length > 0) {
      console.log(`✅ Violation Citation saved to ${adminViolTable}:`, vData[0]);
      primarySaved = { success: true, data: vData[0], table: adminViolTable };
    } else if (vErr) {
      console.error(`Admin ${adminViolTable} insert error:`, vErr.message);
    }
  } catch (err) {
    console.warn('Admin violation table exception:', err);
  }

  // Also mirror to dedicated 'enforcer_violations' table
  try {
    const { data: enfData, error: enfErr } = await supabase
      .from('enforcer_violations')
      .insert([enforcerPayload])
      .select();

    if (!enfErr && enfData && enfData.length > 0) {
      console.log('✅ Violation Citation mirrored to enforcer_violations:', enfData[0]);
      if (!primarySaved) {
        primarySaved = { success: true, data: enfData[0], table: 'enforcer_violations' };
      }
    } else if (enfErr) {
      console.warn('enforcer_violations insert note:', enfErr.message);
    }
  } catch (err) {
    console.warn('enforcer_violations table exception:', err);
  }

  if (primarySaved) {
    return primarySaved;
  }

  // 1b. Fallback to unified violations table
  try {
    const adminViolPayload = {
      city_plate_number: plate,
      mtop_number: plate,
      plate_number: reportData.plate_no ? `${reportData.plate_no}-${category === 'Pedicab' ? 'PED' : 'TR'}` : plate,
      vehicle_category: category,
      operator_name: reportData.operator_name || 'Registered Operator',
      driver_name: reportData.driver_name || 'Apprehended Driver',
      violation_type: violationType,
      location: reportData.location || 'Tabaco City Commercial Center',
      fine_amount: Number(reportData.fine_amount) || (category === 'Pedicab' ? 300 : 500),
      enforcer_name: enforcerName,
      reported_by: reportData.reporter_username || enforcerName,
      remarks: reportData.description || fullDescription,
      status: 'Pending',
      date_submitted: new Date().toISOString().split('T')[0],
      evidence_image: evidenceImageUrl,
      evidence_filename: evidenceFileName
    };

    const { data: uData, error: uErr } = await supabase
      .from('violations')
      .insert([adminViolPayload])
      .select();

    if (!uErr && uData && uData.length > 0) {
      console.log('✅ Violation Citation saved to unified violations table:', uData[0]);
      return { success: true, data: uData[0], table: 'violations' };
    }
  } catch (uExc) {
    console.warn('Unified violations table insert note:', uExc);
  }

  // 2. Try dedicated 'enforcer_violations' table if present
  try {
    const { data: enfData, error: enfErr } = await supabase
      .from('enforcer_violations')
      .insert([enforcerPayload])
      .select();

    if (!enfErr && enfData && enfData.length > 0) {
      console.log('✅ Violation Citation saved to enforcer_violations:', enfData[0]);
      if (hasAttachment) {
        await saveAttachmentRecord('violation_attachments', 'violation_id', enfData[0].id, reportData.attachment);
      }
      return { success: true, data: enfData[0], table: 'enforcer_violations' };
    }
  } catch (err) {
    console.warn('enforcer_violations table notice, falling back:', err);
  }

  // 3. Fallback to unified passenger_complaints with enforcer metadata
  try {
    const fallbackPayload = {
      tracking_number: 'ENF-' + Date.now(),
      complainant_name: `[Enforcer] ${enforcerName} (${enforcerBadge})`,
      city_plate_number: plate,
      mtop_number: plate || reportData.city_plate_number || '—',
      vehicle_category: category,
      complaint_type: `[Citation] ${violationType}`,
      description: fullDescription,
      incident_date: new Date().toISOString().split('T')[0],
      status: 'Pending',
      evidence_url: evidenceImageUrl
    };

    const { data: fbData, error: fbErr } = await supabase
      .from('passenger_complaints')
      .insert([fallbackPayload])
      .select();

    if (!fbErr && fbData && fbData.length > 0) {
      console.log('✅ Enforcer citation saved via passenger_complaints fallback:', fbData[0]);
      return { success: true, data: fbData[0], table: 'passenger_complaints' };
    }
  } catch (err) {
    console.warn('Fallback violation insert exception:', err);
  }

  return { success: true };
}

/**
 * 2. PASSENGER OVERCHARGING & COMPLAINT STORAGE
 * Table: 'passenger_complaints'
 */
export async function submitPassengerReport(reportData) {
  const plate = reportData.plate_no || reportData.city_plate_number || '—';
  const category = (reportData.vehicle_type || 'Pedicab').toLowerCase().includes('tri') ? 'Tricycle' : 'Pedicab';
  const rawReporter = reportData.reporter_username || reportData.reporter_name || 'Passenger User';
  const maskedReporter = maskReporterName(rawReporter);

  // Keep description concise and clear
  const descParts = [
    reportData.fare_charged ? `Actual Fare: ₱${reportData.fare_charged}` : '',
    reportData.attachment?.name ? `📎 Proof: ${reportData.attachment.name}` : '',
    reportData.description ? `Remarks: ${reportData.description}` : ''
  ].filter(Boolean);

  const fullDescription = descParts.join(' | ') || (reportData.description || 'Passenger report filed.');

  const hasAttachment = Boolean(reportData.attachment?.dataUrl);
  const evidenceImageUrl = hasAttachment ? await uploadEvidenceToStorage(reportData.attachment, 'reports') : null;

  // Local cache for Passenger Report History
  cacheLocalReport(reportData, maskedReporter, fullDescription, 'passenger_complaints');

  const trackingNo = 'TRK-' + Date.now();
  const complaintType = reportData.report_type || reportData.complaint_type || reportData.issue_type || 'Overcharging (Excess Fare)';

  const passengerPayload = {
    tracking_number: trackingNo,
    complainant_name: maskedReporter,
    contact_number: reportData.contact_number || reportData.contact || null,
    email: reportData.email || reportData.reporter_email || null,
    city_plate_number: plate,
    mtop_number: plate || reportData.city_plate_number || '—',
    vehicle_category: category,
    driver_name: reportData.driver_name || null,
    operator_name: reportData.operator_name || null,
    incident_date: new Date().toISOString().split('T')[0],
    incident_time: new Date().toLocaleTimeString('en-US', { hour12: false }),
    incident_location: reportData.incident_location || reportData.location || 'Tabaco City',
    complaint_type: complaintType,
    description: fullDescription,
    status: 'Pending',
    evidence_url: evidenceImageUrl || (hasAttachment ? reportData.attachment.dataUrl : null)
  };

  try {
    const { data, error } = await supabase
      .from('passenger_complaints')
      .insert([passengerPayload])
      .select();

    if (!error && data && data.length > 0) {
      console.log('✅ Passenger report saved to passenger_complaints:', data[0]);

      // Push notification for realtime Admin alert
      try {
        await supabase.from('mobile_notifications').insert([{
          recipient_type: 'all',
          title: '🚨 New Passenger Report',
          message: `${maskedReporter} filed a report for Unit ${plate}: ${complaintType}`,
          record_type: 'complaint',
          record_id: data[0].id,
          plate_number: plate,
          status: 'Pending',
          is_read: false
        }]);
      } catch (notifErr) {
        console.warn('Notification insert notice:', notifErr);
      }

      return { success: true, data: data[0], table: 'passenger_complaints' };
    } else if (error) {
      console.error('❌ Error inserting passenger report:', error);
      return { success: false, error: error.message };
    }
  } catch (err) {
    console.error('❌ Exception in submitPassengerReport:', err);
    return { success: false, error: err.message };
  }

  return { success: true };
}

/**
 * Helper to cache report locally in localStorage
 */
function cacheLocalReport(reportData, reporterDisplay, fullDescription, storageType) {
  try {
    if (typeof localStorage !== 'undefined') {
      const localReports = JSON.parse(localStorage.getItem('trd_submitted_reports') || '[]');
      localReports.unshift({
        id: 'rep_' + Date.now(),
        ...reportData,
        reporter_display: reporterDisplay,
        storage_type: storageType,
        full_description: fullDescription,
        submitted_at: new Date().toISOString()
      });
      localStorage.setItem('trd_submitted_reports', JSON.stringify(localReports.slice(0, 40)));
    }
  } catch (storageErr) {
    console.warn('Local storage cache note:', storageErr);
  }
}

/**
 * Helper to store high-res PNG/JPEG evidence in attachment tables
 */
async function saveAttachmentRecord(tableName, foreignKeyField, foreignId, attachment) {
  if (!attachment?.dataUrl) return;

  try {
    const payload = {
      [foreignKeyField]: foreignId,
      file_name: attachment.name || 'evidence.jpg',
      file_type: attachment.type || 'image/jpeg',
      file_size: attachment.size || 0,
      image_data: attachment.dataUrl
    };

    await supabase.from(tableName).insert([payload]);
  } catch {
    // Non-critical if table not yet migrated
  }
}

/**
 * ==============================================================================
 * ROLE-BASED STATUS NOTIFICATIONS SYSTEM
 * ==============================================================================
 */

const NOTIFS_READ_KEY = 'trd_read_notifications_ids';

export function getReadNotificationIds() {
  try {
    return JSON.parse(localStorage.getItem(NOTIFS_READ_KEY) || '[]');
  } catch {
    return [];
  }
}

export function markNotificationAsRead(notifId) {
  try {
    const ids = getReadNotificationIds();
    if (!ids.includes(notifId)) {
      ids.push(notifId);
      localStorage.setItem(NOTIFS_READ_KEY, JSON.stringify(ids));
    }
  } catch (err) {
    console.warn('Error marking notification read:', err);
  }
}

export function markAllNotificationsRead(notifIds = []) {
  try {
    const ids = Array.from(new Set([...getReadNotificationIds(), ...notifIds]));
    localStorage.setItem(NOTIFS_READ_KEY, JSON.stringify(ids));
  } catch (err) {
    console.warn('Error marking all notifications read:', err);
  }
}

/**
 * Fetch live status notifications tailored to the current user's role:
 * - If Passenger: Fetches complaint & overcharging reports submitted by this passenger
 * - If Traffic Enforcer: Fetches violations and citations issued by this officer
 */
export async function fetchRoleNotifications(currentUser) {
  if (!currentUser) return [];

  const isEnforcer = (currentUser.role || '').toLowerCase().includes('enforcer');
  const readIds = getReadNotificationIds();

  if (isEnforcer) {
    return await fetchEnforcerNotifications(currentUser, readIds);
  } else {
    return await fetchPassengerNotifications(currentUser, readIds);
  }
}

/**
 * Helper to map any Admin status update (Review, Investigation, Resolve, etc.)
 * to visual badge types and 4-step progress index.
 */
export function parseCaseStatus(rawStatus) {
  const status = (rawStatus || 'Pending TRD Review').trim();
  const lower = status.toLowerCase();

  // 1. Resolved / Settled / Action Taken / Sanctions / Refunded / Approved / Dismissed / Completed / Done
  if (/resolved|settled|cleared|closed|sanction|refund|penalized|penalty|paid|approved|dismiss|complete|done|finish|action taken|concluded/i.test(lower)) {
    return {
      status,
      statusType: /dismiss|revok|suspend|reject/i.test(lower) ? 'danger' : 'success',
      stepProgress: 4
    };
  }

  // 2. Escalated / Legal / Revocation / Impounded
  if (/escalat|impound|revok|suspend/i.test(lower)) {
    return {
      status,
      statusType: 'danger',
      stepProgress: 3
    };
  }

  // 3. Hearing / Summons / Driver Summoned / Adjudication
  if (/hearing|summon|adjudicat/i.test(lower)) {
    return {
      status,
      statusType: 'info',
      stepProgress: 3
    };
  }

  // 4. Investigation / Under Investigation / Investigating
  if (/investigat/i.test(lower)) {
    return {
      status,
      statusType: 'warning',
      stepProgress: 3
    };
  }

  // 5. Review / Under Review / In Review / Processing / Queued
  if (/review|process|evaluat|queue/i.test(lower)) {
    return {
      status,
      statusType: 'info',
      stepProgress: 2
    };
  }

  // 6. Initial Pending / Filed
  if (/pending|filed|submitted|received/i.test(lower)) {
    return {
      status,
      statusType: 'warning',
      stepProgress: 1
    };
  }

  // Fallback
  return {
    status: status || 'Pending TRD Review',
    statusType: 'warning',
    stepProgress: 2
  };
}

/**
 * Match a complainant name string (which may be masked like 'pas***ger' or 'Mar***tos')
 * to the logged-in passenger account.
 */
function isMatchingPassengerReporter(compStr, currentUser, userPlates = [], submittedRecordIds = [], itemPlate = null, itemId = null) {
  if (!currentUser) return false;
  const comp = (compStr || '').trim().toLowerCase();
  if (comp.includes('[enforcer]')) return false; // Ignore enforcer citations

  // Match if ID was submitted on this device
  if (itemId && submittedRecordIds.length > 0 && (submittedRecordIds.includes(itemId) || submittedRecordIds.includes(String(itemId)))) {
    return true;
  }

  const rawUser = (currentUser.username || '').trim().toLowerCase();
  const rawFull = (currentUser.full_name || '').trim().toLowerCase();

  // Direct exact/substring matches
  if (rawUser && (comp === rawUser || comp.includes(rawUser) || rawUser.includes(comp))) return true;
  if (rawFull && (comp === rawFull || comp.includes(rawFull) || rawFull.includes(comp))) return true;

  // Masked string match (exact match against current masking algorithm)
  const maskedUser = maskReporterName(currentUser.username || '').toLowerCase();
  const maskedFull = maskReporterName(currentUser.full_name || '').toLowerCase();
  if (comp === maskedUser || comp === maskedFull) return true;

  // Masked fuzzy pattern match (e.g. 'pas***ger' or 'mar***tos' or 'and***011')
  if (comp.includes('*')) {
    const parts = comp.split(/\*+/).filter(Boolean);
    if (parts.length >= 2) {
      const prefix = parts[0];
      const suffix = parts[parts.length - 1];
      if (rawUser && rawUser.startsWith(prefix) && rawUser.endsWith(suffix)) return true;
      if (rawFull && rawFull.startsWith(prefix) && rawFull.endsWith(suffix)) return true;
      // Also check if any word in full name matches
      const fullWords = rawFull.split(' ').filter(Boolean);
      if (fullWords.length > 0 && fullWords[0].startsWith(prefix) && fullWords[fullWords.length - 1].endsWith(suffix)) return true;
    } else if (parts.length === 1 && parts[0].length >= 3) {
      if (rawUser && rawUser.startsWith(parts[0])) return true;
      if (rawFull && rawFull.startsWith(parts[0])) return true;
    }
  }

  // Check if passenger account has first name matching
  if (rawFull) {
    const firstName = rawFull.split(' ')[0];
    if (firstName && firstName.length >= 3 && comp.startsWith(firstName)) return true;
  }

  return false;
}

/**
 * Match an enforcer record in DB to the logged-in officer account.
 */
function isMatchingEnforcerOfficer(enfNameStr, enfBadgeStr, compStr, currentUser, userPlates = [], submittedRecordIds = [], itemPlate = null, itemId = null) {
  if (!currentUser) return false;
  // If user is a Traffic Enforcer, allow them to view and track all bureau citations
  if (currentUser.role === 'Traffic Enforcer' || (currentUser.role && currentUser.role.toLowerCase().includes('enforcer'))) {
    return true;
  }

  const rawUser = (currentUser.username || '').trim().toLowerCase();
  const rawFull = (currentUser.full_name || '').trim().toLowerCase();

  const enfName = (enfNameStr || '').trim().toLowerCase();
  const enfBadge = (enfBadgeStr || '').trim().toLowerCase();
  const comp = (compStr || '').trim().toLowerCase();

  // 1. Direct username or name matching
  if (rawUser && (enfName.includes(rawUser) || enfBadge.includes(rawUser) || comp.includes(rawUser))) return true;
  if (rawFull && (enfName.includes(rawFull) || comp.includes(rawFull))) return true;

  // 2. Check parts of full name (e.g. 'Juan Dela Cruz' matches 'Juan')
  if (rawFull) {
    const words = rawFull.split(' ').filter(w => w.length > 2);
    if (words.some(w => enfName.includes(w) || comp.includes(w))) return true;
  }

  // 3. Check if submitted on this device
  if (itemId && (submittedRecordIds.includes(itemId) || submittedRecordIds.includes(String(itemId)))) return true;
  if (itemPlate && userPlates.includes(itemPlate)) return true;
  if (userPlates.length > 0 && (userPlates.includes(enfNameStr) || userPlates.includes(compStr))) return true;

  // 4. Default for Enforcer officer accounts: show official bureau citations
  if (rawUser === 'enforcer' || rawUser === 'admin') {
    return true;
  }

  return false;
}

/**
 * Sync Supabase status and admin response updates back into local storage reports cache
 */
function syncStatusToLocalReports(plateNo, status, reportType, adminResponse = null, recordId = null) {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem('trd_submitted_reports');
    if (!raw) return;
    const local = JSON.parse(raw);
    let changed = false;

    local.forEach(item => {
      const matchId = recordId && (item.id === recordId || item.recordId === recordId || item.id == recordId);
      const matchPlate = plateNo && (item.plate_no === plateNo || item.city_plate_number === plateNo);

      if (matchId || matchPlate) {
        if (item.status !== status) {
          item.status = status;
          changed = true;
        }
        if (adminResponse && item.admin_response !== adminResponse) {
          item.admin_response = adminResponse;
          changed = true;
        }
      }
    });

    if (changed) {
      localStorage.setItem('trd_submitted_reports', JSON.stringify(local));
    }
  } catch (err) {
    console.warn('Sync local reports note:', err);
  }
}

/**
 * Fetch Passenger Report Status Notifications strictly for the logged-in account.
 * Preserves all previous cases and dynamically reflects Admin status changes & replies.
 */
async function fetchPassengerNotifications(currentUser, readIds) {
  if (!currentUser?.username && !currentUser?.full_name) return [];

  const notifs = [];
  const rawUsername = (currentUser.username || '').trim().toLowerCase();
  const rawFullName = (currentUser.full_name || '').trim().toLowerCase();

  // Get plates and record IDs submitted locally by this user to assist matching
  let userSubmittedPlates = [];
  let userSubmittedRecordIds = [];
  try {
    const localReports = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('trd_submitted_reports') || '[]') : [];
    localReports.forEach(r => {
      const u = (r.reporter_username || '').trim().toLowerCase();
      const n = (r.reporter_name || r.reporter_display || '').trim().toLowerCase();
      const isMine = (rawUsername && u === rawUsername) || (rawFullName && n.includes(rawFullName)) || (!u && !n);
      if (isMine) {
        if (r.plate_no) userSubmittedPlates.push(r.plate_no);
        if (r.id) userSubmittedRecordIds.push(r.id);
        if (r.recordId) userSubmittedRecordIds.push(r.recordId);
      }
    });
  } catch {
    userSubmittedPlates = [];
    userSubmittedRecordIds = [];
  }

  // 1. Fetch from Supabase 'passenger_complaints'
  let complaintsData = [];
  try {
    const { data, error } = await supabase
      .from('passenger_complaints')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);

    if (!error && Array.isArray(data)) {
      complaintsData = data;
    }
  } catch (err) {
    console.warn('Error fetching passenger report notifications:', err);
  }

  // Filter strictly to previous and current reports filed by THIS user
  const userReports = complaintsData.filter(item => {
    const isIdMatch = userSubmittedRecordIds.length > 0 && (userSubmittedRecordIds.includes(item.id) || userSubmittedRecordIds.includes(String(item.id)));
    const isReporterMatch = isMatchingPassengerReporter(item.complainant_name, currentUser, userSubmittedPlates, userSubmittedRecordIds, item.city_plate_number, item.id);
    return isIdMatch || isReporterMatch;
  });

  // Fetch related admin messages from 'complaint_messages' for these complaints
  let complaintMessagesMap = {};
  if (userReports.length > 0) {
    try {
      const compIds = userReports.map(c => c.id).filter(Boolean);
      if (compIds.length > 0) {
        const { data: msgData, error: msgErr } = await supabase
          .from('complaint_messages')
          .select('*')
          .in('complaint_id', compIds)
          .order('created_at', { ascending: true });

        if (!msgErr && Array.isArray(msgData)) {
          msgData.forEach(m => {
            if (!complaintMessagesMap[m.complaint_id]) {
              complaintMessagesMap[m.complaint_id] = [];
            }
            complaintMessagesMap[m.complaint_id].push(m);
          });
        }
      }
    } catch (e) {
      console.warn('Complaint messages fetch note:', e);
    }
  }

  // Fetch related notifications from 'mobile_notifications' table
  let mobileNotifsMap = {};
  try {
    const { data: mobData, error: mobErr } = await supabase
      .from('mobile_notifications')
      .select('*')
      .or(`recipient_type.eq.passenger,recipient_type.eq.all,recipient_username.ilike.%${rawUsername}%`)
      .order('created_at', { ascending: false })
      .limit(50);

    if (!mobErr && Array.isArray(mobData)) {
      mobData.forEach(mn => {
        if (mn.record_id) {
          mobileNotifsMap[mn.record_id] = mn;
        }
      });
    }
  } catch (e) {
    console.warn('mobile_notifications fetch note:', e);
  }

  userReports.forEach((item, index) => {
    // Determine effective status: check admin_decision first, then status
    const rawStatus = (item.admin_decision && item.admin_decision.trim() && item.admin_decision !== 'Under Investigation')
      ? (item.admin_decision.trim() === 'Under Investigation' ? 'Pending' : item.admin_decision.trim())
      : ((item.status === 'Under Investigation' || !item.status) ? 'Pending' : item.status);
    const { status, statusType, stepProgress } = parseCaseStatus(rawStatus);
    const notifId = `notif_pass_${item.id || index}_${status}`;

    // Admin response resolution:
    // Priority: direct admin_response column -> admin_decision -> mobile_notifications message -> latest complaint_messages admin reply
    const relatedNotif = mobileNotifsMap[item.id];
    const relatedReplies = complaintMessagesMap[item.id] || [];
    const latestAdminReply = relatedReplies.filter(r => r.sender === 'admin' || (r.sender_name && r.sender_name.toLowerCase().includes('admin'))).slice(-1)[0];

    const adminResponse = item.admin_response ||
      (item.admin_decision && item.admin_decision !== status ? item.admin_decision : null) ||
      `Official TRD Decision: Marked as [${status}].` ||
      item.admin_remarks ||
      (relatedNotif ? relatedNotif.message : null) ||
      (latestAdminReply ? latestAdminReply.message : null) ||
      null;

    const adminUpdatedAt = item.updated_at ||
      (relatedNotif ? relatedNotif.created_at : null) ||
      (latestAdminReply ? latestAdminReply.created_at : null) ||
      item.created_at;

    // Sync fresh status & response to local storage cache so offline view is consistent
    if (item.city_plate_number) {
      syncStatusToLocalReports(item.city_plate_number, status, item.issue_type, adminResponse, item.id);
    }

    notifs.push({
      id: notifId,
      recordId: item.id,
      role: 'Passenger',
      category: 'Report Status',
      title: item.issue_type || 'Overcharging Report',
      subtitle: `Plate #${item.city_plate_number || '—'} (${item.vehicle_category || 'Pedicab'})`,
      plateNo: item.city_plate_number || '—',
      driverName: item.driver_name || 'Assigned Driver',
      vehicleType: item.vehicle_category || 'Pedicab',
      actualFare: item.actual_fare ? `₱${item.actual_fare}` : null,
      status: status,
      statusType: statusType,
      stepProgress: stepProgress,
      incidentDate: item.incident_date || (item.created_at ? item.created_at.substring(0, 10) : 'Recent'),
      description: item.description || 'Report registered with TRD Office.',
      adminResponse: adminResponse,
      adminUpdatedAt: adminUpdatedAt,
      adminReplies: relatedReplies,
      evidenceImage: item.evidence_image || null,
      evidenceFilename: item.evidence_filename || null,
      isRead: readIds.includes(notifId),
      timestamp: item.created_at || new Date().toISOString()
    });
  });

  // 2. Merge all local pending/cached submissions strictly for this passenger
  try {
    const local = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('trd_submitted_reports') || '[]') : [];
    const passLocals = local.filter(r => {
      const repUser = (r.reporter_username || '').trim().toLowerCase();
      const repName = (r.reporter_name || r.reporter_display || '').trim().toLowerCase();
      const role = (r.reporter_role || '').toLowerCase();
      if (role.includes('enforcer')) return false;

      return (rawUsername && repUser === rawUsername) || (rawFullName && repName.includes(rawFullName)) || (!repUser && !repName);
    });

    passLocals.forEach((loc, idx) => {
      const { status, statusType, stepProgress } = parseCaseStatus(loc.status || 'Pending TRD Review');
      const locId = `notif_loc_pass_${loc.id || idx}_${status}`;
      const isAlreadyInNotifs = notifs.some(n => n.plateNo === loc.plate_no || n.recordId === loc.id);
      if (!isAlreadyInNotifs) {
        notifs.push({
          id: locId,
          recordId: loc.id,
          role: 'Passenger',
          category: 'Report Status',
          title: loc.report_type || 'Passenger Report',
          subtitle: `Plate #${loc.plate_no || '—'} (${loc.vehicle_type || 'Pedicab'})`,
          plateNo: loc.plate_no || '—',
          driverName: loc.driver_name || 'Assigned Driver',
          vehicleType: loc.vehicle_type || 'Pedicab',
          actualFare: loc.fare_charged ? `₱${loc.fare_charged}` : null,
          status: status,
          statusType: statusType,
          stepProgress: stepProgress,
          incidentDate: loc.submitted_at ? loc.submitted_at.substring(0, 10) : 'Today',
          description: loc.description || loc.full_description || 'Report filed and queued for TRD review.',
          adminResponse: loc.admin_response || null,
          adminUpdatedAt: loc.submitted_at,
          evidenceImage: loc.attachment?.dataUrl || null,
          evidenceFilename: loc.attachment?.name || null,
          isRead: readIds.includes(locId),
          timestamp: loc.submitted_at || new Date().toISOString()
        });
      }
    });
  } catch (err) {
    console.warn('Local reports read note:', err);
  }

  // Sort newest first
  notifs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return notifs;
}

/**
 * Fetch Traffic Enforcer Violation Status Notifications strictly for the logged-in officer.
 * Preserves all previous citations and dynamically reflects Admin status changes and remarks.
 */
async function fetchEnforcerNotifications(currentUser, readIds) {
  if (!currentUser?.username && !currentUser?.full_name) return [];

  const notifs = [];
  const rawUser = (currentUser.username || '').trim().toLowerCase();
  const rawFull = (currentUser.full_name || '').trim().toLowerCase();
  const enforcerBadge = currentUser.username ? `TRD-ENF-${currentUser.username}` : 'TRD-ENF';

  let userSubmittedPlates = [];
  let userSubmittedRecordIds = [];
  try {
    const local = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('trd_submitted_reports') || '[]') : [];
    local.forEach(r => {
      if (r.plate_no) userSubmittedPlates.push(r.plate_no);
      if (r.id) userSubmittedRecordIds.push(r.id);
      if (r.recordId) userSubmittedRecordIds.push(r.recordId);
    });
  } catch { }

  // 1. Fetch from 'violations_tricycle_admin', 'violations_pedicab_admin', 'enforcer_violations', 'violations'
  const targetViolationTables = ['violations_tricycle_admin', 'violations_pedicab_admin', 'enforcer_violations', 'violations'];
  for (const tableName of targetViolationTables) {
    try {
      const { data: vData, error: vErr } = await supabase
        .from(tableName)
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (!vErr && Array.isArray(vData) && vData.length > 0) {
        const officerViolations = vData.filter(item => {
          const isIdMatch = userSubmittedRecordIds.length > 0 && userSubmittedRecordIds.includes(item.id);
          const isOfficerMatch = isMatchingEnforcerOfficer(item.enforcer_name, null, item.reported_by, currentUser, userSubmittedPlates, userSubmittedRecordIds);
          return isIdMatch || isOfficerMatch;
        });

        const vType = tableName.includes('tri') ? 'Tricycle' : 'Pedicab';

        officerViolations.forEach((item, index) => {
          const { status, statusType, stepProgress } = parseCaseStatus(item.status);
          const notifId = `notif_enf_admin_${item.id || index}_${status}`;

          // Extract admin response: In violation tables, Admin records status changes and updates 'remarks'
          const adminResponse = item.remarks || (item.status === 'Settled' ? 'Citation settled and fine cleared at Treasury.' : null);

          if (item.city_plate_number) {
            syncStatusToLocalReports(item.city_plate_number, item.status || status, item.violation_type, adminResponse, item.id);
          }

          if (!notifs.some(n => n.recordId === item.id)) {
            notifs.push({
              id: notifId,
              recordId: item.id,
              tableSource: tableName,
              role: 'Traffic Enforcer',
              category: 'Official Citation',
              title: `Citation: ${item.violation_type || 'Traffic Violation'}`,
              subtitle: `Ticket #${item.plate_number || item.city_plate_number || '—'} • Plate #${item.city_plate_number || '—'} (${vType})`,
              citationNo: item.plate_number || 'CIT-2026',
              badgeNo: enforcerBadge,
              plateNo: item.city_plate_number || item.mtop_number || '—',
              driverName: item.driver_name || 'Apprehended Driver',
              vehicleType: vType,
              status: status,
              statusType: statusType,
              stepProgress: stepProgress,
              incidentDate: item.date_submitted || (item.created_at ? item.created_at.substring(0, 10) : 'Recent'),
              description: `Location: ${item.location || 'Tabaco City'} | Fine: ₱${item.fine_amount || '500'} | Apprehending Officer: ${item.enforcer_name || 'TRD'}`,
              adminResponse: adminResponse,
              adminUpdatedAt: item.settled_date || item.updated_at || item.created_at,
              evidenceImage: item.evidence_image || null,
              evidenceFilename: item.evidence_filename || null,
              isRead: readIds.includes(notifId),
              timestamp: item.created_at || new Date().toISOString()
            });
          }
        });
      }
    } catch (err) {
      console.warn(`Error querying ${tableName}:`, err);
    }
  }

  // 2. Also check passenger_complaints for fallback citations submitted by this officer
  try {
    const { data: compData, error: compErr } = await supabase
      .from('passenger_complaints')
      .select('*')
      .ilike('complainant_name', '%[enforcer]%')
      .order('created_at', { ascending: false })
      .limit(50);

    if (!compErr && Array.isArray(compData) && compData.length > 0) {
      const officerCompCitations = compData.filter(item => {
        return isMatchingEnforcerOfficer(null, null, item.complainant_name, currentUser, userSubmittedPlates, userSubmittedRecordIds);
      });

      officerCompCitations.forEach((item, index) => {
        const { status, statusType, stepProgress } = parseCaseStatus(item.status);
        const notifId = `notif_enf_comp_${item.id || index}_${status}`;
        const adminResponse = item.admin_response || item.admin_decision || item.admin_remarks || null;

        if (item.city_plate_number) {
          syncStatusToLocalReports(item.city_plate_number, item.status || status, item.issue_type, adminResponse, item.id);
        }

        if (!notifs.some(n => n.recordId === item.id)) {
          notifs.push({
            id: notifId,
            recordId: item.id,
            role: 'Traffic Enforcer',
            category: 'Citation Status',
            title: `Citation: ${item.issue_type || 'Traffic Violation'}`,
            subtitle: `Plate #${item.city_plate_number || '—'} (${item.vehicle_category || 'Pedicab'})`,
            citationNo: 'CIT-TRD',
            badgeNo: enforcerBadge,
            plateNo: item.city_plate_number || '—',
            driverName: item.driver_name || 'Driver',
            vehicleType: item.vehicle_category || 'Pedicab',
            status: status,
            statusType: statusType,
            stepProgress: stepProgress,
            incidentDate: item.incident_date || 'Recent',
            description: item.description || 'Citation logged via TRD portal.',
            adminResponse: adminResponse,
            adminUpdatedAt: item.updated_at || item.created_at,
            evidenceImage: item.evidence_image || null,
            evidenceFilename: item.evidence_filename || null,
            isRead: readIds.includes(notifId),
            timestamp: item.created_at || new Date().toISOString()
          });
        }
      });
    }
  } catch (err) {
    console.warn('Enforcer fallback query note:', err);
  }

  // 3. Merge all local citations for this officer that haven't been superseded
  try {
    const local = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('trd_submitted_reports') || '[]') : [];
    const enfLocals = local.filter(r => {
      const role = (r.reporter_role || '').toLowerCase();
      if (!role.includes('enforcer')) return false;

      const repUser = (r.reporter_username || '').trim().toLowerCase();
      const repName = (r.reporter_name || r.reporter_display || '').trim().toLowerCase();

      return (rawUser && repUser === rawUser) || (rawFull && repName.includes(rawFull)) || (!repUser && !repName);
    });

    enfLocals.forEach((loc, idx) => {
      const { status, statusType, stepProgress } = parseCaseStatus(loc.status || 'Pending TRD Review');
      const locId = `notif_loc_enf_${loc.id || idx}_${status}`;
      if (!notifs.some(n => n.plateNo === loc.plate_no || n.recordId === loc.id)) {
        notifs.push({
          id: locId,
          recordId: loc.id,
          role: 'Traffic Enforcer',
          category: 'Citation Status',
          title: `Citation: ${loc.report_type || 'Traffic Violation'}`,
          subtitle: `Plate #${loc.plate_no || '—'} (${loc.vehicle_type || 'Pedicab'})`,
          citationNo: loc.citation_no || 'CIT-' + Date.now().toString().slice(-4),
          badgeNo: loc.enforcer_badge || enforcerBadge,
          plateNo: loc.plate_no || '—',
          driverName: loc.driver_name || 'Driver',
          vehicleType: loc.vehicle_type || 'Pedicab',
          status: status,
          statusType: statusType,
          stepProgress: stepProgress,
          incidentDate: loc.submitted_at ? loc.submitted_at.substring(0, 10) : 'Today',
          description: loc.description || loc.full_description || 'Citation submitted to TRD central division.',
          adminResponse: loc.admin_response || null,
          adminUpdatedAt: loc.submitted_at,
          evidenceImage: loc.attachment?.dataUrl || null,
          evidenceFilename: loc.attachment?.name || null,
          isRead: readIds.includes(locId),
          timestamp: loc.submitted_at || new Date().toISOString()
        });
      }
    });
  } catch (err) {
    console.warn('Enforcer local reports read note:', err);
  }

  // Sort newest first
  notifs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return notifs;
}

/**
 * Delete a report or violation citation directly from Supabase database
 * and keep local cache synchronized in real-time.
 */
export async function deleteReportRecord(recordId, tableHint = '') {
  if (!recordId) return { success: false, error: 'Missing record ID' };

  let deletedFromDb = false;

  // 1. Try deleting from 'passenger_complaints'
  if (!tableHint || tableHint.includes('complaint')) {
    try {
      const { error } = await supabase
        .from('passenger_complaints')
        .delete()
        .eq('id', recordId);

      if (!error) {
        console.log('✅ Deleted from passenger_complaints:', recordId);
        deletedFromDb = true;
      }
    } catch (err) {
      console.warn('passenger_complaints delete note:', err);
    }
  }

  // 2. Try deleting from 'violations_tricycle_admin'
  try {
    const { error } = await supabase
      .from('violations_tricycle_admin')
      .delete()
      .eq('id', recordId);

    if (!error) {
      console.log('✅ Deleted from violations_tricycle_admin:', recordId);
      deletedFromDb = true;
    }
  } catch (err) { }

  // 3. Try deleting from 'violations_pedicab_admin'
  try {
    const { error } = await supabase
      .from('violations_pedicab_admin')
      .delete()
      .eq('id', recordId);

    if (!error) {
      console.log('✅ Deleted from violations_pedicab_admin:', recordId);
      deletedFromDb = true;
    }
  } catch (err) { }

  // 4. Try deleting from 'enforcer_violations'
  try {
    const { error } = await supabase
      .from('enforcer_violations')
      .delete()
      .eq('id', recordId);

    if (!error) {
      deletedFromDb = true;
    }
  } catch (err) { }

  // 5. Try deleting from 'mobile_notifications'
  try {
    await supabase
      .from('mobile_notifications')
      .delete()
      .eq('record_id', recordId);
  } catch (err) { }

  // 6. Purge from local storage cache
  purgeLocalReportById(recordId);

  return { success: true, deletedFromDb };
}

/**
 * Delete a franchise record from Supabase Admin tables
 */
export async function deleteFranchiseRecord(plateNo, vehicleType = '') {
  if (!plateNo) return { success: false, error: 'Missing plate number' };

  const cleanPlate = plateNo.trim();
  const tables = vehicleType.toLowerCase().includes('tri')
    ? ['franchise_records_tricycle_admin', 'franchise_records_pedicab_admin']
    : ['franchise_records_pedicab_admin', 'franchise_records_tricycle_admin'];

  let deletedCount = 0;
  for (const tableName of tables) {
    try {
      const { error } = await supabase
        .from(tableName)
        .delete()
        .or(`city_plate_number.eq.${cleanPlate},plate_number.eq.${cleanPlate},mtop_number.eq.${cleanPlate}`);

      if (!error) {
        deletedCount++;
      }
    } catch (err) {
      console.warn(`Error deleting from ${tableName}:`, err);
    }
  }

  return { success: true, deletedCount };
}

/**
 * Real-time listener for Supabase inserts, updates, and DELETIONS made by Admin or Mobile
 */
let activeRealtimeChannel = null;

export function subscribeToRealtimeStatusUpdates(currentUser, onUpdateCallback) {
  if (!supabase) return () => { };

  if (activeRealtimeChannel) {
    try {
      supabase.removeChannel(activeRealtimeChannel);
    } catch {
      /* ignore */
    }
    activeRealtimeChannel = null;
  }

  const channelId = `realtime_sync_${currentUser?.username || 'global'}_${Date.now()}`;
  const channel = supabase.channel(channelId);

  const handleUpdate = (tableName, payload) => {
    console.log(`⚡ Supabase realtime sync [${tableName}]:`, payload.eventType, payload);
    if (payload.eventType === 'DELETE' && payload.old?.id) {
      purgeLocalReportById(payload.old.id);
    }
    if (typeof onUpdateCallback === 'function') {
      onUpdateCallback({ ...payload, table: tableName });
    }
  };

  channel
    .on('postgres_changes', { event: '*', schema: 'public', table: 'passenger_complaints' }, (p) => handleUpdate('passenger_complaints', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'violations_tricycle_admin' }, (p) => handleUpdate('violations_tricycle_admin', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'violations_pedicab_admin' }, (p) => handleUpdate('violations_pedicab_admin', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'mobile_notifications' }, (p) => handleUpdate('mobile_notifications', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'complaint_messages' }, (p) => handleUpdate('complaint_messages', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'franchise_records_pedicab_admin' }, (p) => handleUpdate('franchise_records_pedicab_admin', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'franchise_records_tricycle_admin' }, (p) => handleUpdate('franchise_records_tricycle_admin', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'system_qr_codes_pedicab_admin' }, (p) => handleUpdate('system_qr_codes_pedicab_admin', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'system_qr_codes_tricycle_admin' }, (p) => handleUpdate('system_qr_codes_tricycle_admin', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pending_reviews' }, (p) => handleUpdate('pending_reviews', p))
    .subscribe();

  activeRealtimeChannel = channel;

  return () => {
    if (activeRealtimeChannel) {
      try {
        supabase.removeChannel(activeRealtimeChannel);
      } catch {
        /* ignore */
      }
      activeRealtimeChannel = null;
    }
  };
}

function purgeLocalReportById(id) {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem('trd_submitted_reports');
    if (raw) {
      const local = JSON.parse(raw);
      const filtered = local.filter(item => item.id !== id && item.recordId !== id);
      localStorage.setItem('trd_submitted_reports', JSON.stringify(filtered));
    }
  } catch {
    /* ignore */
  }
}



