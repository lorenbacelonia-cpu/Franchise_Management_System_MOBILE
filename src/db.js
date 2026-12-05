/**
 * Tabaco City TRD - 100% Database-Driven Supabase Queries (Mobile Verifier)
 *
 * Strict Source-of-Truth Policy:
 * - Franchise & driver verification reads EXCLUSIVELY from Admin master tables
 *   (`franchise_records_tricycle_admin`, `franchise_records_pedicab_admin`).
 * - Never falls back to stale QR URL parameters, hardcoded source defaults, or localStorage caches.
 * - Mobile never modifies Admin master franchise records; citations and complaints
 *   re-verify against the live database before inserting so stale/fake values are never pushed to Admin.
 */
import { supabase } from './supabase.js';

/**
 * Helper to sanitize search terms
 */
function cleanSearchTerm(term) {
  if (!term || term === '—') return '';
  return String(term).trim().replace(/['"%_]/g, '');
}

/**
 * Purge any legacy localStorage report/franchise caches from older source versions
 */
export function purgeLegacyLocalCaches() {
  if (typeof localStorage === 'undefined') return;
  const legacyKeys = [
    'trd_submitted_reports',
    'scanverse_history_v1',
    'trd_cached_franchises',
    'trd_offline_records'
  ];
  for (const key of legacyKeys) {
    try {
      localStorage.removeItem(key);
    } catch { }
  }
}

/**
 * Normalizes an image source into a valid renderable URI.
 */
export function normalizeImageSrc(src) {
  if (!src || typeof src !== 'string') return null;
  const s = src.trim();
  if (!s || s === 'null' || s === 'undefined' || s === '—' || s === 'none' || s === 'TESTING' || s.length < 15) return null;
  if (s.startsWith('data:image/') || s.startsWith('http://') || s.startsWith('https://') || s.startsWith('blob:')) {
    return s;
  }
  if (s.startsWith('/9j/')) return `data:image/jpeg;base64,${s}`;
  if (s.startsWith('iVBORw0KGgo')) return `data:image/png;base64,${s}`;
  if (s.startsWith('R0lGOD')) return `data:image/gif;base64,${s}`;
  if (s.startsWith('UklGR')) return `data:image/webp;base64,${s}`;
  if (s.startsWith('PHN2Zy') || s.startsWith('PD94bWw')) return `data:image/svg+xml;base64,${s}`;
  if (s.length > 60 && /^[A-Za-z0-9+/=\s]+$/.test(s.slice(0, 100))) {
    return `data:image/jpeg;base64,${s.replace(/\s+/g, '')}`;
  }
  return s;
}

/**
 * Look up a franchise / driver record in Supabase strictly from Admin master tables:
 * - 'franchise_records_pedicab_admin'
 * - 'franchise_records_tricycle_admin'
 *
 * Returns the live database row or null if not registered / deleted in Admin DB.
 */
export async function fetchFranchiseByPlate(plateNo, rawText = '', driverIdHint = '') {
  if (!plateNo && !rawText && !driverIdHint) return null;

  const isPedicabHint = /pedicab|ped|\bp-\d/i.test(`${plateNo || ''} ${rawText || ''}`);
  const masterTables = isPedicabHint
    ? ['franchise_records_pedicab_admin', 'franchise_records_tricycle_admin']
    : ['franchise_records_tricycle_admin', 'franchise_records_pedicab_admin'];

  const candidateIds = new Set();
  const primaryPlates = new Set();
  const appNumbers = new Set();

  const addPlateCandidate = (val) => {
    const clean = cleanSearchTerm(val);
    if (!clean || clean.length < 1 || clean === 'null' || clean === 'undefined') return;

    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) {
      candidateIds.add(clean);
      return;
    }

    if (/^APP[-_ ]?/i.test(clean)) {
      appNumbers.add(clean);
      return;
    }

    if (/^[TPtp]?[-_ ]?\d{1,6}(?:[-_ ]?(?:TR|PED))?$/i.test(clean)) {
      const base = clean.replace(/[-_ ]?(?:TR|PED)$/i, '').trim();
      if (base) primaryPlates.add(base);
      primaryPlates.add(clean);
    }
  };

  if (driverIdHint) addPlateCandidate(driverIdHint);
  if (plateNo) addPlateCandidate(plateNo);

  // Extract strictly identifiers (UUID, plate, mtop, app_no) from QR URL or JSON if provided
  if (rawText && (rawText.startsWith('http://') || rawText.startsWith('https://') || rawText.includes('?'))) {
    try {
      const urlStr = rawText.startsWith('http') ? rawText : `http://dummy.local/?${rawText.split('?')[1] || rawText}`;
      const urlObj = new URL(urlStr);
      const qId = urlObj.searchParams.get('driver_id') || urlObj.searchParams.get('id');
      const qPlate = urlObj.searchParams.get('plate') || urlObj.searchParams.get('plate_no') || urlObj.searchParams.get('mtop');
      const qApp = urlObj.searchParams.get('app_no') || urlObj.searchParams.get('application_no');

      if (qId) addPlateCandidate(qId);
      if (qPlate) addPlateCandidate(qPlate);
      if (qApp) addPlateCandidate(qApp);
    } catch { }
  }

  if (rawText) {
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed.id || parsed.driver_id || parsed.driverId) {
          addPlateCandidate(parsed.id || parsed.driver_id || parsed.driverId);
        }
        if (parsed.plateNo || parsed.plate_no || parsed.plate || parsed.city_plate_number || parsed.mtop_number) {
          addPlateCandidate(parsed.plateNo || parsed.plate_no || parsed.plate || parsed.city_plate_number || parsed.mtop_number);
        }
        if (parsed.application_no || parsed.app_no || parsed.applicationNo) {
          addPlateCandidate(parsed.application_no || parsed.app_no || parsed.applicationNo);
        }
      }
    } catch { }
  }

  // Enrich photo from dedicated driver_photos table ONLY when a master record exists in DB
  const enrichPhotoFromDb = async (row) => {
    if (!row) return null;
    const hasPhoto = row.driver_photo || (Array.isArray(row.fare_matrix) && row.fare_matrix.some(x => x && (x.id === '__driver_photo__' || x.photo)));
    if (!hasPhoto) {
      const platesToCheck = Array.from(new Set([row.city_plate_number, row.mtop_number].filter(Boolean)));
      for (const p of platesToCheck) {
        try {
          const { data, error } = await supabase
            .from('driver_photos')
            .select('driver_photo')
            .or(`city_plate_number.eq.${p},mtop_number.eq.${p}`)
            .order('updated_at', { ascending: false })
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

  // Tier 0: Exact UUID `id` lookup in master tables (survives plate/category changes made by Admin)
  for (const id of candidateIds) {
    for (const tableName of masterTables) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .eq('id', id)
          .limit(1);
        if (!error && data && data.length > 0) {
          return await enrichPhotoFromDb({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 1: Exact plate / MTOP lookup in master tables
  for (const tableName of masterTables) {
    for (const plate of primaryPlates) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`city_plate_number.eq.${plate},mtop_number.eq.${plate},plate_number.eq.${plate}`)
          .limit(1);
        if (!error && data && data.length > 0) {
          return await enrichPhotoFromDb({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 1B: Case-insensitive exact plate match (without wildcard % substring collisions)
  for (const tableName of masterTables) {
    for (const plate of primaryPlates) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .or(`city_plate_number.ilike.${plate},mtop_number.ilike.${plate},plate_number.ilike.${plate}-TR,plate_number.ilike.${plate}-PED`)
          .limit(1);
        if (!error && data && data.length > 0) {
          return await enrichPhotoFromDb({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  // Tier 2: Check system_qr_codes ONLY as a pointer to franchise_id / updated city_plate_number,
  // then verify the record still exists in Admin master franchise_records tables.
  const qrTables = isPedicabHint
    ? ['system_qr_codes_pedicab_admin', 'system_qr_codes_tricycle_admin']
    : ['system_qr_codes_tricycle_admin', 'system_qr_codes_pedicab_admin'];

  for (const qrTable of qrTables) {
    for (const plate of primaryPlates) {
      try {
        const { data: qrData, error: qrErr } = await supabase
          .from(qrTable)
          .select('franchise_id, city_plate_number, mtop_number')
          .or(`city_plate_number.eq.${plate},mtop_number.eq.${plate}`)
          .limit(1);

        if (!qrErr && qrData && qrData.length > 0) {
          const qrRow = qrData[0];
          if (qrRow.franchise_id && /^[0-9a-f-]{36}$/i.test(qrRow.franchise_id)) {
            for (const tableName of masterTables) {
              const { data: mById } = await supabase.from(tableName).select('*').eq('id', qrRow.franchise_id).limit(1);
              if (mById && mById.length > 0) {
                return await enrichPhotoFromDb({ ...mById[0], _sourceTable: tableName });
              }
            }
          }
          const resolvedPlate = qrRow.city_plate_number || qrRow.mtop_number;
          if (resolvedPlate && !primaryPlates.has(resolvedPlate)) {
            for (const tableName of masterTables) {
              const { data: mByPlate } = await supabase
                .from(tableName)
                .select('*')
                .or(`city_plate_number.eq.${resolvedPlate},mtop_number.eq.${resolvedPlate}`)
                .limit(1);
              if (mByPlate && mByPlate.length > 0) {
                return await enrichPhotoFromDb({ ...mByPlate[0], _sourceTable: tableName });
              }
            }
          }
        }
      } catch { }
    }
  }

  // Tier 3: Exact Application Number lookup in master tables
  for (const tableName of masterTables) {
    for (const appNo of appNumbers) {
      try {
        const { data, error } = await supabase
          .from(tableName)
          .select('*')
          .ilike('application_no', appNo)
          .limit(1);
        if (!error && data && data.length > 0) {
          return await enrichPhotoFromDb({ ...data[0], _sourceTable: tableName });
        }
      } catch { }
    }
  }

  return null;
}

/**
 * Fetch the active category Fare Matrix from Admin master database records
 * when viewing the fare matrix without a unit-specific custom matrix.
 */
export async function fetchCategoryFareMatrixFromDb(vehicleType = 'Tricycle') {
  const isPedicab = String(vehicleType || '').toLowerCase().includes('pedicab');
  const tableName = isPedicab ? 'franchise_records_pedicab_admin' : 'franchise_records_tricycle_admin';

  try {
    const { data, error } = await supabase
      .from(tableName)
      .select('fare_matrix, standard_fare, updated_at')
      .order('updated_at', { ascending: false })
      .limit(20);

    if (!error && Array.isArray(data)) {
      for (const row of data) {
        let matrix = row.fare_matrix;
        if (typeof matrix === 'string') {
          try { matrix = JSON.parse(matrix); } catch { matrix = null; }
        }
        if (Array.isArray(matrix)) {
          const clean = matrix.filter(item => item && item.id !== '__driver_photo__' && item.destination !== 'DRIVER_PHOTO' && (item.destination || item.route));
          if (clean.length > 0) {
            return { fareMatrix: clean, standardFare: row.standard_fare || null };
          }
        }
      }
    }
  } catch (err) {
    console.warn('Error fetching category fare matrix from DB:', err);
  }

  return { fareMatrix: [], standardFare: null };
}

/**
 * Convert an Admin Supabase DB row into the app's internal verified record format.
 * 100% derived from the live database `row` — NEVER falls back to stale QR URL parameters or source defaults.
 */
export function dbRowToRecord(row, rawText = '') {
  const sourceTable = row._sourceTable || '';
  const isTricycle = sourceTable.includes('tricycle') || /tricycle|trike/i.test(row.vehicle_category || row.vehicle_type || '');
  const vehicleType = isTricycle ? 'Tricycle' : 'Pedicab';

  const driverFullName = (
    row.driver_name ||
    [row.driver_first_name, row.driver_middle_name, row.driver_last_name].filter(Boolean).join(' ') ||
    '—'
  ).trim();

  const operatorFullName = (
    row.operator_name ||
    row.owner_name ||
    [row.operator_first_name, row.operator_middle_name, row.operator_last_name].filter(Boolean).join(' ') ||
    '—'
  ).trim();

  const rawStatus = (row.status || 'Active').trim();
  const rawAvail = (row.availability || '').trim();
  const rawExp = row.expiration_date || row.expiry_date || row.valid_until || '';
  const expiryDateStr = rawExp ? String(rawExp).substring(0, 10) : '—';

  // Resolve real-time status strictly from live DB columns
  let resolvedStatus = rawStatus;
  const isSuspendedInDb = /suspend/i.test(rawStatus) || /suspend/i.test(rawAvail);
  const isDeactivatedInDb = /deactivat/i.test(rawStatus);

  if (isSuspendedInDb) {
    resolvedStatus = 'Suspended';
  } else if (isDeactivatedInDb) {
    resolvedStatus = 'Deactivated';
  } else if (expiryDateStr && expiryDateStr !== '—') {
    const expDate = new Date(expiryDateStr);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (!isNaN(expDate.getTime()) && expDate < today) {
      resolvedStatus = 'Expired';
    }
  }

  const isStatusActive = resolvedStatus === 'Active';

  // Extract driver photo strictly from DB row (dedicated column or Admin fare_matrix metadata)
  let rawDriverPhoto = row.driver_photo || row.driver_photo_url || null;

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
      item.photo
    ));
    if (photoItem) {
      rawDriverPhoto = photoItem.photo || photoItem.driver_photo || null;
    }
  }

  const driverPhoto = normalizeImageSrc(rawDriverPhoto);

  const cleanFareMatrix = Array.isArray(parsedFareMatrix)
    ? parsedFareMatrix.filter(item => item && item.id !== '__driver_photo__' && item.destination !== 'DRIVER_PHOTO')
    : null;

  return {
    type: 'franchise',
    vehicleType,
    vehicleTitle: `${vehicleType} Verified Unit`,
    operator: operatorFullName || '—',
    driver: driverFullName || '—',
    driverPhoto: driverPhoto || null,
    plateNo: row.city_plate_number || row.mtop_number || row.plate_number || '—',
    route: row.route_parada || row.parada_route || '—',
    expiry: expiryDateStr,
    touristGuide: (row.tourist_guide === true || String(row.tourist_guide || '').toLowerCase() === 'yes') ? 'Yes' : 'No',
    availability: row.availability || (
      isStatusActive
        ? 'Available / On-Duty'
        : resolvedStatus === 'Expired'
          ? 'Expired (Permit Needs Renewal)'
          : resolvedStatus === 'Suspended'
            ? 'Suspended (Not Authorized to Convey Passengers)'
            : resolvedStatus
    ),
    status: resolvedStatus,
    sanctionReason: row.deactivation_reason || row.sanction_reason || row.remarks || null,
    fareFee: row.standard_fare || null,
    fareMatrix: cleanFareMatrix,
    violationsCount: Number(row.violations_count) || 0,
    documentsVerified: row.documents_verified ?? true,
    licenseNo: row.driver_license_no || '',
    driverLicenseRef: row.driver_license_no || '',
    driverId: row.id || '',
    driverRole: 'Authorized Driver',
    applicationNo: row.application_no || '',
    raw: rawText || row.city_plate_number || '',
    fromDatabase: true
  };
}

/**
 * Mask the passenger's account username/name for database privacy and anonymity.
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

  const firstPart = str.substring(0, 3);
  const lastPart = str.slice(-3);
  const asterisks = '*'.repeat(Math.max(3, str.length - 6));
  return `${firstPart}${asterisks}${lastPart}`;
}

/**
 * Submit a report or violation strictly verified against live Supabase records.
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
          return urlData.publicUrl;
        }
      }
    }
  } catch (err) {
    console.warn('Storage bucket note, using direct image data:', err);
  }

  return attachment.dataUrl;
}

/**
 * 1. TRAFFIC ENFORCER VIOLATION CITATION STORAGE
 * Re-queries the live franchise database before inserting so stale or hardcoded driver/operator
 * values from source code are NEVER pushed into Admin violation tables.
 */
export async function submitEnforcerViolation(reportData) {
  if (!reportData.attachment?.dataUrl) {
    return { success: false, error: 'Photo evidence is required for traffic violation citations.' };
  }

  const rawPlate = cleanSearchTerm(reportData.plate_no || reportData.city_plate_number || '');
  if (!rawPlate) {
    return { success: false, error: 'A valid scanned vehicle plate number is required.' };
  }

  // Always pull authoritative unit details directly from Supabase master franchise tables
  const liveRow = await fetchFranchiseByPlate(rawPlate, '', reportData.driver_id || '');
  const liveRec = liveRow ? dbRowToRecord(liveRow) : null;

  const plate = liveRec ? liveRec.plateNo : rawPlate;
  const category = liveRec
    ? liveRec.vehicleType
    : ((reportData.vehicle_type || '').toLowerCase().includes('tri') ? 'Tricycle' : 'Pedicab');
  const resolvedDriver = liveRec ? liveRec.driver : 'Unregistered Unit';
  const resolvedOperator = liveRec ? liveRec.operator : 'Unregistered Unit';
  const franchiseId = liveRow?.id || null;

  const enforcerName = reportData.reporter_name || reportData.reporter_username || 'Traffic Enforcer';
  const enforcerBadge = reportData.enforcer_badge || reportData.reporter_username || '';
  const citationNo = reportData.citation_no || `CIT-${Date.now().toString().slice(-6)}`;
  const violationType = reportData.report_type || 'Traffic Violation';

  const descParts = [
    reportData.fare_charged ? `Excess Fare: ${reportData.fare_charged} PHP` : '',
    citationNo ? `Citation: ${citationNo}` : '',
    enforcerBadge ? `Badge: ${enforcerBadge}` : '',
    reportData.attachment?.name ? `📎 Photo: ${reportData.attachment.name}` : '',
    reportData.description ? `Remarks: ${reportData.description}` : ''
  ].filter(Boolean);

  const fullDescription = descParts.join(' | ') || (reportData.description || '');

  const hasAttachment = Boolean(reportData.attachment?.dataUrl);
  const evidenceFileName = hasAttachment ? (reportData.attachment.name || 'citation_photo.jpg') : null;
  const evidenceImageUrl = hasAttachment ? await uploadEvidenceToStorage(reportData.attachment, 'violations') : null;

  const enforcerPayload = {
    enforcer_name: enforcerName,
    enforcer_badge: enforcerBadge,
    citation_no: citationNo,
    city_plate_number: plate,
    mtop_number: plate,
    vehicle_category: category,
    driver_name: liveRec ? resolvedDriver : null,
    violation_type: violationType,
    remarks: reportData.description || fullDescription,
    description: fullDescription,
    incident_date: new Date().toISOString().split('T')[0],
    status: 'Pending',
    evidence_image: evidenceImageUrl,
    evidence_filename: evidenceFileName
  };

  const adminViolTable = category === 'Pedicab' ? 'violations_pedicab_admin' : 'violations_tricycle_admin';
  let primarySaved = null;

  try {
    const adminViolPayload = {
      franchise_id: franchiseId,
      city_plate_number: plate,
      mtop_number: plate,
      plate_number: liveRow?.plate_number || `${plate}-${category === 'Pedicab' ? 'PED' : 'TR'}`,
      vehicle_category: category,
      operator_name: resolvedOperator,
      driver_name: resolvedDriver,
      officer_name: enforcerName,
      violation_type: violationType,
      location: reportData.location || 'Tabaco City',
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
      primarySaved = { success: true, data: vData[0], table: adminViolTable };
    } else if (vErr) {
      console.error(`Admin ${adminViolTable} insert error:`, vErr.message);
    }
  } catch (err) {
    console.warn('Admin violation table exception:', err);
  }

  try {
    const { data: enfData, error: enfErr } = await supabase
      .from('enforcer_violations')
      .insert([enforcerPayload])
      .select();

    if (!enfErr && enfData && enfData.length > 0 && !primarySaved) {
      primarySaved = { success: true, data: enfData[0], table: 'enforcer_violations' };
    }
  } catch { }

  if (primarySaved) {
    return primarySaved;
  }

  return { success: false, error: 'Failed to save violation citation to database.' };
}

/**
 * 2. PASSENGER OVERCHARGING & COMPLAINT STORAGE
 * Re-queries the live franchise database before inserting so stale or hardcoded values
 * from source code are NEVER pushed into Admin's 'passenger_complaints' table.
 */
export async function submitPassengerReport(reportData) {
  const rawPlate = cleanSearchTerm(reportData.plate_no || reportData.city_plate_number || '');
  if (!rawPlate) {
    return { success: false, error: 'A valid scanned vehicle plate number is required.' };
  }

  // Always pull authoritative unit details directly from Supabase master franchise tables
  const liveRow = await fetchFranchiseByPlate(rawPlate, '', reportData.driver_id || '');
  const liveRec = liveRow ? dbRowToRecord(liveRow) : null;

  const plate = liveRec ? liveRec.plateNo : rawPlate;
  const category = liveRec
    ? liveRec.vehicleType
    : ((reportData.vehicle_type || '').toLowerCase().includes('tri') ? 'Tricycle' : 'Pedicab');
  const resolvedDriver = liveRec && liveRec.driver !== '—' ? liveRec.driver : null;
  const resolvedOperator = liveRec && liveRec.operator !== '—' ? liveRec.operator : null;

  const rawReporter = reportData.reporter_username || reportData.reporter_name || 'Passenger';
  const maskedReporter = maskReporterName(rawReporter);

  const descParts = [
    reportData.fare_charged ? `Actual Fare: ₱${reportData.fare_charged}` : '',
    reportData.attachment?.name ? `📎 Proof: ${reportData.attachment.name}` : '',
    reportData.description ? `Remarks: ${reportData.description}` : ''
  ].filter(Boolean);

  const fullDescription = descParts.join(' | ') || (reportData.description || '');

  const hasAttachment = Boolean(reportData.attachment?.dataUrl);
  const evidenceImageUrl = hasAttachment ? await uploadEvidenceToStorage(reportData.attachment, 'reports') : null;

  const trackingNo = 'TRK-' + Date.now();
  const complaintType = reportData.report_type || reportData.complaint_type || reportData.issue_type || 'Passenger Complaint';

  const passengerPayload = {
    tracking_number: trackingNo,
    complainant_name: maskedReporter,
    contact_number: reportData.contact_number || reportData.contact || null,
    email: reportData.email || reportData.reporter_email || null,
    city_plate_number: plate,
    mtop_number: plate,
    vehicle_category: category,
    driver_name: resolvedDriver,
    operator_name: resolvedOperator,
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
      } catch { }

      return { success: true, data: data[0], table: 'passenger_complaints' };
    } else if (error) {
      return { success: false, error: error.message };
    }
  } catch (err) {
    return { success: false, error: err.message };
  }

  return { success: false, error: 'Failed to submit passenger report.' };
}

/**
 * ==============================================================================
 * ROLE-BASED STATUS NOTIFICATIONS SYSTEM (100% SUPABASE DATABASE DRIVEN)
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
  } catch { }
}

export function markAllNotificationsRead(notifIds = []) {
  try {
    const ids = Array.from(new Set([...getReadNotificationIds(), ...notifIds]));
    localStorage.setItem(NOTIFS_READ_KEY, JSON.stringify(ids));
  } catch { }
}

export async function fetchRoleNotifications(currentUser) {
  if (!currentUser) return [];

  // Always remove any legacy local report caches so only live database records appear
  purgeLegacyLocalCaches();

  const isEnforcer = (currentUser.role || '').toLowerCase().includes('enforcer');
  const readIds = getReadNotificationIds();

  if (isEnforcer) {
    return await fetchEnforcerNotifications(currentUser, readIds);
  } else {
    return await fetchPassengerNotifications(currentUser, readIds);
  }
}

export function parseCaseStatus(rawStatus) {
  const status = (rawStatus || 'Pending').trim();
  const lower = status.toLowerCase();

  if (/resolved|settled|cleared|closed|sanction|refund|penalized|penalty|paid|approved|dismiss|complete|done|finish|action taken|concluded/i.test(lower)) {
    return {
      status,
      statusType: /dismiss|revok|suspend|reject/i.test(lower) ? 'danger' : 'success',
      stepProgress: 4
    };
  }

  if (/escalat|impound|revok|suspend/i.test(lower)) {
    return {
      status,
      statusType: 'danger',
      stepProgress: 3
    };
  }

  if (/hearing|summon|adjudicat/i.test(lower)) {
    return {
      status,
      statusType: 'info',
      stepProgress: 3
    };
  }

  if (/investigat/i.test(lower)) {
    return {
      status,
      statusType: 'warning',
      stepProgress: 3
    };
  }

  if (/review|process|evaluat|queue/i.test(lower)) {
    return {
      status,
      statusType: 'info',
      stepProgress: 2
    };
  }

  if (/pending|filed|submitted|received/i.test(lower)) {
    return {
      status,
      statusType: 'warning',
      stepProgress: 1
    };
  }

  return {
    status: status || 'Pending',
    statusType: 'warning',
    stepProgress: 2
  };
}

function isMatchingPassengerReporter(compStr, emailStr, contactStr, currentUser) {
  if (!currentUser) return false;
  const comp = (compStr || '').trim().toLowerCase();
  if (comp.includes('[enforcer]')) return false;

  const userEmail = (currentUser.email || '').trim().toLowerCase();
  const userPhone = (currentUser.contact_number || '').replace(/\D/g, '');
  if (userEmail && emailStr && String(emailStr).trim().toLowerCase() === userEmail) return true;
  if (userPhone && userPhone.length >= 9 && contactStr) {
    const rowDigits = String(contactStr).replace(/\D/g, '');
    if (rowDigits.length >= 9 && rowDigits.slice(-9) === userPhone.slice(-9)) return true;
  }

  const rawUser = (currentUser.username || '').trim().toLowerCase();
  const rawFull = (currentUser.full_name || '').trim().toLowerCase();

  if (rawUser && (comp === rawUser || comp.includes(rawUser) || rawUser.includes(comp))) return true;
  if (rawFull && (comp === rawFull || comp.includes(rawFull) || rawFull.includes(comp))) return true;

  const maskedUser = maskReporterName(currentUser.username || '').toLowerCase();
  const maskedFull = maskReporterName(currentUser.full_name || '').toLowerCase();
  if (comp === maskedUser || comp === maskedFull) return true;

  if (comp.includes('*')) {
    const parts = comp.split(/\*+/).filter(Boolean);
    if (parts.length >= 2) {
      const prefix = parts[0];
      const suffix = parts[parts.length - 1];
      if (rawUser && rawUser.startsWith(prefix) && rawUser.endsWith(suffix)) return true;
      if (rawFull && rawFull.startsWith(prefix) && rawFull.endsWith(suffix)) return true;
      const fullWords = rawFull.split(' ').filter(Boolean);
      if (fullWords.length > 0 && fullWords[0].startsWith(prefix) && fullWords[fullWords.length - 1].endsWith(suffix)) return true;
    } else if (parts.length === 1 && parts[0].length >= 3) {
      if (rawUser && rawUser.startsWith(parts[0])) return true;
      if (rawFull && rawFull.startsWith(parts[0])) return true;
    }
  }

  if (rawFull) {
    const firstName = rawFull.split(' ')[0];
    if (firstName && firstName.length >= 3 && comp.startsWith(firstName)) return true;
  }

  return false;
}

function isMatchingEnforcerOfficer(enfNameStr, enfBadgeStr, compStr, currentUser) {
  if (!currentUser) return false;
  if (currentUser.role === 'Traffic Enforcer' || (currentUser.role && currentUser.role.toLowerCase().includes('enforcer'))) {
    return true;
  }

  const rawUser = (currentUser.username || '').trim().toLowerCase();
  const rawFull = (currentUser.full_name || '').trim().toLowerCase();
  const enfName = (enfNameStr || '').trim().toLowerCase();
  const enfBadge = (enfBadgeStr || '').trim().toLowerCase();
  const comp = (compStr || '').trim().toLowerCase();

  if (rawUser && (enfName.includes(rawUser) || enfBadge.includes(rawUser) || comp.includes(rawUser))) return true;
  if (rawFull && (enfName.includes(rawFull) || comp.includes(rawFull))) return true;

  return false;
}

/**
 * Fetch Passenger Report Status Notifications strictly from Supabase database.
 */
async function fetchPassengerNotifications(currentUser, readIds) {
  if (!currentUser?.username && !currentUser?.full_name) return [];

  const notifs = [];
  const rawUsername = (currentUser.username || '').trim().toLowerCase();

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

  const userReports = complaintsData.filter(item =>
    isMatchingPassengerReporter(item.complainant_name, item.email, item.contact_number, currentUser)
  );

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
    } catch { }
  }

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
        if (mn.record_id && !mobileNotifsMap[mn.record_id]) {
          mobileNotifsMap[mn.record_id] = mn;
        }
      });
    }
  } catch { }

  userReports.forEach((item, index) => {
    const rawStatus = (item.admin_decision && item.admin_decision.trim() && item.admin_decision !== 'Under Investigation')
      ? item.admin_decision.trim()
      : ((item.status === 'Under Investigation' || !item.status) ? 'Pending' : item.status);
    const { status, statusType, stepProgress } = parseCaseStatus(rawStatus);
    const notifId = `notif_pass_${item.id || index}_${status}`;

    const relatedNotif = mobileNotifsMap[item.id];
    const relatedReplies = complaintMessagesMap[item.id] || [];
    const latestAdminReply = relatedReplies.filter(r => r.sender === 'admin' || (r.sender_name && r.sender_name.toLowerCase().includes('admin'))).slice(-1)[0];

    const adminResponse =
      (latestAdminReply ? latestAdminReply.message : null) ||
      item.admin_response ||
      item.admin_remarks ||
      (item.admin_decision && item.admin_decision !== status ? item.admin_decision : null) ||
      (relatedNotif && relatedNotif.title && !relatedNotif.title.includes('New Passenger Report') ? relatedNotif.message : null) ||
      (status !== 'Pending' ? `Official TRD Decision: Marked as [${status}].` : null);

    const adminUpdatedAt =
      (latestAdminReply ? latestAdminReply.created_at : null) ||
      item.updated_at ||
      (relatedNotif ? relatedNotif.created_at : null) ||
      item.created_at;

    notifs.push({
      id: notifId,
      recordId: item.id,
      role: 'Passenger',
      category: 'Report Status',
      title: item.complaint_type || item.issue_type || 'Passenger Report',
      subtitle: `Plate #${item.city_plate_number || '—'} (${item.vehicle_category || 'Pedicab'})`,
      plateNo: item.city_plate_number || '—',
      driverName: item.driver_name || '—',
      vehicleType: item.vehicle_category || 'Pedicab',
      actualFare: item.actual_fare ? `₱${item.actual_fare}` : null,
      status,
      statusType,
      stepProgress,
      incidentDate: item.incident_date || (item.created_at ? item.created_at.substring(0, 10) : 'Recent'),
      description: item.description || '',
      adminResponse,
      adminUpdatedAt,
      adminReplies: relatedReplies,
      evidenceImage: item.evidence_url || item.evidence_image || null,
      evidenceFilename: item.evidence_filename || null,
      isRead: readIds.includes(notifId),
      timestamp: item.created_at || new Date().toISOString()
    });
  });

  notifs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return notifs;
}

/**
 * Fetch Traffic Enforcer Violation Status Notifications strictly from Supabase database.
 */
async function fetchEnforcerNotifications(currentUser, readIds) {
  if (!currentUser?.username && !currentUser?.full_name) return [];

  const notifs = [];
  const enforcerBadge = currentUser.username ? `TRD-ENF-${currentUser.username}` : 'TRD-ENF';

  const targetViolationTables = ['violations_tricycle_admin', 'violations_pedicab_admin', 'enforcer_violations'];
  for (const tableName of targetViolationTables) {
    try {
      const { data: vData, error: vErr } = await supabase
        .from(tableName)
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (!vErr && Array.isArray(vData) && vData.length > 0) {
        const officerViolations = vData.filter(item =>
          isMatchingEnforcerOfficer(item.enforcer_name, item.enforcer_badge, item.reported_by, currentUser)
        );

        officerViolations.forEach((item, index) => {
          const vType = item.vehicle_category || (tableName.includes('tri') ? 'Tricycle' : 'Pedicab');
          const { status, statusType, stepProgress } = parseCaseStatus(item.status);
          const notifId = `notif_enf_admin_${item.id || index}_${status}`;
          const adminResponse = item.remarks || (item.status === 'Settled' ? 'Citation settled and fine cleared at Treasury.' : null);

          if (!notifs.some(n => n.recordId === item.id)) {
            notifs.push({
              id: notifId,
              recordId: item.id,
              tableSource: tableName,
              role: 'Traffic Enforcer',
              category: 'Official Citation',
              title: `Citation: ${item.violation_type || 'Traffic Violation'}`,
              subtitle: `Ticket #${item.citation_no || item.plate_number || item.city_plate_number || '—'} • Plate #${item.city_plate_number || '—'} (${vType})`,
              citationNo: item.citation_no || item.plate_number || '—',
              badgeNo: item.enforcer_badge || enforcerBadge,
              plateNo: item.city_plate_number || item.mtop_number || '—',
              driverName: item.driver_name || '—',
              vehicleType: vType,
              status,
              statusType,
              stepProgress,
              incidentDate: item.date_submitted || item.incident_date || (item.created_at ? item.created_at.substring(0, 10) : 'Recent'),
              description: `Location: ${item.location || 'Tabaco City'} | Fine: ₱${item.fine_amount || '0'} | Officer: ${item.enforcer_name || 'TRD'}`,
              adminResponse,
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

  notifs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return notifs;
}

/**
 * Delete a report or violation citation directly from Supabase database
 */
export async function deleteReportRecord(recordId, tableHint = '') {
  if (!recordId) return { success: false, error: 'Missing record ID' };

  let deletedFromDb = false;

  if (!tableHint || tableHint.includes('complaint') || tableHint.includes('Report')) {
    try {
      const { error } = await supabase
        .from('passenger_complaints')
        .delete()
        .eq('id', recordId);
      if (!error) deletedFromDb = true;
    } catch { }
  }

  for (const tbl of ['violations_tricycle_admin', 'violations_pedicab_admin', 'enforcer_violations']) {
    try {
      const { error } = await supabase
        .from(tbl)
        .delete()
        .eq('id', recordId);
      if (!error) deletedFromDb = true;
    } catch { }
  }

  try {
    await supabase
      .from('mobile_notifications')
      .delete()
      .eq('record_id', recordId);
  } catch { }

  return { success: true, deletedFromDb };
}

/**
 * Real-time listener for Supabase inserts, updates, and DELETIONS made by Admin
 */
let activeRealtimeChannel = null;

export function subscribeToRealtimeStatusUpdates(currentUser, onUpdateCallback) {
  if (!supabase) return () => { };

  if (activeRealtimeChannel) {
    try {
      supabase.removeChannel(activeRealtimeChannel);
    } catch { }
    activeRealtimeChannel = null;
  }

  const channelId = `realtime_sync_${currentUser?.username || 'global'}_${Date.now()}`;
  const channel = supabase.channel(channelId);

  const handleUpdate = (tableName, payload) => {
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
    .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_photos' }, (p) => handleUpdate('driver_photos', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'account_enforcer_mobile' }, (p) => handleUpdate('account_enforcer_mobile', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'account_passenger_mobile' }, (p) => handleUpdate('account_passenger_mobile', p))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pending_reviews' }, (p) => handleUpdate('pending_reviews', p))
    .subscribe();

  activeRealtimeChannel = channel;

  return () => {
    if (activeRealtimeChannel) {
      try {
        supabase.removeChannel(activeRealtimeChannel);
      } catch { }
      activeRealtimeChannel = null;
    }
  };
}

/**
 * Submit a reply (and optional attachment) to a complaint/report thread in `complaint_messages`.
 */
export async function submitComplaintReply({ complaintId, message, attachmentDataUrl, attachmentFilename, currentUser }) {
  if (!supabase) {
    return { success: false, error: 'Database connection is not available.' };
  }
  const trimmedMessage = String(message || '').trim();
  if (!complaintId || (!trimmedMessage && !attachmentDataUrl)) {
    return { success: false, error: 'Please enter a reply or attach a file.' };
  }

  let attachmentUrl = null;
  if (attachmentDataUrl) {
    attachmentUrl = await uploadComplaintEvidence(attachmentDataUrl, attachmentFilename || `reply_${Date.now()}.jpg`);
  }

  const role = currentUser?.role === 'enforcer' ? 'enforcer' : 'passenger';
  const senderName = currentUser?.fullname || currentUser?.full_name || currentUser?.username || (role === 'enforcer' ? 'Traffic Enforcer' : 'Citizen Reporter');

  const { data, error } = await supabase
    .from('complaint_messages')
    .insert([
      {
        complaint_id: String(complaintId),
        sender: role === 'enforcer' ? 'enforcer' : 'complainant',
        sender_name: senderName,
        sender_role: role,
        message: trimmedMessage || 'Attached requested document/photo.',
        attachment_url: attachmentUrl,
        is_internal: false,
      }
    ])
    .select()
    .single();

  if (error) {
    console.warn('submitComplaintReply error:', error);
    return { success: false, error: error.message || 'Failed to send reply.' };
  }

  return { success: true, data };
}
