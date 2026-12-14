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

interface SignupEmailProps {
  siteName: string
  siteUrl: string
  recipient: string
  confirmationUrl: string
}

/* Kopija: Matejin predložak br. 3 (konačni tekstovi, 14.12.2026.). */
export const SignupEmail = ({
  siteName,
  confirmationUrl,
}: SignupEmailProps) => (
  <Html lang="hr" dir="ltr">
    <Head />
    <Preview>Potvrdi svoju e-mail adresu za {siteName}</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Potvrdi svoju e-mail adresu</Heading>
        <Text style={text}>Bok!</Text>
        <Text style={text}>
          Hvala ti na prijavi u {siteName}. Potvrdi e-mail adresu za dovršetak
          registracije.
        </Text>
        <Button style={button} href={confirmationUrl}>
          Potvrdi e-mail adresu
        </Button>
        <Text style={text}>
          Ako ovu registraciju ne prepoznaješ, poruku možeš zanemariti. Ako
          poveznica ne radi, javi se na{' '}
          <Link href="mailto:tejla@tejla.app" style={link}>
            tejla@tejla.app
          </Link>
          . Rado ćemo pomoći.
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

export default SignupEmail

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
