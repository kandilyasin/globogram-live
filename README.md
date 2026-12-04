# GLØBØGRAM — Live Fullstack (Render + Echte E-Mail/SMS-Registrierung)

## 1. Auf Render.com live schalten
1. Lade alle Dateien aus `globogram-fullstack/` in dein GitHub-Repository (`kandilyasin/globogram-live`).
2. Verbinde das Repo auf [render.com](https://render.com) via **New + → Blueprint** (`globogram-live`).
3. Für **echten E-Mail-Versand** bei der Registrierung trage in Render unter **Environment → Environment Variables** deine SMTP-Daten ein (z. B. Gmail App-Passwort, Brevo oder Resend):
   - `SMTP_HOST` = z. B. `smtp.gmail.com`
   - `SMTP_PORT` = `587`
   - `SMTP_USER` = deine E-Mail
   - `SMTP_PASS` = dein App-Passwort
   - `SMTP_FROM` = `GLØBØGRAM <deine@email.de>`
4. Optional für SMS-Codes: `SMS_WEBHOOK_URL` setzen.
*(Solange `SMTP_*` noch nicht eingetragen ist, zeigt die App den 6-stelligen Code als Testcode direkt an, damit du sofort testen kannst.)*
