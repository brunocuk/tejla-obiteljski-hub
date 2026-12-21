/**
 * Prolazne infrastrukturne greške (Supabase/PostgREST) koje korisniku ne
 * smiju stizati sirove. Primjer iz produkcije 21.12.2026.: PGRST303
 * "JWT issued at future" (razmak satova Auth i PostgREST servisa) je
 * Mateji ispisao "Stvaranje obitelji nije uspjelo: JWT issued at future".
 * Takve poruke zamjenjujemo uputom da se pokuša ponovno.
 */
export function isTransientBackendError(message: string): boolean {
  return /\bjwt\b|token|PGRST30[123]|fetch failed|failed to fetch|network/i.test(message);
}

export const TRANSIENT_BACKEND_ERROR_TEXT =
  "Veza s Tejlom je nakratko zapela. Pričekaj nekoliko sekundi i pokušaj ponovno.";
