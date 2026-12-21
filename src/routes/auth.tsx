import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { recordLegalAcceptance } from "@/lib/legal.functions";
import {
  getPendingInviteContext,
  recordChildAccountSelfConsent,
} from "@/lib/consents.functions";
import { childAccountConsentText, type AgeGroup } from "@/lib/consents";
import {
  TRANSIENT_BACKEND_ERROR_TEXT,
  isTransientBackendError,
} from "@/lib/transient-backend-error";

type InviteContext = {
  role: "parent" | "child";
  ageGroup: AgeGroup | null;
  childName: string;
  familyName: string;
} | null;

export const Route = createFileRoute("/auth")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Prijava · Tejla" },
      {
        name: "description",
        content: "Prijavi se ili otvori svoj Tejla račun: termini, zadaci i podsjetnici za cijelu obitelj.",
      },
      { property: "og:title", content: "Prijava · Tejla" },
      {
        property: "og:description",
        content: "Prijavi se ili otvori svoj Tejla račun: termini, zadaci i podsjetnici za cijelu obitelj.",
      },
    ],
  }),
  component: AuthPage,
});

const inputClass =
  "w-full rounded-2xl border border-border bg-card px-4 py-3 text-[15px] outline-none focus:border-primary";

function AuthPage() {
  const navigate = useNavigate();
  const recordAcceptance = useServerFn(recordLegalAcceptance);
  // Javna registracija otvorena 19.12.2026.; UI dodan 21.12. (do tada je
  // ekran nudio samo prijavu, a posjetitelji s landinga nisu se imali gdje
  // registrirati).
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  // Invitation links arrive with #type=invite (or recovery) and an active session.
  const [inviteMode, setInviteMode] = useState(false);
  const loadInviteContext = useServerFn(getPendingInviteContext);
  const recordChildConsent = useServerFn(recordChildAccountSelfConsent);
  const [inviteContext, setInviteContext] = useState<InviteContext>(null);
  const [childConsentChecked, setChildConsentChecked] = useState(false);

  useEffect(() => {
    const hash = window.location.hash;
    const isInvite = hash.includes("type=invite") || hash.includes("type=recovery");
    if (isInvite) {
      setInviteMode(true);
      // Dobna skupina i imena za tekst privole djeteta (mail "PRIVOLE" 16.11.).
      // Sesija nastaje tek kad klijent obradi hash tokene, pa se kontekst
      // dohvaca nakon sto je sesija stvarno tu; bez konteksta ekran radi kao
      // obicna pozivnica.
      const waitForSession = async () => {
        const { data } = await supabase.auth.getSession();
        if (data.session) return true;
        return new Promise<boolean>((resolve) => {
          const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
            if (session) {
              sub.subscription.unsubscribe();
              resolve(true);
            }
          });
          window.setTimeout(() => {
            sub.subscription.unsubscribe();
            resolve(false);
          }, 8000);
        });
      };
      void waitForSession()
        .then((ready) => (ready ? loadInviteContext({ data: undefined }) : null))
        .then((ctx) => setInviteContext(ctx as InviteContext))
        .catch(() => setInviteContext(null));
      return;
    }
    void supabase.auth.getSession().then(({ data }) => {
      if (data.session) navigate({ to: "/", replace: true });
    });
    // Link za potvrdu registracije (#type=signup) stvara sesiju tek kad je
    // klijent obradi; bez ovoga bi potvrdjeni korisnik ostao na /auth.
    const { data: authSub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) navigate({ to: "/", replace: true });
    });
    return () => authSub.subscription.unsubscribe();
    // loadInviteContext je stabilan server fn wrapper; namjerno izvan deps-a
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate]);

  const childInvite = inviteContext?.role === "child";
  const childTeenInvite = childInvite && inviteContext?.ageGroup === "16-17";
  const childYoungInvite = childInvite && inviteContext?.ageGroup === "10-15";

  async function onSetPassword(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (password.length < 8) {
      setError("Lozinka mora imati najmanje 8 znakova.");
      return;
    }
    if (password !== password2) {
      setError("Lozinke se ne podudaraju.");
      return;
    }
    if (childTeenInvite && !childConsentChecked) {
      setError("Za nastavak potvrdi privolu za svoj račun (kvačica iznad gumba).");
      return;
    }
    setBusy(true);
    try {
      const { error: err } = await supabase.auth.updateUser({
        password,
        ...(name.trim() ? { data: { name: name.trim() } } : {}),
      });
      if (err) {
        setError("Postavljanje lozinke nije uspjelo. Otvori poziv ponovno iz e-maila.");
        return;
      }
      // Evidencija prihvata (recenica iznad gumba); neuspjeh ne blokira,
      // LegalGate trazi potvrdu ponovno ako zapis ne postoji.
      try {
        await recordAcceptance({ data: { method: "obiteljska-pozivnica-registracija" } });
      } catch {
        // namjerno progutano
      }
      if (childTeenInvite) {
        // Privola 16-17 pri aktivaciji (tocka 1 iz maila "PRIVOLE"); evidencija
        // na serveru, neuspjeh ne rusi aktivaciju.
        try {
          await recordChildConsent({ data: undefined });
        } catch {
          // namjerno progutano
        }
      }
      navigate({ to: "/", replace: true });
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Unesi ispravnu e-mail adresu.");
      return;
    }
    if (password.length < 8) {
      setError("Lozinka mora imati najmanje 8 znakova.");
      return;
    }

    setBusy(true);
    try {
      const { error: err } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (err) {
        setError("Neispravan e-mail ili lozinka.");
        return;
      }
      navigate({ to: "/", replace: true });
    } finally {
      setBusy(false);
    }
  }

  async function onSignup(event: FormEvent) {
    event.preventDefault();
    setError("");
    setInfo("");

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Unesi ispravnu e-mail adresu.");
      return;
    }
    if (password.length < 8) {
      setError("Lozinka mora imati najmanje 8 znakova.");
      return;
    }
    if (password !== password2) {
      setError("Lozinke se ne podudaraju.");
      return;
    }

    setBusy(true);
    try {
      const { data, error: err } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: { emailRedirectTo: `${window.location.origin}/auth` },
      });
      if (err) {
        setError(
          isTransientBackendError(err.message)
            ? TRANSIENT_BACKEND_ERROR_TEXT
            : "Registracija nije uspjela. Pokušaj ponovno za nekoliko trenutaka.",
        );
        return;
      }
      if (data.session) {
        // Potvrda maila iskljucena: sesija postoji odmah.
        navigate({ to: "/", replace: true });
        return;
      }
      // Ista poruka i kad adresa vec postoji (Supabase je tada ne otkriva).
      setInfo(
        "Poslali smo ti e-mail za potvrdu registracije. Otvori link iz maila i prijava kreće. Ako maila nema, provjeri neželjenu poštu.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function onForgot(event: FormEvent) {
    event.preventDefault();
    setError("");
    setInfo("");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Unesi ispravnu e-mail adresu.");
      return;
    }
    setBusy(true);
    try {
      const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      // Rate limit NIJE tajna koju stitimo (ne otkriva postoji li adresa),
      // a lazni "poslali smo" korisnika ostavlja da ceka mail koji ne stize.
      if (err && (err.status === 429 || /rate ?limit/i.test(err.message))) {
        setError(
          "Previše zahtjeva u kratkom vremenu. Pričekaj minutu-dvije pa zatraži link ponovno.",
        );
        return;
      }
      // Never reveal whether the address exists.
      setInfo(
        "Ako taj e-mail postoji u Tejli, poslali smo link za promjenu lozinke. Provjeri i mapu neželjene pošte.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center bg-background px-5 py-10">
      <h1 className="text-[28px] font-bold leading-tight tracking-tight text-foreground">
        Tejla
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {inviteMode
          ? "Pozvan/a si u obiteljski prostor. Postavi lozinku i završi prijavu."
          : forgotMode
            ? "Upiši svoj e-mail i poslat ćemo ti link za novu lozinku."
            : mode === "signup"
              ? "Otvori svoj Tejla račun. Prvih 14 dana besplatno, bez kartice."
              : "Prijavi se u svoj Tejla prostor."}
      </p>

      {inviteMode ? (
        <form onSubmit={onSetPassword} className="mt-7 space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Ime
            </span>
            <input
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Lozinka
            </span>
            <input
              className={inputClass}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Ponovi lozinku
            </span>
            <input
              className={inputClass}
              type="password"
              value={password2}
              onChange={(e) => setPassword2(e.target.value)}
              autoComplete="new-password"
            />
          </label>

          {error ? <p className="text-sm font-medium text-destructive">{error}</p> : null}

          {childInvite ? (
            /* Obavijest djetetu pri aktivaciji racuna (Matejin tekst, 11.12.2026.) */
            <p className="rounded-2xl bg-primary-soft px-4 py-3 text-sm leading-relaxed text-accent-foreground">
              U Tejli možeš dodavati svoje obveze. Odrasli u tvojem obiteljskom prostoru mogu
              vidjeti što uneseš, a druga djeca to vide ovisno o postavkama pristupa. Ako imaš
              pitanje ili želiš pomoć, piši nam na{" "}
              <a href="mailto:tejla@tejla.app" className="font-semibold underline underline-offset-2">
                tejla@tejla.app
              </a>
              .
            </p>
          ) : null}

          {childTeenInvite && inviteContext ? (
            <label className="flex items-start gap-3 rounded-2xl bg-primary-soft px-4 py-3">
              <input
                type="checkbox"
                checked={childConsentChecked}
                onChange={(e) => setChildConsentChecked(e.target.checked)}
                className="mt-1 size-4 shrink-0 accent-[var(--primary)]"
              />
              <span className="text-sm leading-relaxed text-accent-foreground">
                {childAccountConsentText(
                  "16-17",
                  inviteContext.childName || "ja",
                  inviteContext.familyName || "obitelji",
                )}{" "}
                Privolu mogu povući u postavkama.
              </span>
            </label>
          ) : null}

          {childYoungInvite ? (
            <p className="rounded-2xl bg-primary-soft px-4 py-3 text-sm leading-relaxed text-accent-foreground">
              Privolu za tvoj račun dao je tvoj roditelj ili skrbnik. Kad navršiš 16 godina, u
              postavkama ćeš moći sam/a upravljati svojim privolama.
            </p>
          ) : null}

          <p className="pt-1 text-xs leading-relaxed text-muted-foreground">
            Nastavkom prihvaćaš{" "}
            <a
              href="/uvjeti"
              target="_blank"
              rel="noreferrer"
              className="font-semibold underline underline-offset-2"
            >
              Uvjete korištenja
            </a>{" "}
            i potvrđuješ da si pročitao/la{" "}
            <a
              href="/privatnost"
              target="_blank"
              rel="noreferrer"
              className="font-semibold underline underline-offset-2"
            >
              Pravila privatnosti
            </a>
            .
          </p>

          <button
            type="submit"
            disabled={busy}
            className="mt-2 w-full rounded-3xl px-6 py-4 text-base font-bold text-primary-foreground disabled:opacity-60"
            style={{ backgroundImage: "var(--gradient-primary)", boxShadow: "var(--shadow-float)" }}
          >
            Pridruži se obitelji
          </button>
        </form>
      ) : forgotMode ? (
        <>
          <form onSubmit={onForgot} className="mt-7 space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                E-mail
              </span>
              <input
                className={inputClass}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </label>

            {error ? <p className="text-sm font-medium text-destructive">{error}</p> : null}
            {info ? <p className="text-sm font-medium text-accent-foreground">{info}</p> : null}

            <button
              type="submit"
              disabled={busy}
              className="mt-2 w-full rounded-3xl px-6 py-4 text-base font-bold text-primary-foreground disabled:opacity-60"
              style={{
                backgroundImage: "var(--gradient-primary)",
                boxShadow: "var(--shadow-float)",
              }}
            >
              {busy ? "Šaljem…" : "Pošalji link za novu lozinku"}
            </button>
          </form>

          <button
            type="button"
            onClick={() => {
              setForgotMode(false);
              setError("");
              setInfo("");
            }}
            className="mt-4 text-sm font-semibold text-muted-foreground underline underline-offset-4"
          >
            Natrag na prijavu
          </button>
        </>
      ) : (
        <>
          <form onSubmit={mode === "signup" ? onSignup : onSubmit} className="mt-7 space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                E-mail
              </span>
              <input
                className={inputClass}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Lozinka
              </span>
              <input
                className={inputClass}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
              />
            </label>

            {mode === "signup" ? (
              <label className="block">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Ponovi lozinku
                </span>
                <input
                  className={inputClass}
                  type="password"
                  value={password2}
                  onChange={(e) => setPassword2(e.target.value)}
                  autoComplete="new-password"
                />
              </label>
            ) : null}

            {error ? <p className="text-sm font-medium text-destructive">{error}</p> : null}
            {info ? <p className="text-sm font-medium text-accent-foreground">{info}</p> : null}

            {mode === "signup" ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                Registracijom prihvaćaš{" "}
                <a href="/uvjeti" className="underline underline-offset-2">
                  Uvjete korištenja
                </a>{" "}
                i potvrđuješ da si pročitao/la{" "}
                <a href="/privatnost" className="underline underline-offset-2">
                  Pravila privatnosti
                </a>
                .
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busy}
              className="mt-2 w-full rounded-3xl px-6 py-4 text-base font-bold text-primary-foreground disabled:opacity-60"
              style={{
                backgroundImage: "var(--gradient-primary)",
                boxShadow: "var(--shadow-float)",
              }}
            >
              {mode === "signup" ? "Registriraj se" : "Prijavi se"}
            </button>
          </form>

          {mode === "login" ? (
            <button
              type="button"
              onClick={() => {
                setForgotMode(true);
                setError("");
                setInfo("");
              }}
              className="mt-4 text-sm font-semibold text-muted-foreground underline underline-offset-4"
            >
              Zaboravljena lozinka?
            </button>
          ) : null}

          <div className="card-soft mt-6 space-y-2 p-5">
            {mode === "signup" ? (
              <>
                <p className="text-sm font-semibold">Već imaš račun?</p>
                <button
                  type="button"
                  onClick={() => {
                    setMode("login");
                    setError("");
                    setInfo("");
                  }}
                  className="text-sm font-semibold text-accent-foreground underline underline-offset-4"
                >
                  Prijavi se
                </button>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold">Nemaš račun?</p>
                <p className="text-sm text-muted-foreground">
                  Prvih 14 dana besplatno, bez kartice.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setMode("signup");
                    setError("");
                    setInfo("");
                  }}
                  className="text-sm font-semibold text-accent-foreground underline underline-offset-4"
                >
                  Registriraj se
                </button>
              </>
            )}
          </div>
        </>
      )}

      <p className="mt-8 text-center text-xs text-muted-foreground">
        <a href="/privatnost" className="underline underline-offset-2">
          Pravila privatnosti
        </a>{" "}
        ·{" "}
        <a href="/uvjeti" className="underline underline-offset-2">
          Uvjeti korištenja
        </a>{" "}
        ·{" "}
        <a href="/pohrana" className="underline underline-offset-2">
          Postavke pohrane
        </a>
      </p>
    </div>
  );
}
