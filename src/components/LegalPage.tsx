import { Link } from "@tanstack/react-router";
import { LEGAL_VERSION, type LegalSection } from "@/lib/legal";

type LegalLink = {
  label: string;
  to: string;
};

type LegalPageProps = {
  title: string;
  intro: string;
  effective: string;
  sections: LegalSection[];
  links: LegalLink[];
};

/* Odlomci su u body stringu odvojeni praznim retkom; "### " na početku
   odlomka označava podnaslov iz izvornog dokumenta. Export i za /pohrana,
   koja uz tekst Obavijesti prikazuje i postavke pohrane. */
export function SectionBody({ body }: { body: string }) {
  return (
    <>
      {body.split("\n\n").map((paragraph, index) =>
        paragraph.startsWith("### ") ? (
          <h3 key={index} className="mt-4 text-[15px] font-semibold text-foreground">
            {paragraph.slice(4)}
          </h3>
        ) : (
          <p key={index} className="mt-2 text-[15px] leading-relaxed text-foreground/90">
            {paragraph}
          </p>
        ),
      )}
    </>
  );
}

export function LegalPage({ title, intro, effective, sections, links }: LegalPageProps) {
  return (
    <main className="mx-auto w-full max-w-2xl bg-background px-5 py-10">
      <p className="text-sm font-semibold text-muted-foreground">Tejla</p>
      <h1 className="mt-1 text-[28px] font-bold leading-tight tracking-tight text-foreground">
        {title}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Verzija {LEGAL_VERSION} · Primjenjuje se od {effective}
      </p>
      <p className="mt-4 text-sm text-muted-foreground">{intro}</p>

      <div className="mt-8 space-y-6">
        {sections.map((section) => (
          <section key={section.title}>
            <h2 className="text-base font-bold text-foreground">{section.title}</h2>
            <SectionBody body={section.body} />
          </section>
        ))}
      </div>

      <div className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-6 text-sm font-semibold">
        {links.map((link) => (
          <Link key={link.to} to={link.to} className="text-primary underline underline-offset-4">
            {link.label}
          </Link>
        ))}
        <Link to="/auth" className="text-muted-foreground underline underline-offset-4">
          Natrag na prijavu
        </Link>
      </div>
    </main>
  );
}
