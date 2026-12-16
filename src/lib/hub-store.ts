import { useEffect, useSyncExternalStore } from "react";
import { resolveAssignee } from "./family";
import { normalizeCategory } from "./reminders";
import {
  NO_RECURRENCE,
  WEEKDAY_CODES,
  type EventRecurrence,
  type RecurrenceFreq,
  type WeekdayCode,
} from "./recurrence";
import { mapExceptionText, sanitizeExcludeCodes } from "./recurrence-exclude";
import { allowsStorage } from "./storage-consent";
import { normalizeClockTime } from "./time-normalize";


const FREQS: RecurrenceFreq[] = ["daily", "weekly", "monthly"];

/**
 * Tejla's raw recurrence object -> the one recurrence shape the app stores.
 * Anything unrecognized degrades to "no repeat", so a hallucinated rule can
 * never silently create an endless series.
 */
function normalizeRecurrence(raw: unknown, type: "event" | "task"): EventRecurrence {
  if (type === "task" || !raw || typeof raw !== "object") return NO_RECURRENCE;
  const r = raw as Record<string, unknown>;
  const freq = FREQS.find((f) => f === String(r["freq"] ?? "").trim().toLowerCase()) ?? null;
  if (!freq) return NO_RECURRENCE;
  const interval = Number(r["interval"]);
  const until = String(r["until"] ?? "").trim();
  let byday: WeekdayCode[] = Array.isArray(r["byday"])
    ? (r["byday"] as unknown[])
        .map((d) => String(d).trim().toUpperCase())
        .filter((d): d is WeekdayCode => (WEEKDAY_CODES as readonly string[]).includes(d))
    : [];
  let usedFreq = freq;

  // "svaki radni dan" is a weekly Mon-Fri rule, never a daily one with a
  // weekend exception bolted on.
  const note = String(r["note"] ?? "").trim();
  const mapped = mapExceptionText(note);
  if (mapped.workdays) {
    usedFreq = "weekly";
    byday = ["MO", "TU", "WE", "TH", "FR"];
  }

  return {
    freq: usedFreq,
    interval: Number.isFinite(interval) && interval >= 1 ? Math.min(52, Math.floor(interval)) : 1,
    byday,
    until: /^\d{4}-\d{2}-\d{2}$/.test(until) ? until : "",
    note: mapped.note,
    exclude: sanitizeExcludeCodes([...sanitizeExcludeCodes(r["exclude"]), ...mapped.exclude]),
  };
}

const EVENTS_STORAGE_KEY = "family-hub-events";

export type ExtractedItem = {
  person: string;
  /**
   * Legacy single-member representation: AI output, WHOLE_FAMILY ("Svi") and
   * older persisted drafts. `assignee_ids` wins whenever it is non-empty.
   */
  assignee: string;
  /** Explicitly chosen family member ids; empty means "fall back to `assignee`". */
  assignee_ids: string[];
  title: string;
  category: string;
  date: string;
  time: string;
  /** End of a stated time range ("od 18:15 do 20:15"); "" when not stated. */
  end_time: string;
  location: string;
  deadline: string;
  amount: string;
  things_to_bring: string[];
  action_required: string;
  subject: string;
  notes: string;
  confidence: number;
  dayMonth: string;
  needsYear: boolean;
  /** True when the spoken date was ambiguous and the user must confirm it. */
  dateUncertain?: boolean;
  /** "event" = happens at a time, "task" = something to do (can be completed). */
  type: "event" | "task";
  /** True when the user explicitly asked to be reminded ("podsjeti me"). */
  reminder_intent: boolean;
  /** Explicit reminder clock time "HH:MM" when it was stated. */
  reminder_time: string;
  /** Absolute reminder moment (ISO) resolved from relative speech ("za 5 minuta"). */
  reminder_at: string;
  /** Requested repeat, e.g. "hourly" / "until_done". */
  reminder_recurrence: string;
  /** Who should be notified: "me" | "all_parents" | "named" | "" (unspecified). */
  reminder_scope: string;
  /** Names spoken when reminder_scope is "named". */
  reminder_people: string[];
  /** Index of the event in the same analysis this task belongs to (-1 = none). */
  link_to: number;
  /** Repeat rule Tejla recognized ("svaki utorak"); events only. */
  recurrence: EventRecurrence;
  /** Exception Tejla could not resolve, e.g. "osim školskih praznika". */
  exception_note: string;
  /** Zdravstveni termin (iz zdravstvenog AI toka); spremanje trazi privolu clana. */
  is_health?: boolean;
};

export type ConfirmedItem = ExtractedItem & { id: string };

type State = { analysis: ExtractedItem[]; confirmed: ConfirmedItem[] };

let state: State & { focusMonth: string } = { analysis: [], confirmed: [], focusMonth: "" };
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const getSnapshot = () => state;

function readSavedEvents(): ConfirmedItem[] {
  if (typeof window === "undefined") return [];
  // Bez privole za svrhu "unosi" lokalni nacrti se niti citaju niti pisu;
  // sesija radi dalje u memoriji (Matejin mail o pohrani, 16.12.2026.).
  if (!allowsStorage("unosi")) return [];
  try {
    const saved = window.localStorage.getItem(EVENTS_STORAGE_KEY);
    if (!saved) return [];
    const parsed: unknown = JSON.parse(saved);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Partial<ConfirmedItem> & { id: string } =>
        Boolean(item && typeof item === "object" && "id" in item && typeof item.id === "string"),
      )
      .map((item) => ({ ...normalizeItem(item), id: item.id }));
  } catch {
    return [];
  }
}

function hydrateConfirmed() {
  if (typeof window === "undefined") return;
  // Bez privole nema pohranjenog stanja; postojece in-memory stanje sesije
  // se NE smije pregaziti praznim citanjem.
  if (!allowsStorage("unosi")) return;
  const confirmed = readSavedEvents();
  if (JSON.stringify(confirmed) !== JSON.stringify(state.confirmed)) {
    state = { ...state, confirmed };
    emit();
  }
}

function saveConfirmed(items: ConfirmedItem[]) {
  if (typeof window === "undefined") return;
  if (!allowsStorage("unosi")) return;
  try {
    window.localStorage.setItem(EVENTS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // The in-memory session still works when browser storage is unavailable.
  }
}

export function useHubStore() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    hydrateConfirmed();
  }, []);
  return snapshot;
}

export function normalizeItem(raw: Partial<ExtractedItem>): ExtractedItem {
  const conf = Number(raw.confidence);
  const rawDate = String(raw.date ?? "").trim();
  const rawNotes = String(raw.notes ?? "");
  const parsed = parseDate(rawDate, rawNotes, String(raw.title ?? ""), String(raw.deadline ?? ""));
  const rawRecurrence = (raw as { recurrence?: unknown }).recurrence;
  const exceptionText = String(raw.exception_note ?? "").trim();
  const baseRecurrence = normalizeRecurrence(
    rawRecurrence && typeof rawRecurrence === "object"
      ? { ...(rawRecurrence as Record<string, unknown>), note: exceptionText || (rawRecurrence as Record<string, unknown>)["note"] }
      : rawRecurrence,
    "event",
  );
  // Exceptions only make sense for a repeat rule; a one-off item keeps the
  // exception text as a plain note and never gets calendar exclusions.
  const recurrenceWithException: EventRecurrence = baseRecurrence.freq
    ? baseRecurrence
    : { ...baseRecurrence, note: exceptionText, exclude: [] };
  return {
    person: String(raw.person ?? ""),
    assignee: raw.assignee ? String(raw.assignee) : resolveAssignee(String(raw.person ?? "")),
    // Older drafts have no ids at all; they keep working through `assignee`.
    assignee_ids: Array.isArray(raw.assignee_ids)
      ? raw.assignee_ids.map(String).filter(Boolean)
      : [],
    title: String(raw.title ?? ""),
    category: normalizeCategory(String(raw.category ?? "")) || String(raw.category ?? ""),
    date: parsed.date,
    dayMonth: parsed.dayMonth,
    needsYear: parsed.needsYear,
    dateUncertain: Boolean(raw.dateUncertain),
    time: normalizeClockTime(raw.time),
    end_time: normalizeClockTime(raw.end_time),

    location: String(raw.location ?? ""),
    deadline: String(raw.deadline ?? ""),
    amount: String(raw.amount ?? ""),
    things_to_bring: Array.isArray(raw.things_to_bring) ? raw.things_to_bring.map(String) : [],
    action_required: String(raw.action_required ?? ""),
    subject: String(raw.subject ?? ""),
    notes: parsed.notes,
    confidence: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0,
    // V1 invariant: a repeating obligation is always stored as an event.
    type: recurrenceWithException.freq ? "event" : raw.type === "task" ? "task" : "event",
    reminder_intent: Boolean(raw.reminder_intent),
    reminder_time: normalizeClockTime(raw.reminder_time),
    reminder_at: String(raw.reminder_at ?? "").trim(),
    reminder_recurrence: String(raw.reminder_recurrence ?? "").trim(),
    reminder_scope: String(raw.reminder_scope ?? "").trim(),
    reminder_people: Array.isArray(raw.reminder_people)
      ? raw.reminder_people.map(String).filter(Boolean)
      : [],
    link_to: Number.isInteger(raw.link_to) ? Number(raw.link_to) : -1,
    recurrence: recurrenceWithException,
    exception_note: recurrenceWithException.note,
    is_health: Boolean(raw.is_health),
  };
}

const MONTHS: Record<string, number> = {
  sijecanj: 1,
  sijecnja: 1,
  veljaca: 2,
  veljace: 2,
  ozujak: 3,
  ozujka: 3,
  travanj: 4,
  travnja: 4,
  svibanj: 5,
  svibnja: 5,
  lipanj: 6,
  lipnja: 6,
  srpanj: 7,
  srpnja: 7,
  kolovoz: 8,
  kolovoza: 8,
  rujan: 9,
  rujna: 9,
  listopad: 10,
  listopada: 10,
  studeni: 11,
  studenog: 11,
  prosinac: 12,
  prosinca: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");
const deaccent = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();

function parseDate(rawDate: string, rawNotes: string, title: string, deadline: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    return { date: rawDate, dayMonth: rawDate.slice(5), needsYear: false, notes: rawNotes };
  }

  const sources: { text: string; isNotes: boolean }[] = [
    { text: rawDate, isNotes: false },
    { text: rawNotes, isNotes: true },
    { text: title, isNotes: false },
    { text: deadline, isNotes: false },
  ];

  for (const src of sources) {
    if (!src.text) continue;
    let day = 0;
    let month = 0;
    let year = 0;
    let matched = "";

    const numeric = src.text.match(/(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})?/);
    if (numeric) {
      matched = numeric[0];
      day = Number(numeric[1]);
      month = Number(numeric[2]);
      year = numeric[3] ? Number(numeric[3]) : 0;
    } else {
      const named = deaccent(src.text).match(/(\d{1,2})\s*\.?\s*([a-z]+)\s*(\d{4})?/);
      const monthName = named?.[2] ?? "";
      if (named && MONTHS[monthName]) {
        matched = named[0];
        day = Number(named[1]);
        month = MONTHS[monthName]!;
        year = named[3] ? Number(named[3]) : 0;
      }
    }

    if (!day || !month || day > 31 || month > 12) continue;

    const dayMonth = `${pad(month)}-${pad(day)}`;
    const notes = src.isNotes
      ? rawNotes
          .replace(matched, "")
          .replace(/^[\s.,;:–-]+/, "")
          .trim()
      : rawNotes;
    return year
      ? { date: `${year}-${dayMonth}`, dayMonth, needsYear: false, notes }
      : { date: "", dayMonth, needsYear: true, notes };
  }

  return { date: "", dayMonth: "", needsYear: false, notes: rawNotes };
}

export function setAnalysis(items: ExtractedItem[]) {
  state = { ...state, analysis: items };
  emit();
}

export function addConfirmed(items: ExtractedItem[]) {
  hydrateConfirmed();
  const withDate = items.find((i) => /^\d{4}-\d{2}-\d{2}$/.test(i.date.trim()));
  const fingerprint = (item: ExtractedItem) =>
    JSON.stringify([
      item.title.trim(),
      item.date.trim(),
      item.time.trim(),
      // Multi-member drafts key on sorted stable ids; legacy drafts keep the
      // exact single-string semantics they had before.
      (item.assignee_ids ?? []).length > 0
        ? [...item.assignee_ids].sort().join(",")
        : item.assignee.trim(),
      item.category.trim(),
      item.notes.trim(),
      item.deadline.trim(),
      item.amount.trim(),
      item.things_to_bring,
    ]);
  const existing = new Set(state.confirmed.map(fingerprint));
  const additions = items
    .map((item, idx) => ({
      ...item,
      person: item.assignee || item.person,
      id: `${Date.now()}-${idx}`,
    }))
    .filter((item) => {
      const key = fingerprint(item);
      if (existing.has(key)) return false;
      existing.add(key);
      return true;
    });
  const confirmed = [...state.confirmed, ...additions];
  state = {
    ...state,
    focusMonth: withDate ? withDate.date.trim().slice(0, 7) : state.focusMonth,
    confirmed,
  };
  saveConfirmed(confirmed);
  emit();
}
