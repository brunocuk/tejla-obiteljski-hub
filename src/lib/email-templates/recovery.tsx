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

interface RecoveryEmailProps {
  siteName: string
  confirmationUrl: string
}

/* Kopija: Matejin predložak br. 19 (konačni tekstovi, 14.12.2026.). */
export const RecoveryEmail = ({
  siteName,
  confirmationUrl,
}: RecoveryEmailProps) => (
  <Html lang="hr" dir="ltr">
    <Head />
    <Preview>Postavi novu lozinku za {siteName}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Postavi novu lozinku</Heading>
        <Text style={text}>Bok!</Text>
        <Text style={text}>
          Za tvoj račun u Tejli zaprimljen je zahtjev za postavljanje nove
          lozinke.
        </Text>
        <Button style={button} href={confirmationUrl}>
          Postavi novu lozinku
        </Button>
        <Text style={text}>
          Ako zahtjev ne prepoznaješ, ovu poruku možeš zanemariti. Ako poveznica
          ne radi ili i dalje ne možeš pristupiti računu, piši nam na{' '}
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

export default RecoveryEmail

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, sans-serif' }
const container = { padding: '20px 25px' }
const link = { color: '#8D6B78', textDecoration: 'underline' }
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
const button = {
  backgroundColor: '#8D6B78',
  color: '#ffffff',
  fontSize: '14px',
  borderRadius: '14px',
  padding: '14px 24px',
  textDecoration: 'none',
}
const footer = { fontSize: '12px', color: '#999999', margin: '30px 0 0' }
