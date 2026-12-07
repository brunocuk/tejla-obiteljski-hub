-- Racuni s Tejla kreditom (program preporuka). Uputa racunovotkinje kroz
-- Mateju (7.12.2026.): svaki racun na koji je primijenjen kredit iskazuje
-- punu cijenu, popust iz kredita i konacni iznos; racun se izdaje i kad
-- kredit pokrije cijeli iznos (0,00 EUR, bez kartične naplate).
-- amount_total ostaje KONACNO NAPLACENI iznos (pragovi PDV/OSS se ne mijenjaju);
-- amount_full je puna cijena prije kredita (null za stare redove i storno),
-- amount_credit je iskoristeni kredit u centima.

alter table public.invoice_jobs
  add column amount_full integer,
  add column amount_credit integer not null default 0;
