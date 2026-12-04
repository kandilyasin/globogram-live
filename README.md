# GLØBØGRAM — Fullstack & Smartphone Cloud-Deployment

## 1. Kostenlos vom Smartphone aus online stellen (Render.com)
1. Entpacke das ZIP-Archiv auf deinem Smartphone (Dateien-App) und lade den Ordner in ein neues **GitHub-Repository** hoch (über `github.com` im Handy-Browser → *New repository* → *Upload files*).
2. Öffne **[render.com](https://render.com)** im Handy-Browser und melde dich kostenlos mit GitHub an.
3. Tippe auf **New + → Blueprint** (oder **Web Service**) und wähle dein GitHub-Repository aus.
4. Render erkennt `render.yaml` automatisch (`npm install` & `npm start`) und stellt dir nach ca. 1–2 Minuten eine echte **`https://globogram-live.onrender.com`**-URL bereit.
5. Öffne diese `https://`-URL auf deinem Smartphone – Kamera, GPS-Schutzradius (10–20 m), 24h-Ablauf und das Backend laufen dann komplett live!

## 2. Lokal starten (PC / Android Termux)
```bash
npm install
npm start
```
Danach im Browser öffnen: `http://localhost:3000`
