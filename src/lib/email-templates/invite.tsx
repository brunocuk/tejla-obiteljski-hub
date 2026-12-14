import * as React from 'react'

import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Html,
  Link,
  Preview,
  Text,
} from '@react-email/components'

interface InviteEmailProps {
  siteName: string
  siteUrl: string
  confirmationUrl: string
  /** Ime osobe koja poziva; prazno kad metadata nije stigla (fallback na generički tekst). */
  inviterName?: string
  /** Ime obiteljskog prostora u koji se poziva. */
  familyName?: string
  /** 'child' za dječju pozivnicu (Matejin predložak br. 4), inače odrasla (br. 5). */
  variant?: 'child' | 'adult'
}

/* Kopija: Matejini predlošci br. 4 (dijete) i br. 5 (odrasla osoba),
   konačni tekstovi 14.12.2026. */
export const InviteEmail = ({
  siteName,
  siteUrl,
  confirmationUrl,
  inviterName,
  familyName,
  variant,
}: InviteEmailProps) => {
  const inviter = (inviterName ?? '').trim()
  const family = (familyName ?? '').trim()
  const isChild = variant === 'child'
  const privacyUrl = `${siteUrl.replace(/\/+$/, '')}/privatnost`
  const inviterLabel = inviter || (isChild ? 'Roditelj ili skrbnik' : 'Osoba koja te poziva')
  const spaceLabel = family ? (
    <>
      obiteljski prostor <strong>{family}</strong> u {siteName}
    </>
  ) : (
    <>obiteljski prostor u {siteName}</>
  )
  return (
    <Html lang="hr" dir="ltr">
      <Head />
      <Preview>
        {isChild
          ? `Stigla ti je pozivnica za ${siteName}`
          : inviter
            ? `${inviter} šalje ti poziv u ${siteName}`
            : `Stigla ti je pozivnica za ${siteName}`}
      </Preview>
      <Body style={main}>
        <Container style={container}>
          <Heading style={h1}>
            {isChild ? 'Stigla ti je pozivnica' : `${inviterLabel} te poziva`}
          </Heading>
          <Text style={text}>Bok!</Text>
          {isChild ? (
            <>
              <Text style={text}>
                {inviterLabel} šalje ti poziv u {spaceLabel}.
              </Text>
              <Text style={text}>
                Kad otvoriš pozivnicu, vidjet ćeš kako otvoriti svoj račun, što
                ćeš moći vidjeti u {siteName} i tko može vidjeti tvoje unose.
              </Text>
            </>
          ) : (
            <Text style={text}>
              {inviterLabel} poziva te u {spaceLabel}. Kad prihvatiš poziv,
              možete na jednom mjestu pratiti obveze koje su vam dostupne u
              prostoru.
            </Text>
          )}
          <Button style={button} href={confirmationUrl}>
            {isChild ? 'Otvori pozivnicu' : 'Prihvati pozivnicu'}
          </Button>
          <Text style={text}>
            Ako gumb ne radi, otvori ovaj link:
            <br />
            <Link href={confirmationUrl} style={link}>
              {confirmationUrl}
            </Link>
          </Text>
          {isChild ? (
            <Text style={footer}>
              Pozivnica vrijedi 14 dana. Tvoju e-mail adresu dobili smo od osobe
              koja ti šalje poziv. Ako poziv ne očekuješ, možeš ga zanemariti.
              Ako nešto nije jasno, možeš pitati roditelja ili skrbnika ili nam
              pisati na{' '}
              <Link href="mailto:tejla@tejla.app" style={link}>
                tejla@tejla.app
              </Link>
              .
            </Text>
          ) : (
            <Text style={footer}>
              Pozivnica vrijedi 14 dana. Ovu e-mail adresu dobili smo od osobe
              koja te poziva. Ako poziv ne očekuješ, možeš ga zanemariti. Ako je
              stigao greškom ili zapneš pri prihvaćanju, piši nam na{' '}
              <Link href="mailto:tejla@tejla.app" style={link}>
                tejla@tejla.app
              </Link>
              .
            </Text>
          )}
          <Text style={footer}>
            {isChild ? 'O tome kako koristimo podatke možeš pročitati u ' : 'Više o tome kako koristimo podatke pročitaj u '}
            <Link href={privacyUrl} style={link}>
              Pravilima privatnosti
            </Link>
            .
          </Text>
          <Text style={footer}>
            Lijep pozdrav,
            <br />
            {siteName}
          </Text>
        </Container>
      </Body>
    </Html>
  )
}

export default InviteEmail

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '20px 25px' }
const h1 = {
  fontSize: '22px',
  fontWeight: 'bold' as const,
  color: '#000000',
  margin: '0 0 20px',
}
const text = {
  fontSize: '14px',
  color: '#55575d',
  lineHeight: '1.5',
  margin: '0 0 25px',
}
const link = { color: '#8D6B78', textDecoration: 'underline' }
const button = {
  backgroundColor: '#8D6B78',
  color: '#ffffff',
  fontSize: '14px',
  borderRadius: '14px',
  padding: '14px 24px',
  textDecoration: 'none',
}
const footer = { fontSize: '12px', color: '#999999', margin: '30px 0 0' }
