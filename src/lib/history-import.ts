/**
 * Parsers for uploaded sales history and reservation exports. Pure (no I/O) so they run in the API
 * routes, in unit tests, and unchanged in the browser-only public demo.
 *
 * Every parser: finds the header row, maps columns by name (with aliases and an optional explicit
 * mapping from the user), validates each row, and reports problems per row instead of failing the file.
 *
 * FORMAT CONFIDENCE (see README "Sales forecast"):
 *  - Generic CSV (our templates)          certain.
 *  - Square sales summary / items export  high. Column names from Square's published exports
 *                                          (Date, Time, Gross Sales, Net Sales, Transaction ID ...).
 *  - OpenTable GuestCenter reservations   medium. OpenTable does not publish the report's column list;
 *                                          aliases cover the documented field names (Reservation Date /
 *                                          Visit Date, Party Size, Status, Created Date, Origin,
 *                                          Confirmation Number). Anything unmatched goes through the
 *                                          mapping step.
 *  - Toast daily export                   medium-low. Aliases for Business Date, Net Sales, Guest Count,
 *                                          Order Count; use the mapping step if yours differ.
 *  - ProHost                              LOW. ProHost / RSViP is legacy software with no public export
 *                                          documentation. It is treated as a generic reservation CSV with
 *                                          common aliases (Covers, Res Time, Party, ...) and the mapping step.
 */
import { parseCsvTable, toCsv } from "./csv";

export type RowError = { row: number; field?: string; message: string; value?: string };

export type FieldSpec = { key: string; label: string; required?: boolean; aliases: string[] };

/* ------------------------------------------------------------------ header mapping */

export const normalizeHeader = (h: string): string => h.toLowerCase().replace(/[^a-z0-9]/g, "");

export type ResolvedMapping = {
  /** field key -> column index (or null when not found). */
  indexes: Record<string, number | null>;
  /** field key -> the header text used (or null). */
  mapping: Record<string, string | null>;
  missingRequired: string[];
};

/**
 * Match each field to a header. `overrides` (field key -> header text, or null to ignore the field)
 * wins over auto-detection. A header is claimed by at most one field.
 */
export function resolveMapping(
  headers: string[],
  specs: FieldSpec[],
  overrides: Record<string, string | null> = {},
): ResolvedMapping {
  const norm = headers.map(normalizeHeader);
  const claimed = new Set<number>();
  const indexes: Record<string, number | null> = {};

  // Explicit choices first so auto-detection cannot steal their columns.
  for (const spec of specs) {
    if (!(spec.key in overrides)) continue;
    const want = overrides[spec.key];
    if (want === null || want === "") {
      indexes[spec.key] = null;
      continue;
    }
    const exact = headers.findIndex((h, i) => h === want && !claimed.has(i));
    const loose = exact >= 0 ? exact : norm.findIndex((h, i) => h === normalizeHeader(want) && !claimed.has(i));
    indexes[spec.key] = loose >= 0 ? loose : null;
    if (loose >= 0) claimed.add(loose);
  }
  for (const spec of specs) {
    if (spec.key in indexes) continue;
    let found = -1;
    for (const alias of spec.aliases) {
      const i = norm.findIndex((h, idx) => h === alias && !claimed.has(idx));
      if (i >= 0) {
        found = i;
        break;
      }
    }
    indexes[spec.key] = found >= 0 ? found : null;
    if (found >= 0) claimed.add(found);
  }

  const mapping: Record<string, string | null> = {};
  for (const spec of specs) mapping[spec.key] = indexes[spec.key] === null ? null : headers[indexes[spec.key]!];
  const missingRequired = specs.filter((s) => s.required && indexes[s.key] === null).map((s) => s.key);
  return { indexes, mapping, missingRequired };
}

/* ------------------------------------------------------------------ cell parsers */

export type DateOrder = "mdy" | "dmy" | "auto";

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

function validYmd(y: number, m: number, d: number): boolean {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export type ParsedDateTime = {
  date: string;
  /** "HH:MM" when the cell carried a time. */
  time: string | null;
  /** True when the cell had an explicit zone (Z or +hh:mm) and was converted to local time. */
  converted: boolean;
};

function to24h(h: number, ampm?: string): number | null {
  if (ampm) {
    if (h < 1 || h > 12) return null;
    const pm = ampm.toLowerCase().startsWith("p");
    return (h % 12) + (pm ? 12 : 0);
  }
  return h >= 0 && h <= 23 ? h : null;
}

/** Convert an absolute instant to wall-clock date/time in an IANA zone. */
export function instantToZone(instant: Date, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}` };
}

/**
 * Parse a date or datetime cell. Supports ISO (with optional Z/offset, converted to `timeZone`),
 * m/d/y and d/m/y (per `order`), and "Dec 5, 2026" / "5 December 2026" styles, each with an
 * optional 12h or 24h time.
 */
export function parseDateTimeCell(raw: string, order: "mdy" | "dmy" = "mdy", timeZone = "America/Los_Angeles"): ParsedDateTime | null {
  const s = raw.trim();
  if (!s) return null;

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([AaPp][Mm])?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(s);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!validYmd(y, mo, d)) return null;
    if (m[4] === undefined) return { date: `${y}-${pad(mo)}-${pad(d)}`, time: null, converted: false };
    const hh = m[7] ? to24h(Number(m[4]), m[7]) : Number(m[4]);
    const mm = Number(m[5]);
    if (hh === null || hh > 23 || mm > 59) return null;
    if (m[8]) {
      const offset = m[8].toUpperCase() === "Z" ? "Z" : m[8].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
      const instant = new Date(`${y}-${pad(mo)}-${pad(d)}T${pad(hh)}:${m[5]}:${m[6] ?? "00"}${offset}`);
      if (Number.isNaN(instant.getTime())) return null;
      return { ...instantToZone(instant, timeZone), converted: true };
    }
    return { date: `${y}-${pad(mo)}-${pad(d)}`, time: `${pad(hh)}:${pad(mm)}`, converted: false };
  }

  m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?)?$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    let y = Number(m[3]);
    if (m[3].length === 2) y += 2000;
    const [mo, d] = order === "mdy" ? [a, b] : [b, a];
    if (!validYmd(y, mo, d)) return null;
    let time: string | null = null;
    if (m[4] !== undefined) {
      const hh = to24h(Number(m[4]), m[6]);
      const mm = Number(m[5]);
      if (hh === null || mm > 59) return null;
      time = `${pad(hh)}:${pad(mm)}`;
    }
    return { date: `${y}-${pad(mo)}-${pad(d)}`, time, converted: false };
  }

  const stripped = s.replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+/i, "");
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})\s*([AaPp][Mm])?)?$/.exec(stripped);
  let mo: number | undefined;
  let d = 0;
  let y = 0;
  let tm: RegExpExecArray | null = m;
  if (m) {
    mo = MONTHS[m[1].toLowerCase()];
    d = Number(m[2]);
    y = Number(m[3]);
  } else {
    tm = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})\s*([AaPp][Mm])?)?$/.exec(stripped);
    if (tm) {
      mo = MONTHS[tm[2].toLowerCase()];
      d = Number(tm[1]);
      y = Number(tm[3]);
    }
  }
  if (tm && mo && validYmd(y, mo, d)) {
    let time: string | null = null;
    if (tm[4] !== undefined) {
      const hh = to24h(Number(tm[4]), tm[6]);
      const mm = Number(tm[5]);
      if (hh === null || mm > 59) return null;
      time = `${pad(hh)}:${pad(mm)}`;
    }
    return { date: `${y}-${pad(mo)}-${pad(d)}`, time, converted: false };
  }
  return null;
}

/** "7:30 PM", "19:30", "19:30:00", "7pm", "7 PM" -> "HH:MM". Also accepts a full datetime cell. */
export function parseTimeCell(raw: string, timeZone = "America/Los_Angeles"): string | null {
  const s = raw.trim();
  if (!s) return null;
  const m = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([AaPp]\.?[Mm]\.?)?$/.exec(s);
  if (m) {
    const hh = to24h(Number(m[1]), m[3]?.replace(/\./g, ""));
    const mm = m[2] === undefined ? 0 : Number(m[2]);
    if (hh === null || mm > 59) return null;
    return `${pad(hh)}:${pad(mm)}`;
  }
  const dt = parseDateTimeCell(s, "mdy", timeZone);
  return dt?.time ?? null;
}

/** "$1,234.56" -> 1234.56, "(12.00)" or "-12" -> -12. Null when not a number. */
export function parseMoney(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  let s = raw.trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$£€,\s]/g, "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  }
  if (!/^\d*\.?\d+$|^\d+\.?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/** Whole non-negative count: "42", "42.0", "1,204". Null otherwise. */
export function parseCount(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const s = raw.trim().replace(/,/g, "");
  if (!/^\d+(\.0+)?$/.test(s)) return null;
  return Math.round(Number(s));
}

/** Decide d/m vs m/d for a whole column: a first part > 12 means d/m, a second part > 12 means m/d. */
export function detectDateOrder(values: string[]): "mdy" | "dmy" {
  let dmy = false;
  let mdy = false;
  for (const v of values) {
    const m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.]\d{2,4}/.exec(v.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  return dmy && !mdy ? "dmy" : "mdy";
}

const stampToday = (today: Date) => today.toISOString().slice(0, 10);

/* ------------------------------------------------------------------ reservations */

export type ReservationStatus = "booked" | "seated" | "cancelled" | "no_show";
export type ReservationSource = "opentable" | "prohost" | "generic";

export type ReservationRow = {
  /** Stable id for upserts: the export's reservation id, or a deterministic key. */
  rowKey: string;
  /** Reservation id from the export, when present. */
  externalId: string | null;
  date: string;
  time: string;
  partySize: number;
  status: ReservationStatus;
  /** Local wall-clock "YYYY-MM-DDTHH:MM" when the booking was made, if the export says. */
  bookedAt: string | null;
  channel: string | null;
};

export const RESERVATION_FIELDS: FieldSpec[] = [
  { key: "date", label: "Reservation date", required: true, aliases: ["reservationdate", "visitdate", "resdate", "date", "scheduleddate", "reservationdatetime", "scheduleddatetime", "datetime", "startdate", "bookingdateforvisit", "dateofreservation", "arrivaldate", "day"] },
  { key: "time", label: "Reservation time", aliases: ["reservationtime", "restime", "time", "starttime", "timeslot", "scheduledtime", "scheduledtimeofday", "seatingtime", "reservedtime", "timeofreservation", "slot"] },
  { key: "partySize", label: "Party size", required: true, aliases: ["partysize", "party", "covers", "guests", "guestcount", "numberofguests", "size", "pax", "seats", "numguests", "partysz", "numberinparty", "nbrofguests", "numcovers", "cover", "coverscount"] },
  { key: "status", label: "Status", aliases: ["status", "reservationstatus", "state", "resstatus", "visitstatus"] },
  { key: "bookedAt", label: "Booked on (created)", aliases: ["createddate", "createdat", "created", "createdon", "datecreated", "bookeddate", "bookedon", "bookedat", "datebooked", "datemade", "madeon", "reservationmadedate", "creationdate", "booktime", "dateandtimecreated", "timecreated", "createdtime", "bookingcreated"] },
  { key: "externalId", label: "Reservation / confirmation id", aliases: ["confirmationnumber", "confirmation", "confirmationid", "reservationid", "resid", "reservationnumber", "confnumber", "confirmationno", "id", "rid", "resno", "reservationno"] },
  { key: "channel", label: "Origin / channel", aliases: ["origin", "channel", "source", "bookingsource", "reservationsource", "reservedvia", "reservationtype", "type", "bookingchannel"] },
];

/** Columns that identify guests. They are never read and never stored. */
const PII_HEADERS = /name|email|phone|mobile|cell|address|notes?|request|allerg|vip|tag|company|zip|postal/i;

const STATUS_MAP: [RegExp, ReservationStatus][] = [
  [/^(no[\s_-]*show|noshow|ns)$/, "no_show"],
  [/^(cancel+ed|canceled|cancelled|cancel|deleted|void(ed)?|declined|rejected)(\s+by\s+.*)?$/, "cancelled"],
  [/^(seated|done|finished|completed|complete|paid|check\s*dropped|dropped|left|closed|departed|arrived|partially\s*arrived|partially\s*seated|waitlist(ed)?|wait\s*list|walk[\s-]*in|checked\s*in|dining|entree|appetizer|dessert|ordered)$/, "seated"],
  [/^(booked|confirmed|pending|reserved|upcoming|not\s*confirmed|unconfirmed|reconfirmed|scheduled|active|held|tentative|new|open|request(ed)?)$/, "booked"],
];

export function normalizeReservationStatus(raw: string): ReservationStatus | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, " ");
  for (const [re, status] of STATUS_MAP) if (re.test(s)) return status;
  return null;
}

export type ReservationParseOptions = {
  /** field key -> header text chosen by the user in the mapping step (null = ignore field). */
  mapping?: Record<string, string | null>;
  source?: ReservationSource;
  /** Used to convert ISO timestamps that carry a zone (e.g. Klaviyo-style UTC) to local time. */
  timeZone?: string;
  dateOrder?: DateOrder;
  /** Reservations may be in the future, so this only guards against nonsense years. */
  today?: Date;
};

export type ReservationParse = {
  source: ReservationSource;
  sourceLabel: string;
  rows: ReservationRow[];
  errors: RowError[];
  warnings: string[];
  headers: string[];
  mapping: Record<string, string | null>;
  missingRequired: string[];
  /** True when a required column was not found: show the column-mapping step. */
  needsMapping: boolean;
  totalRows: number;
  /** Guest-identifying columns that were ignored. */
  ignoredColumns: string[];
  dateRange: { from: string; to: string } | null;
};

const OT_SIGNATURE = ["partysize", "status"];
const OT_EXTRA = ["confirmationnumber", "origin", "createddate", "reservationdate", "visitdate", "tablenumber", "tablecategory", "scheduledtime", "seatedtime", "donetime"];

/** OpenTable-like when it has Party Size + Status and at least two other OpenTable-style columns. */
export function looksLikeOpenTable(headers: string[]): boolean {
  const n = new Set(headers.map(normalizeHeader));
  return OT_SIGNATURE.every((h) => n.has(h)) && OT_EXTRA.filter((h) => n.has(h)).length >= 2;
}

const SOURCE_LABEL: Record<ReservationSource, string> = {
  opentable: "OpenTable",
  prohost: "ProHost (generic mapping; format unverified)",
  generic: "Generic reservation CSV",
};

export function parseReservationsCsv(text: string, options: ReservationParseOptions = {}): ReservationParse {
  const timeZone = options.timeZone ?? "America/Los_Angeles";
  const table = parseCsvTable(text);
  const resolved = resolveMapping(table.headers, RESERVATION_FIELDS, options.mapping);
  // A lone "Scheduled Time"-style column with no date column is usually a full date-time: use it as the date.
  if (resolved.indexes.date === null && resolved.indexes.time !== null && !(options.mapping && "date" in options.mapping)) {
    resolved.indexes.date = resolved.indexes.time;
    resolved.indexes.time = null;
    resolved.mapping.date = resolved.mapping.time;
    resolved.mapping.time = null;
    resolved.missingRequired = resolved.missingRequired.filter((k) => k !== "date");
  }
  const source: ReservationSource = options.source ?? (looksLikeOpenTable(table.headers) ? "opentable" : "generic");
  const warnings: string[] = [];
  const errors: RowError[] = [];
  const ignoredColumns = table.headers.filter((h, i) => PII_HEADERS.test(h) && !Object.values(resolved.indexes).includes(i));

  const base: Omit<ReservationParse, "rows" | "errors" | "warnings" | "dateRange"> = {
    source,
    sourceLabel: SOURCE_LABEL[source],
    headers: table.headers,
    mapping: resolved.mapping,
    missingRequired: resolved.missingRequired,
    needsMapping: resolved.missingRequired.length > 0,
    totalRows: table.rows.length,
    ignoredColumns,
  };
  if (table.headers.length === 0) {
    return { ...base, rows: [], errors: [{ row: 1, message: "The file is empty." }], warnings, dateRange: null, needsMapping: false };
  }
  if (base.needsMapping) {
    return { ...base, rows: [], errors: [], warnings: [`Could not find a column for: ${resolved.missingRequired.join(", ")}. Choose them in the mapping step.`], dateRange: null };
  }

  const ix = resolved.indexes;
  const cell = (r: string[], key: string) => (ix[key] === null || ix[key] === undefined ? "" : (r[ix[key]!] ?? ""));
  const order: "mdy" | "dmy" = options.dateOrder && options.dateOrder !== "auto" ? options.dateOrder : detectDateOrder(table.rows.map((r) => cell(r, "date")));
  if (!options.dateOrder || options.dateOrder === "auto") {
    if (order === "dmy") warnings.push("Dates look like day/month/year; reading them that way.");
  }
  if (ix.status === null) warnings.push("No status column found: every row is treated as booked.");
  if (ix.time === null) warnings.push("No separate time column: reading the time from the date column when it has one.");
  if (ix.bookedAt === null) warnings.push("No 'created' column: reservation pace can only compare final totals, not covers booked at a given lead time.");

  const seen = new Map<string, number>(); // base key -> occurrences, for deterministic keys
  const byId = new Map<string, ReservationRow>();
  const keyed: ReservationRow[] = [];
  let duplicateIds = 0;
  let converted = false;

  table.rows.forEach((r, i) => {
    const line = table.lines[i];
    const fail = (field: string, message: string, value?: string) => errors.push({ row: line, field, message, value });

    const dateRaw = cell(r, "date");
    const dt = parseDateTimeCell(dateRaw, order, timeZone);
    if (!dt) return fail("date", "Not a recognizable date.", dateRaw);
    if (dt.converted) converted = true;

    const timeRaw = cell(r, "time");
    let time = timeRaw ? parseTimeCell(timeRaw, timeZone) : dt.time;
    if (timeRaw && !time) return fail("time", "Not a recognizable time.", timeRaw);
    if (!time) time = "00:00"; // date-only exports still count toward the day
    
    const sizeRaw = cell(r, "partySize");
    const sizeMatch = /^(\d+)(?:\.0+)?\s*(?:guests?|covers?|pax|ppl|people|persons?)?$/i.exec(sizeRaw.trim());
    const size = sizeMatch ? Number(sizeMatch[1]) : null;
    if (size === null) return fail("partySize", "Party size is not a whole number.", sizeRaw);
    if (size < 1 || size > 500) return fail("partySize", "Party size must be between 1 and 500.", sizeRaw);

    let status: ReservationStatus = "booked";
    const statusRaw = cell(r, "status");
    if (ix.status !== null) {
      if (statusRaw.trim() === "") status = "booked";
      else {
        const s = normalizeReservationStatus(statusRaw);
        if (!s) return fail("status", "Unrecognized status (expected booked, seated/done, cancelled or no-show).", statusRaw);
        status = s;
      }
    }

    let bookedAt: string | null = null;
    const bookedRaw = cell(r, "bookedAt");
    if (bookedRaw) {
      const bdt = parseDateTimeCell(bookedRaw, order, timeZone);
      if (!bdt) return fail("bookedAt", "Not a recognizable created date.", bookedRaw);
      bookedAt = `${bdt.date}T${bdt.time ?? "00:00"}`;
      if (bdt.date > dt.date) return fail("bookedAt", "Created date is after the reservation date.", bookedRaw);
    }

    const channelRaw = cell(r, "channel").trim();
    const externalId = cell(r, "externalId").trim() || null;
    const row: ReservationRow = {
      rowKey: "",
      externalId,
      date: dt.date,
      time,
      partySize: size,
      status,
      bookedAt,
      channel: channelRaw || (statusRaw && /walk[\s-]*in|wait\s*list/i.test(statusRaw) ? "walk-in" : null),
    };

    if (externalId) {
      row.rowKey = externalId;
      if (byId.has(externalId)) {
        duplicateIds++;
        const prev = byId.get(externalId)!;
        keyed[keyed.indexOf(prev)] = row; // later row (a status update) wins
      } else keyed.push(row);
      byId.set(externalId, row);
    } else {
      const baseKey = `${row.date}T${row.time}|${row.partySize}|${row.bookedAt ?? ""}`;
      const n = (seen.get(baseKey) ?? 0) + 1;
      seen.set(baseKey, n);
      row.rowKey = `${baseKey}|${n}`;
      keyed.push(row);
    }
  });

  if (duplicateIds > 0) warnings.push(`${duplicateIds} repeated reservation id(s): kept the last row for each.`);
  if (converted) warnings.push(`Timestamps with a time zone were converted to ${timeZone}.`);
  if (ignoredColumns.length > 0) warnings.push(`Ignored guest columns (never stored): ${ignoredColumns.join(", ")}.`);
  if (source === "prohost") warnings.push("ProHost has no documented export format: columns were matched by common names. Check the mapping looks right.");

  const dates = keyed.map((k) => k.date).sort();
  return { ...base, rows: keyed, errors, warnings, dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null };
}

/* ------------------------------------------------------------------ sales */

export type SalesFormat = "square_summary" | "square_items" | "toast_daily" | "generic";

export type SalesRow = {
  date: string;
  /** 0-23 for an hourly row; -1 for a whole-day (or daypart) row. */
  hour: number;
  /** "" when the row is not a daypart split (e.g. "Lunch", "Dinner"). */
  daypart: string;
  netSales: number;
  covers: number | null;
  checks: number | null;
};

export const SALES_FIELDS: FieldSpec[] = [
  { key: "date", label: "Date", required: true, aliases: ["date", "businessdate", "day", "saledate", "salesdate", "servicedate", "reportdate", "orderdate", "closeddate", "paiddate"] },
  { key: "hour", label: "Hour / time", aliases: ["hour", "hourofday", "time", "starttime", "timeslot", "hourstart", "hourlabel"] },
  { key: "daypart", label: "Daypart", aliases: ["daypart", "dayperiod", "meal", "mealperiod", "servicetype", "shift", "revenuecenter", "service"] },
  { key: "netSales", label: "Net sales", required: true, aliases: ["netsales", "netsale", "netrevenue", "netamount", "net", "salesnet", "adjustedsales", "sales", "revenue", "totalnetsales"] },
  { key: "covers", label: "Covers / guests", aliases: ["covers", "guestcount", "guests", "numberofguests", "numguests", "pax", "cover", "numberofcovers", "totalguests", "guestcounts"] },
  { key: "checks", label: "Checks / orders", aliases: ["checks", "ordercount", "orders", "checkcount", "tickets", "transactions", "numberofchecks", "transactioncount", "numberoforders", "totalorders", "totalchecks", "txcount"] },
  { key: "transactionId", label: "Transaction id (line-level exports)", aliases: ["transactionid", "orderid", "checkid", "paymentid", "ticketid", "receiptnumber", "receipt"] },
  { key: "location", label: "Location", aliases: ["location", "locationname", "store", "restaurant", "site"] },
];

const SALES_FORMAT_LABEL: Record<SalesFormat, string> = {
  square_summary: "Square sales summary (by day)",
  square_items: "Square items / transactions export",
  toast_daily: "Toast-style daily export",
  generic: "Generic sales CSV",
};

export function detectSalesFormat(headers: string[]): SalesFormat {
  const n = new Set(headers.map(normalizeHeader));
  const has = (...h: string[]) => h.every((x) => n.has(x));
  const any = (...h: string[]) => h.some((x) => n.has(x));
  if (has("date", "time", "netsales") && any("transactionid", "paymentid") && any("item", "category", "qty", "grosssales", "paymentid")) return "square_items";
  if (any("businessdate") && any("netsales", "netamount")) return "toast_daily";
  if (has("date", "netsales") && !any("time", "hour") && any("grosssales", "totalcollected", "refunds", "discountsandcomps", "giftcardsales", "partialrefunds")) return "square_summary";
  if (has("date", "netsales") && any("guestcount", "numberofguests") && any("ordercount", "orders")) return "toast_daily";
  return "generic";
}

export type SalesParseOptions = {
  mapping?: Record<string, string | null>;
  format?: SalesFormat;
  timeZone?: string;
  dateOrder?: DateOrder;
  /** Sales cannot be in the future. Defaults to now; tests pass a fixed date. */
  today?: Date;
};

export type SalesParse = {
  format: SalesFormat;
  formatLabel: string;
  rows: SalesRow[];
  errors: RowError[];
  warnings: string[];
  headers: string[];
  mapping: Record<string, string | null>;
  missingRequired: string[];
  needsMapping: boolean;
  totalRows: number;
  dateRange: { from: string; to: string } | null;
};

const hourFromCell = (raw: string, tz: string): number | null => {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{1,2}$/.test(s)) {
    const n = Number(s);
    return n >= 0 && n <= 23 ? n : null;
  }
  const t = parseTimeCell(s, tz);
  return t ? Number(t.slice(0, 2)) : null;
};

export function parseSalesCsv(text: string, options: SalesParseOptions = {}): SalesParse {
  const timeZone = options.timeZone ?? "America/Los_Angeles";
  const today = stampToday(options.today ?? new Date());
  const table = parseCsvTable(text);
  const format = options.format ?? detectSalesFormat(table.headers);
  const resolved = resolveMapping(table.headers, SALES_FIELDS, options.mapping);
  const warnings: string[] = [];
  const errors: RowError[] = [];
  const base = {
    format,
    formatLabel: SALES_FORMAT_LABEL[format],
    headers: table.headers,
    mapping: resolved.mapping,
    missingRequired: resolved.missingRequired,
    needsMapping: resolved.missingRequired.length > 0,
    totalRows: table.rows.length,
  };

  if (table.headers.length === 0) {
    return { ...base, rows: [], errors: [{ row: 1, message: "The file is empty." }], warnings, dateRange: null, needsMapping: false };
  }

  // Net sales fallback: a gross-sales column (clearly warned) beats refusing the file.
  if (resolved.indexes.netSales === null && !("netSales" in (options.mapping ?? {}))) {
    const gi = table.headers.findIndex((h) => normalizeHeader(h) === "grosssales");
    if (gi >= 0) {
      resolved.indexes.netSales = gi;
      resolved.mapping.netSales = table.headers[gi];
      resolved.missingRequired = resolved.missingRequired.filter((k) => k !== "netSales");
      base.mapping = resolved.mapping;
      base.missingRequired = resolved.missingRequired;
      base.needsMapping = resolved.missingRequired.length > 0;
      warnings.push("No Net Sales column: using Gross Sales (it includes discounts). Pick Net Sales in the mapping if available.");
    }
  }
  if (base.needsMapping) {
    return { ...base, rows: [], errors: [], warnings: [`Could not find a column for: ${resolved.missingRequired.join(", ")}. Choose them in the mapping step.`], dateRange: null };
  }

  const ix = resolved.indexes;
  const cell = (r: string[], key: string) => (ix[key] === null || ix[key] === undefined ? "" : (r[ix[key]!] ?? ""));
  const order: "mdy" | "dmy" = options.dateOrder && options.dateOrder !== "auto" ? options.dateOrder : detectDateOrder(table.rows.map((r) => cell(r, "date")));
  if ((!options.dateOrder || options.dateOrder === "auto") && order === "dmy") warnings.push("Dates look like day/month/year; reading them that way.");

  const lineLevel = format === "square_items" || (ix.transactionId !== null && ix.hour !== null && ix.covers === null && ix.checks === null);
  type Acc = { netSales: number; covers: number | null; checks: number | null; tx: Set<string>; lineCount: number };
  const acc = new Map<string, Acc & { date: string; hour: number; daypart: string }>();
  const locations = new Set<string>();
  let skippedTotals = 0;
  let converted = false;

  table.rows.forEach((r, i) => {
    const line = table.lines[i];
    const fail = (field: string, message: string, value?: string) => errors.push({ row: line, field, message, value });

    const dateRaw = cell(r, "date");
    if (/^(grand\s+)?totals?\b/i.test(dateRaw.trim()) || /^(grand\s+)?totals?$/i.test(cell(r, "location").trim())) {
      skippedTotals++;
      return;
    }
    const dt = parseDateTimeCell(dateRaw, order, timeZone);
    if (!dt) return fail("date", "Not a recognizable date.", dateRaw);
    if (dt.converted) converted = true;
    if (dt.date > today) return fail("date", "Date is in the future.", dateRaw);
    if (dt.date < "2000-01-01") return fail("date", "Date is before 2000.", dateRaw);

    const salesRaw = cell(r, "netSales");
    const net = parseMoney(salesRaw);
    if (net === null) return fail("netSales", "Net sales is not a number.", salesRaw);
    if (net < 0 && !lineLevel) return fail("netSales", "Net sales is negative.", salesRaw);

    let hour = -1;
    if (ix.hour !== null) {
      const hRaw = cell(r, "hour");
      if (hRaw) {
        const h = hourFromCell(hRaw, timeZone);
        if (h === null) return fail("hour", "Not a recognizable hour or time.", hRaw);
        hour = h;
      } else if (dt.time) hour = Number(dt.time.slice(0, 2));
      else if (lineLevel) return fail("hour", "Missing time on a line-level row.");
    } else if (dt.time && lineLevel) {
      hour = Number(dt.time.slice(0, 2));
    }

    const daypart = cell(r, "daypart").trim();
    const covRaw = cell(r, "covers");
    const covers = covRaw ? parseCount(covRaw) : null;
    if (covRaw && covers === null) return fail("covers", "Covers is not a whole number.", covRaw);
    const chkRaw = cell(r, "checks");
    const checks = chkRaw ? parseCount(chkRaw) : null;
    if (chkRaw && checks === null) return fail("checks", "Checks is not a whole number.", chkRaw);

    const loc = cell(r, "location").trim();
    if (loc) locations.add(loc);

    const key = `${dt.date}|${hour}|${daypart}`;
    let a = acc.get(key);
    if (!a) {
      a = { date: dt.date, hour, daypart, netSales: 0, covers: null, checks: null, tx: new Set(), lineCount: 0 };
      acc.set(key, a);
    }
    a.netSales += net;
    a.lineCount++;
    if (covers !== null) a.covers = (a.covers ?? 0) + covers;
    if (checks !== null) a.checks = (a.checks ?? 0) + checks;
    const tx = cell(r, "transactionId").trim();
    if (tx) a.tx.add(tx);
  });

  const rows: SalesRow[] = [...acc.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour || a.daypart.localeCompare(b.daypart))
    .map((a) => ({
      date: a.date,
      hour: a.hour,
      daypart: a.daypart,
      netSales: Math.round(a.netSales * 100) / 100,
      covers: a.covers,
      checks: a.checks ?? (a.tx.size > 0 ? a.tx.size : null),
    }));

  // Aggregation can still produce a negative bucket (refund-heavy hour): drop it with a clear error.
  const valid = rows.filter((r) => {
    if (r.netSales < 0) {
      errors.push({ row: 0, field: "netSales", message: `Net sales for ${r.date}${r.hour >= 0 ? ` hour ${r.hour}` : ""} adds up negative (${r.netSales}).` });
      return false;
    }
    return true;
  });

  if (lineLevel) warnings.push("Line-level export: rolled up to hourly sales and checks (unique transaction ids).");
  if (skippedTotals > 0) warnings.push(`Skipped ${skippedTotals} total row(s).`);
  if (locations.size > 1) warnings.push(`File has ${locations.size} locations (${[...locations].slice(0, 4).join(", ")}). Their sales were added together: export one location at a time.`);
  if (converted) warnings.push(`Timestamps with a time zone were converted to ${timeZone}.`);
  if (format === "square_items" || format === "square_summary") warnings.push("Square exports use the location's local time and Net Sales (gross sales minus returns, discounts and comps; tax and tips excluded).");
  const covered = new Set(valid.map((r) => r.covers).filter((c) => c !== null)).size;
  if (covered === 0) warnings.push("No covers column: average check and reservation-based forecasting need covers (or at least checks).");

  const dates = valid.map((r) => r.date).sort();
  return { ...base, rows: valid, errors, warnings, dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null };
}

/* ------------------------------------------------------------------ templates */

export const SALES_TEMPLATE_CSV = toCsv([
  ["date", "hour", "daypart", "net_sales", "covers", "checks"],
  ["2026-11-14", "", "", 14250.5, 412, 168],
  ["2026-11-15", "", "", 11890, 351, 140],
  ["2026-11-16", "", "", 7420.25, 218, 91],
]);

export const SALES_HOURLY_TEMPLATE_CSV = toCsv([
  ["date", "hour", "net_sales", "covers", "checks"],
  ["2026-11-14", 17, 2310.5, 66, 27],
  ["2026-11-14", 18, 3105, 91, 38],
  ["2026-11-14", 19, 3380.75, 98, 40],
]);

export const RESERVATIONS_TEMPLATE_CSV = toCsv([
  ["reservation_id", "reservation_date", "reservation_time", "party_size", "status", "created_at", "channel"],
  ["R-1001", "2026-12-05", "18:30", 4, "booked", "2026-11-28 14:12", "web"],
  ["R-1002", "2026-12-05", "19:00", 2, "seated", "2026-12-01 09:40", "phone"],
  ["R-1003", "2026-12-05", "19:15", 6, "cancelled", "2026-11-30 20:05", "web"],
  ["R-1004", "2026-12-05", "20:00", 2, "no-show", "2026-12-04 11:30", "web"],
]);

export const SUPPORTED_FORMATS = {
  sales: Object.values(SALES_FORMAT_LABEL),
  reservations: [SOURCE_LABEL.opentable, SOURCE_LABEL.prohost, SOURCE_LABEL.generic],
};
