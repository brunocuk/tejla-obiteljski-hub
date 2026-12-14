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

interface EmailChangeEmailProps {
  siteName: string
  // oldEmail is the user's current address (HookData.OldEmail). For the
  // NEW-recipient half of a secure email_change fanout, `email` equals the
  // recipient (NEW), so the "from" line must render oldEmail to read
  // "from OLD to NEW" instead of "from NEW to NEW".
  oldEmail: string
  email: string
  newEmail: string
  confirmationUrl: string
}

/* Kopija: Matejin predložak br. 20 (konačni tekstovi, 14.12.2026.).
   Stara i nova adresa ostaju u tekstu: secure email change fanout šalje mail
   na OBJE adrese, pa primatelj mora vidjeti o kojoj se promjeni radi. */
export const EmailChangeEmail = ({
  siteName,
  oldEmail,
  newEmail,
  confirmationUrl,
}: EmailChangeEmailProps) => (
  <Html lang="hr" dir="ltr">
    <Head />
    <Preview>Potvrdi novu e-mail adresu za {siteName}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Potvrdi novu e-mail adresu</Heading>
        <Text style={text}>Bok!</Text>
        <Text style={text}>
          Za tvoj račun u Tejli zatražena je promjena e-mail adrese s{' '}
          <Link href={`mailto:${oldEmail}`} style={link}>
            {oldEmail}
          </Link>{' '}
          na{' '}
          <Link href={`mailto:${newEmail}`} style={link}>
            {newEmail}
          </Link>
          . Potvrdi novu adresu kako bi se promjena dovršila.
        </Text>
        <Button style={button} href={confirmationUrl}>
          Potvrdi novu e-mail adresu
        </Button>
        <Text style={text}>
          Ako zahtjev ne prepoznaješ ili trebaš pomoć, javi nam se na{' '}
          <Link href="mailto:tejla@tejla.app" style={link}>
            tejla@tejla.app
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

export default EmailChangeEmail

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
