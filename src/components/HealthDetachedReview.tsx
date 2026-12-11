import { useState } from "react";
import type { DetachedHealthEvent } from "@/lib/consents.server";

/**
 * Pregled zajednickih termina nakon povlacenja privole za spremanje
 * (Matejin zahtjev 11.12.2026.): osoba je uklonjena s termina, ali naslov
 * ili biljeska (slobodan tekst) mogu i dalje sadrzavati njen zdravstveni
 * podatak. Ovdje se svaki takav termin moze odmah urediti, bez odlaska u
 * kalendar. Spremanje ide kroz onSave (klijentski Supabase, RLS vrijedi).
 */
export function HealthDetachedReview({
  memberName,
  events,
  onSave,
  onDone,
}: {
  memberName: string;
  events: DetachedHealthEvent[];
  onSave: (id: string, title: string, notes: string) => Promise<void>;
  onDone: () => void;
}) {
  return (
    <div className="space-y-3 rounded-2xl bg-primary-soft p-4">
      <p className="text-sm leading-relaxed text-accent-foreground">
        <strong>{memberName}</strong> je uklonjen/a iz{" "}
        {events.length === 1 ? "ovog zajedničkog termina" : "ovih zajedničkih termina"}. Ako
        naslov ili bilješka još sadrže zdravstveni podatak o toj osobi, ovdje ih odmah urediš.
      </p>
      {events.map((event) => (
        <ReviewItem key={event.id} event={event} onSave={onSave} />
      ))}
      <button
        type="button"
        onClick={onDone}
        className="w-full rounded-2xl border border-border bg-background px-4 py-2.5 text-sm font-semibold text-muted-foreground"
      >
        Gotovo
      </button>
    </div>
  );
}

function formatEventDate(date: string | null): string {
  if (!date) return "";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("hr-HR", { dateStyle: "medium" }).format(parsed);
}

function ReviewItem({
  event,
  onSave,
}: {
  event: DetachedHealthEvent;
  onSave: (id: string, title: string, notes: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(event.title ?? "");
  const [notes, setNotes] = useState(event.notes ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const dirty = title !== (event.title ?? "") || notes !== (event.notes ?? "");

  async function save() {
    setState("saving");
    try {
      await onSave(event.id, title, notes);
      setState("saved");
    } catch {
      setState("error");
    }
  }

  return (
    <div className="space-y-2 rounded-2xl border border-border bg-background p-3">
      <p className="text-xs font-semibold text-muted-foreground">
        {formatEventDate(event.date) || "Bez datuma"}
      </p>
      <label className="block text-xs font-semibold text-muted-foreground">
        Naslov
        <input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setState("idle");
          }}
          className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-medium text-foreground"
        />
      </label>
      <label className="block text-xs font-semibold text-muted-foreground">
        Bilješka
        <textarea
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value);
            setState("idle");
          }}
          rows={2}
          className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-medium text-foreground"
        />
      </label>
      <div className="flex items-center justify-between gap-2">
        {state === "saved" ? (
          <p className="text-xs font-semibold text-accent-foreground">Spremljeno.</p>
        ) : state === "error" ? (
          <p className="text-xs font-semibold text-destructive">
            Spremanje nije uspjelo. Pokušaj ponovno.
          </p>
        ) : (
          <span />
        )}
        <button
          type="button"
          disabled={state === "saving" || !dirty}
          onClick={() => void save()}
          className="rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground disabled:opacity-50"
        >
          {state === "saving" ? "Spremam…" : "Spremi"}
        </button>
      </div>
    </div>
  );
}
