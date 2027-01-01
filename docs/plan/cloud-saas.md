# Agentbox Cloud auf Cloudflare: Umsetzungsplan SaaS

Stand 2026-12-17 · ersetzt für die Control Plane die AWS Teile aus `cloud.md` §2, §3, §8 C (siehe ADR 0018).
Design: Doop Canvas „Agentbox Setup“ (ANadttsXAf), Page `main`. Die frühere Page
`feature/onboarding-redesign` (l8zi1a5IV6) mit den Frames `NEU · Cloud 2` bis `Cloud 5` und
`NEU · Onboarding 0` bis `5` gibt es nicht mehr; die Frame Namen in diesem Plan sind historisch. Landing ist nicht Teil
dieses Plans (eigener Thread, `apps/landing`, Domain `agentbox.mxgi.io`).

## 1. Ziel und Umfang

Ein Fremder kann ohne Kontakt zu uns: auf `app.agentbox.mxgi.io` ein Konto anlegen, eine Box
konfigurieren, über Stripe den 7 Tage Trial starten, den Bau der Box live verfolgen, im Panel
„Finish setup“ drücken und landet im neuen, chatgeführten Onboarding seiner Box.

Im Umfang dieser Runde:

1. **Control Plane** als ein Cloudflare Worker `agentbox-cloud`: API, Stripe Webhooks, Box Callback,
   Reconciler per Cron, Auslieferung des Panels als statische Assets.
2. **Panel** `apps/cloud-web` nach den Doop Frames Cloud 2 bis 5 (Account, Box + Trial,
   Provisioning, Boxen Übersicht) plus Login, Billing, Account.
3. **Box Seite**: neues Onboarding nach Frames Onboarding 0 bis 5 in `apps/web` (Chat mit Hermes als
   Standard, Wizard bleibt Fallback) und die Cloud Hooks aus ADR 0016 (Claim Token, Box Callback).
4. Deploy auf Cloudflare, Custom Domain `app.agentbox.mxgi.io`.

Nicht im Umfang: Edge für `*.box.<domain>` (braucht iroh/QUIC, läuft nicht auf Workers, bleibt ein
eigener Dienst), Organisationen, Pause Zustand, zweiter VM Anbieter, Mobile Apps, echte Hetzner
Boxen in Produktion vor #9 (separater Agent User).

## 2. Entscheidungen

| Thema | Entscheidung | Grund |
|---|---|---|
| Hosting Control Plane | Cloudflare Workers statt ECS Fargate (ADR 0018) | Wunsch Max, Zone `mxgi.io` liegt bei Cloudflare, keine Fixkosten, globales Edge |
| Datenbank | Cloudflare D1 (SQLite) mit Drizzle, Migrationen in `packages/cloud-db` | Gleicher SQL Dialekt wie die Box, Tests laufen lokal mit `bun:sqlite` |
| Hintergrundjobs | Cron Trigger jede Minute: Reconciler, Jobs Tabelle, Janitor alle 10 min | Keine Queues nötig, idempotente Schritte |
| API | Hono + oRPC Contract in `packages/cloud-contract` | Wie die Box, Panel und Worker teilen Typen |
| Panel | Next.js Static Export (wie `apps/web`), shadcn/ui aus `packages/ui`, Assets über Worker Static Assets | Ein Stack, gleiche Komponenten, keine Serverlogik im Frontend |
| Login und Nutzerverwaltung | Logto als Identity Provider (ADR 0019): OIDC Authorization Code mit PKCE, der Worker ist vertraulicher Client und setzt danach seine eigene Session; Passkeys, Passwort, MFA, E Mail Änderung im Logto Account Center; Löschen über die Management API, optionaler Webhook | Fertige, geprüfte Nutzerverwaltung statt Eigenbau; Logto Cloud oder self hosted über `LOGTO_ENDPOINT` |
| Bot Schutz, E Mail | in Logto (Sign in Experience, Rate Limits, E Mail Connector) | Kein Turnstile und kein Resend mehr im Worker |
| Billing | Stripe Checkout Subscription, `trial_period_days: 7`, Karte Pflicht, Customer Portal, Webhooks per Fetch API und eigener HMAC Prüfung (kein schweres SDK) | Kleiner Bundle, volle Kontrolle |
| VM Anbieter | `BoxProvider` Interface, ein Adapter pro Backend (`hetzner`, `proxmox`, `fake`); Auswahl per `BACKENDS` Variable, Freigabe weiterer Backends pro Benutzer in `backend_access` | Ohne Hetzner Token voll testbar, Umschalten ohne Codeänderung |
| Signaturen | Ed25519 über WebCrypto (Claim Token, Edge Identity), `jose` | Läuft in Workers und Bun gleich |
| Domain | Panel und API: `app.agentbox.mxgi.io`; Boxen später `<slug>.box.agentbox.mxgi.io` | Root `agentbox.mxgi.io` gehört der Landing |
| Deploy | GitHub Actions mit `wrangler deploy`, Secret `CLOUDFLARE_API_TOKEN` im Repo; D1 und Domain legt Claude über den Cloudflare Connector an | Der Connector kann keine Bundles hochladen und keine Tokens anlegen |

## 3. Architektur

```
Browser ──HTTPS──► app.agentbox.mxgi.io  (Worker agentbox-cloud)
                    ├─ /            statische Assets (apps/cloud-web/out)
                    ├─ /api/rpc/*   oRPC (Session Cookie)
                    ├─ /api/auth/*  Logto (OIDC) Sign in, Callback, Logout
                    ├─ /api/logto/webhook    Logto Signatur
                    ├─ /api/stripe/webhook   Signatur + Idempotenz
                    ├─ /api/box/callback     Bearer Token pro Box
                    └─ scheduled()  Reconciler, Janitor ──► Hetzner API (oder Fake)
                    D1 agentbox-cloud ◄──┘
Box VM ── cloud-init: claim.jwt, cloud.toml ── agentbox up --claim-token ── Callback alle 5 min
```

Datenmodell wie `cloud.md` §5, in SQLite: `users` (mit `logto_sub`), `sessions` (nur Hash des
Tokens), `oidc_flows` (state Hash, nonce, PKCE Verifier, 10 min, einmalig), `customers`, `subscriptions`, `boxes`,
`box_events`, `jobs`, `claim_tokens`, `stripe_events`, `rate_limits`, `audit_log`.

Boxzustände: `requested → provisioning → booting → converging → ready`, `failed`, `stopped`,
`suspended`, `destroying → deleted`. Abonnement steuert Boxen wie in `cloud.md` §4.

## 4. Seiten und Abläufe (aus Doop)

| Route | Frame | Inhalt |
|---|---|---|
| `/signup` | Cloud 2 · Create account | „Create account“ führt zur Registrierung bei Logto; Fortschritt „Step 1 of 3“ |
| `/login` | (abgeleitet von Cloud 2) | „Continue to sign in“ führt zu Logto; Fehler aus dem Callback als Hinweis |
| `/new` | Cloud 3 · Configure box and start trial | Name mit Live Verfügbarkeit, Standort (Falkenstein, Nürnberg, Helsinki), Größe (Standard, Lite „Soon“), Trial Zeitstrahl mit echten Daten, Preise mit €, „Continue to secure checkout“ |
| `/boxes/provisioning?id=` | Cloud 4 · Your box is being built | Echte Zustände aus der API, Polling alle 2 s, Mail wenn fertig, Fehler mit Retry |
| `/boxes` | Cloud 5 · Panel | Trial Banner, Boxkarte mit Status, Checkliste, „Finish setup“ / „Open“, Platzhalter „Another box“ |
| `/billing`, `/account` | (Tabs aus Cloud 5) | Stripe Portal Link, Link ins Logto Account Center (Passwort, Passkeys, MFA, E Mail), Sitzungen, Konto löschen |
| Box `/onboarding` | Onboarding 0 bis 5 | Claim (Self Host), Connect AI, Hermes wacht auf, Toolkit Vorschlag, Accounts inline, Hand off |

## 5. Usability Verbesserungen

1. **Ein Klick zum Konto**: Registrierung und Anmeldung bei Logto (Passkey empfohlen), kein Formular mit sechs Feldern im Panel.
2. **Drei Schritte statt fünf** bis zum Checkout: Konto, Box, Stripe. Fortschritt immer sichtbar.
3. **Live Prüfung** des Box Namens (Debounce 300 ms, Vorschlag bei Konflikt), Standortwahl mit
   Latenz aus dem Browser gemessen.
4. **Ehrlicher Trial**: Zeitstrahl mit echtem Datum der Erinnerung und der ersten Abbuchung,
   Kündigen in zwei Klicks über das Stripe Portal, Erinnerungsmail 2 Tage vorher.
5. **Provisioning sichtbar**: echte Zustände statt Spinner, geschätzte Restzeit, Mail wenn fertig,
   Tab darf geschlossen werden.
6. **Fehler mit Ausweg**: jeder Fehlerzustand nennt Ursache und Aktion (Retry, Support), nie
   eine leere Seite. Checkout Abbruch führt zurück zur Konfiguration mit erhaltenen Eingaben.
7. **Weiter wo man war**: nach Login landet man im letzten offenen Schritt (Box ohne Abo → `/new`,
   Box im Bau → Provisioning, sonst `/boxes`).
8. **Barrierefreiheit** WCAG 2.2 AA: Tastatur komplett, sichtbarer Fokus, Kontrast, `prefers-reduced-motion`
   schaltet Beam und Shimmer Animationen ab, Formularfehler an den Feldern mit `aria-describedby`.
9. **Responsive**: alle Panel Seiten ab 360 px Breite nutzbar.
10. **Onboarding auf der Box**: AI verbinden zuerst, danach führt Hermes im Chat; Secrets nur in
    eingebetteten Feldern, nie im Chat; Wizard ist einen Klick entfernt.

## 6. Security Verbesserungen

1. **Sitzung**: Cookie `__Host-ab_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, 30 Tage gleitend,
   in der DB nur SHA 256 des Tokens; Abmelden überall im Account.
2. **CSRF**: alle ändernden Requests prüfen `Origin` gegen die eigene Domain; oRPC nur per POST JSON.
3. **OIDC mit Logto**: PKCE (S256), `state` und `nonce` serverseitig (nur Hash des state), 10 min,
   einmalig, an den Browser gebunden (HttpOnly Cookie); ID Token gegen JWKS geprüft (Issuer,
   Audience, Ablauf, Nonce); `next` nur als Pfad auf der eigenen Origin.
4. **Konten**: Zuordnung über `sub`; ältere Konten nur über eine bei Logto verifizierte E Mail
   verknüpft. Passwort, Passkeys, MFA und Bot Schutz liegen in Logto.
5. **Rate Limits** in D1 (Sign in Starts 30/15 min pro IP, Name prüfen 60/min); Anmeldeversuche
   selbst begrenzt Logto.
6. **Header**: strikte CSP (`default-src 'self'`, Skripte nur self plus Hashes, `frame-ancestors 'none'`,
   `connect-src 'self'`, Stripe nur als Redirect), HSTS mit preload, `X-Content-Type-Options`,
   `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` minimal.
7. **Stripe Webhooks**: Signatur (HMAC SHA 256, Toleranz 5 min, konstante Zeit), Idempotenz über
   `stripe_events`, Abo Status nur aus Webhooks, nie aus Redirect Parametern.
8. **Box Callback**: Bearer Token pro Box, nur Hash gespeichert, nimmt nur die vier Felder aus ADR 0016 an.
9. **Claim Token**: Ed25519 JWT, `aud` = Box ID, 24 h, einmalig (`jti`), privater Schlüssel nur als
   Worker Secret.
10. **Autorisierung**: jede Box Abfrage filtert nach `customer_id` der Sitzung; Tests für fremde IDs.
11. **Missbrauch**: ein Trial pro Kartenfingerprint und E Mail, Wegwerf Domains gesperrt, Limit
    gleichzeitiger Trial Boxen global, Admin Schalter „suspend“.
12. **Secrets**: nur als Worker Secrets (`wrangler secret put`), nie im Repo, nie in Logs; Logs ohne
    E Mail Adressen im Klartext.
13. **Datensparsamkeit**: Control Plane hält nie Box Inhalte, Logs oder Secrets.
14. **Konto löschen**: kündigt Abo, zerstört Boxen nach Bestätigung, löscht personenbezogene Daten.

## 7. Arbeitspakete (parallel)

Gemeinsame Basis zuerst (seriell, Claude): Workspace Gerüst, `packages/cloud-contract` (oRPC Contract
und Zod Typen), `packages/cloud-db` (Schema, Migration), Boundaries Regeln, ADR 0018.

| Paket | Agent | Inhalt |
|---|---|---|
| P1 API | Agent A | `apps/cloud`: Hono App, Auth (Sessions; seit ADR 0019 Logto statt Passkey und Magic Link), Rate Limits, Header, Billing (Checkout, Portal, Webhook), Provider (Fake, Hetzner), Reconciler, Janitor, Claim Token, Callback, Tests |
| P2 Panel | Agent B | `apps/cloud-web`: Seiten aus §4 nach Doop, Tokens und Komponenten (ShimmerButton, BeamCard, HermesOrb …) in `packages/ui/src/composites`, Playwright Tests gegen Mock |
| P3 Onboarding | Agent C | `apps/web/app/onboarding`: Frames Onboarding 0 bis 5, Chat Flow, eingebettete Schritte, e2e Anpassung |
| P4 Box Hooks | Agent D | `apps/agentbox`: `up --claim-token`, `[cloud]` Konfig, Claim Prüfung, Callback Timer, Tests mit festen Schlüsseln |
| P5 Deploy | Claude | `wrangler.jsonc`, GitHub Workflow, D1, Turnstile, Custom Domain, Smoke Tests |
| T Tests/Fix | Agenten E, F | unabhängiges Review (Security, Usability gegen Doop), Fehler beheben |

## 8. Success Criteria

**Funktion**
- S1 Signup über Logto bis Checkout in unter 90 s (Playwright gegen den Mock IdP des Dev Servers).
- S2 Stripe Testmodus: Checkout mit Trial setzt Abo `trialing`, erzeugt Box, Webhook doppelt
  zugestellt ändert nichts.
- S3 Fake Provider: Box durchläuft alle Zustände bis `ready` in unter 60 s, Panel zeigt sie live.
- S4 `customer.subscription.deleted` stoppt Boxen, `past_due` zeigt Banner.
- S5 Claim Token: Box akzeptiert gültigen Token einmal, lehnt abgelaufene, fremde `aud` und
  wiederverwendete `jti` ab.
- S6 Onboarding auf der Box: alle sechs Screens erreichbar, Wizard Fallback funktioniert, bestehende e2e grün.

**Security**
- S7 Kein Endpunkt liefert Daten einer fremden Box (Test für jede Route).
- S8 securityheaders.com Note A+, Mozilla Observatory ≥ 100 Punkte.
- S9 Keine Secrets im Repo (gitleaks sauber), Sessions und Tokens nur gehasht in D1.
- S10 Rate Limits greifen (Test: 31. Sign in Start aus einem Netz → `/login?error=rate`).

**Qualität**
- S11 `bun run verify` grün inklusive neuer Pakete.
- S12 Lighthouse auf `/signup` und `/boxes` (mobil): Performance ≥ 95, Accessibility 100,
  Best Practices 100, SEO ≥ 90 (Panel Seiten `noindex`).
- S13 axe ohne Verstöße auf allen Panel Seiten.
- S14 Visueller Abgleich jeder Seite mit dem Doop Frame (Screenshot 1440×900 nebeneinander), keine
  fehlenden Elemente.

**Betrieb**
- S15 `https://app.agentbox.mxgi.io/api/healthz` liefert 200 mit Version, Cron läuft (letzter
  Lauf < 2 min in `/api/healthz`).

## 9. Teststrategie

| Ebene | Werkzeug | Was |
|---|---|---|
| Unit | `bun test` | Zustandsmaschine, Token (feste Schlüssel, Uhr injiziert), Webhook Signatur, Rate Limits, Preislogik |
| Integration | `bun test`, Hono `app.request`, D1 Shim auf `bun:sqlite`, `FakeProvider`, aufgezeichnete Stripe Events | Komplette Abläufe ohne Netz |
| UI e2e | Playwright gegen statischen Export + lokalen API Server (Fake Modus, Mock Logto) | Signup bis Panel, axe |
| Box | bestehende e2e (`e2e/`), Unit Tests in `apps/agentbox` | Onboarding und Claim |
| Nach Deploy | Smoke Skript gegen `app.agentbox.mxgi.io` | Healthz, Header, Seiten 200, Lighthouse über PageSpeed |
| Review | separate Agenten | Security Review des Diffs, Usability Abgleich mit Doop |

## 10. Was der Nutzer liefern muss

- `CLOUDFLARE_API_TOKEN` als GitHub Repo Secret (Vorlage „Edit Cloudflare Workers“ plus D1 Edit).
- Stripe Testmodus: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, Preis ID, als Worker Secrets im
  Cloudflare Dashboard. Ohne sie zeigt `/new` „Billing not configured“ und es gibt keinen Trial.
- Logto (Anleitung: [docs/cloud-logto-setup.md](../cloud-logto-setup.md)): Traditional Web App
  (`LOGTO_ENDPOINT`, `LOGTO_APP_ID` als Vars, `LOGTO_APP_SECRET` als Secret), M2M App mit Management
  API Zugriff (`LOGTO_M2M_APP_ID`, `LOGTO_M2M_APP_SECRET`), optional Webhook (`LOGTO_WEBHOOK_SECRET`).
  Ohne Logto zeigen `/login` und `/signup` „Sign in is being set up“.
- Später `HCLOUD_TOKEN` (echte Boxen, erst nach #9).

## 11. Risiken

1. Echte Boxen erst nach #9 und dem Edge Dienst; bis dahin läuft Produktion mit `BACKENDS=fake,proxmox`
   und „Open“ ist deaktiviert mit Hinweis.
2. Claude Code Nutzungsbedingungen (cloud.md §10.1) blockieren weiter einen bezahlten Launch.
3. Next.js 16 Static Export auf Workers Assets: Routen ohne Endung brauchen
   `html_handling: auto-trailing-slash`, wird im Smoke Test geprüft.
