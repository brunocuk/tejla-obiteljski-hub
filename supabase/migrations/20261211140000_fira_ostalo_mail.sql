-- FIRA ne maila fiskalne racune s nacinom placanja OSTALO (potvrda FIRA
-- podrske, 11.12.2026.), a bas tako idu racuni od 0,00 EUR (Tejla kredit
-- pokrio sve). Fallback po njihovoj uputi: PDF se dohvaca kroz
-- GET /webshop/erp/invoice/{id}/pdf i salje kupcu iz naseg sustava.
-- customer_emailed_at garantira slanje TOCNO JEDNOM (Matejin zahtjev).
ALTER TABLE public.invoice_jobs
  ADD COLUMN customer_emailed_at timestamptz;
