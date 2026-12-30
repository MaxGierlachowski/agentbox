# Logto für Agentbox Cloud einrichten

Agentbox Cloud (`app.agentbox.mxgi.io`) meldet Nutzer über Logto an (ADR 0019). Der Worker ist ein
vertraulicher OIDC Client, setzt nach der Anmeldung seine eigene Session und spricht für das Löschen
von Konten mit der Logto Management API. Diese Anleitung gilt für Logto Cloud und self hosted Logto.

Solange Logto nicht konfiguriert ist, zeigen `/login` und `/signup` „Sign in is being set up“ und
`/api/config` meldet `authConfigured: false`. Nichts bricht.

## 1. Endpoint bestimmen

Der **Logto Endpoint** ist die Basis URL des Tenants, ohne `/oidc` am Ende:

- Logto Cloud: `https://<tenant-id>.logto.app` oder die eigene Domain des Tenants (z. B. `https://auth.mxgi.io`)
- Self hosted: die öffentliche URL des Logto Core (z. B. `https://auth.mxgi.io`), nicht die Admin Konsole

Prüfen: `https://<endpoint>/oidc/.well-known/openid-configuration` muss JSON liefern, dessen
`issuer` genau `https://<endpoint>/oidc` ist. Nur `https` wird akzeptiert.

## 2. Anwendung „Agentbox Cloud“ (Traditional web)

In der Logto Konsole: **Applications → Create application → Traditional web** (z. B. „Express“ oder
„Other“), Name `Agentbox Cloud`.

| Einstellung | Wert |
|---|---|
| Redirect URIs | `https://app.agentbox.mxgi.io/api/auth/callback` |
| Post sign-out redirect URIs | `https://app.agentbox.mxgi.io/login` |
| CORS allowed origins | leer lassen (nicht nötig, alles läuft über Redirects und den Server) |
| Token endpoint auth method | `client_secret_basic` (Standard) |

Für lokale Tests mit echtem Logto zusätzlich `http://localhost:8788/api/auth/callback` und
`http://localhost:8788/login` eintragen (der Dev Server nutzt sonst einen eingebauten Mock).

Notieren: **App ID** und **App secret**.

## 3. Maschine zu Maschine App (Konto löschen, Name synchron halten)

**Applications → Create application → Machine-to-machine**, Name `Agentbox Cloud Worker`. Beim
Anlegen oder danach unter **Roles** eine Maschine zu Maschine Rolle zuweisen, die die Berechtigung
`all` der API Ressource **Logto Management API** hat (meist gibt es dafür schon die Rolle
„Logto Management API access“, sonst unter **Roles** anlegen).

Notieren: **App ID** und **App secret**.

Der Worker holt sich das Token per `client_credentials` mit Resource:

- Logto Cloud: `https://<tenant-id>.logto.app/api`
- Self hosted: `https://default.logto.app/api`

Endet der Endpoint auf `.logto.app`, wählt der Worker das automatisch. Bei Logto Cloud **mit
eigener Domain** muss `LOGTO_MANAGEMENT_RESOURCE=https://<tenant-id>.logto.app/api` gesetzt werden.

Ohne M2M App prüft niemand das Passwort, das in der App eingegeben wird: Jede Anmeldung dort geht über
den Browser. „Delete account“ antwortet „not available yet“.

## 4. Webhook (optional, empfohlen)

**Webhooks → Create webhook**:

| Einstellung | Wert |
|---|---|
| Endpoint URL | `https://app.agentbox.mxgi.io/api/logto/webhook` |
| Events | `User.Deleted`, `User.Data.Updated` |

Danach den **Signing key** kopieren. Der Worker prüft die Signatur im Header
`logto-signature-sha-256` (HMAC SHA 256 über den Body).

Wirkung: wird ein Nutzer in Logto gelöscht, löscht der Worker das Agentbox Konto (Abo kündigen,
Boxen zerstören, Daten entfernen). Ändert ein Nutzer E Mail oder Namen in Logto, übernimmt der
Worker das sofort. Ohne Webhook kommt eine neue E Mail erst bei der nächsten Anmeldung an.

## 5. Sign in Experience (Vorschlag)

- **Sign up identifier**: E Mail Adresse, mit Verifizierung per Code (Agentbox braucht eine E Mail;
  Konten ohne E Mail werden mit einem Hinweis abgewiesen). Einen **E Mail Connector** einrichten
  (z. B. SMTP, Resend oder SendGrid), sonst kann Logto keine Codes senden.
- **Sign in**: E Mail mit Passwort oder Verifizierungscode, dazu **Passkeys** aktivieren.
- **MFA**: optional (TOTP, Passkey als zweiter Faktor, Backup Codes); später bei Bedarf Pflicht.
- **Account Center** (Sign in & account → Account center) aktivieren und erlauben: E Mail, Passwort,
  Passkeys, MFA. Das Panel verlinkt unter Account → Security auf `<endpoint>/account`.
- **Branding**: Name „Agentbox“, Logo, dunkles Theme, Farbe `#7c7aff`; App Name in der Sign in
  Seite „Agentbox Cloud“. Die Logos liegen im Panel unter `/brand/logo-dark.svg` und
  `/brand/logo-light.svg`, das Favicon unter `/icon.svg`.
- **Immer dunkel, gleiche Schrift**: `apps/cloud/logto/sign-in.css` als `customCss` setzen
  (`PATCH /api/sign-in-exp`) und für beide Themes `logo-dark.svg` eintragen, denn die Seite folgt
  sonst der Einstellung des Geräts. Nach einem Logto Update kurz ansehen.
- **E-Mails**: `bun logto/emails.ts > templates.json` in `apps/cloud`, den Inhalt mit
  `PUT /api/email-templates` setzen. Hell, mit dunklen Farben für den dunklen Modus.
- Produktion nutzt self hosted Logto (OSS) auf `https://auth.agentbox.hosting.home.mxgi.io` (Dokploy Projekt
  „Agentbox“, Admin Konsole `https://auth-admin.agentbox.hosting.home.mxgi.io`). Dort sind MFA, Passkeys und
  beliebig viele M2M Apps frei; nur die Wegwerf Mail Sperre fehlt (der Worker prüft selbst).
- Optional: Social Sign in (Google, GitHub), Blocklist für Wegwerf Adressen. Der Worker lehnt
  bekannte Wegwerf Domains beim ersten Anmelden zusätzlich selbst ab.

## 6. Werte in Cloudflare eintragen

**Vars** gehören in `apps/cloud/wrangler.jsonc` (sie sind nicht geheim, und `wrangler deploy`
überschreibt Vars, die nur im Dashboard gesetzt sind):

| Var | Wert |
|---|---|
| `LOGTO_ENDPOINT` | Endpoint aus Schritt 1, z. B. `https://auth.mxgi.io` |
| `LOGTO_APP_ID` | App ID aus Schritt 2 |
| `LOGTO_ACCOUNT_URL` | leer lassen (Standard `<endpoint>/account`) oder eigene Profilseite |

**Secrets** (Cloudflare Dashboard → Workers → `agentbox-cloud` → Settings → Variables and
Secrets → Type „Secret“, oder `bunx wrangler secret put <NAME>` in `apps/cloud`):

| Secret | Wert | Pflicht |
|---|---|---|
| `LOGTO_APP_SECRET` | App secret aus Schritt 2 | ja |
| `LOGTO_M2M_APP_ID` | App ID aus Schritt 3 | für Anmeldung in der App und Konto löschen |
| `LOGTO_M2M_APP_SECRET` | App secret aus Schritt 3 | für Anmeldung in der App und Konto löschen |
| `LOGTO_MANAGEMENT_RESOURCE` | nur bei Logto Cloud mit eigener Domain | nein |
| `LOGTO_WEBHOOK_SECRET` | Signing key aus Schritt 4 | nein |

Danach deployen (Push auf `main` oder Workflow „Deploy cloud“ manuell). Die Migration
`0003_logto.sql` läuft dabei automatisch.

## 7. Prüfen

1. `https://app.agentbox.mxgi.io/api/config` zeigt `"authConfigured": true` und eine `accountUrl`.
2. `/signup` → „Create account“ öffnet die Registrierung bei Logto; nach dem Bestätigen der E Mail
   landet man auf `/new`.
3. Account → Security → „Manage sign in“ öffnet das Account Center und führt zurück.
4. Account → „Sign out“ meldet auch bei Logto ab und landet auf `/login`.
5. Testkonto löschen: der Nutzer verschwindet auch in Logto (Users).

Fehler beim Anmelden landen als `/login?error=<code>` im Panel (`expired`, `denied`, `failed`,
`email`, `disposable`, `conflict`, `rate`, `unavailable`); Details stehen in den Worker Logs
(`logto sign in failed …`, ohne Tokens).

## 8. Bestehende Konten

Konten aus der Zeit vor Logto (Passkey Anmeldung) werden beim ersten Logto Login mit derselben,
in Logto verifizierten E Mail automatisch verknüpft. Alte Passkeys gelten nicht mehr; Nutzer legen
in Logto neue an.
