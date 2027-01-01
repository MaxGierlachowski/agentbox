/** The pages of the box in German: every text by its English original. Names stand in `{…}`. */
export const de = {
  // General
  Loading: "Lädt",
  "Try again": "Noch einmal versuchen",
  Retry: "Noch einmal versuchen",
  Copy: "Kopieren",
  Download: "Herunterladen",
  "Something went wrong": "Etwas ist schiefgegangen",
  "Something went wrong. Try again.": "Etwas ist schiefgegangen. Versuche es noch einmal.",
  "The box cannot be reached. Check your connection and try again.":
    "Die Box ist nicht erreichbar. Prüfe deine Verbindung und versuche es noch einmal.",
  "The box did not answer. It may be restarting; try again in a moment.":
    "Die Box antwortet nicht. Vielleicht startet sie gerade neu, versuche es gleich noch einmal.",
  "agentbox is not responding as expected": "agentbox antwortet nicht wie erwartet",
  "Too many attempts. Try again in a few minutes.":
    "Zu viele Versuche. Versuche es in ein paar Minuten noch einmal.",

  // Name and password
  "Your name": "Dein Name",
  "Mail address or username": "Mail oder Benutzername",
  "You sign in with it. Agentbox sends nothing to it.":
    "Damit meldest du dich an. Agentbox schickt dir nichts dorthin.",
  "Enter a mail address, or a username of 2 or more letters and digits without spaces.":
    "Gib eine Mail ein oder einen Benutzernamen aus mindestens 2 Buchstaben und Ziffern ohne Leerzeichen.",
  Password: "Passwort",
  "New password": "Neues Passwort",
  "Show password": "Passwort anzeigen",
  "Hide password": "Passwort verbergen",
  "At least 12 characters": "Mindestens 12 Zeichen",
  "Use 12 or more characters.": "Nimm mindestens 12 Zeichen.",
  "Avoid common words like “{word}”.": "Vermeide häufige Wörter wie „{word}“.",
  "Don't use your name or email.": "Nimm nicht deinen Namen oder deine Mail.",
  "Avoid sequences like abcd or 1234.": "Vermeide Reihen wie abcd oder 1234.",
  "Avoid repeated characters.": "Vermeide wiederholte Zeichen.",
  "Add a few more words or characters.": "Füge noch ein paar Wörter oder Zeichen hinzu.",
  "Very weak": "Sehr schwach",
  Weak: "Schwach",
  Fair: "Mittel",
  Strong: "Stark",
  "Very strong": "Sehr stark",

  // Sign in
  "Sign in": "Anmelden",
  "Sign in to your Agentbox.": "Melde dich bei deiner Agentbox an.",
  "Forgot your password?": "Passwort vergessen?",
  "Keep me signed in for 30 days": "30 Tage angemeldet bleiben",
  "Mail address, username or password is wrong.": "Mail, Benutzername oder Passwort stimmt nicht.",

  // Set up the box
  Setup: "Einrichtung",
  "Claim this box": "Diese Box übernehmen",
  "Box online": "Box online",
  "This box already has an owner": "Diese Box hat schon einen Besitzer",
  "Setup runs only once. Sign in instead, or ask for an invitation.":
    "Die Einrichtung läuft nur einmal. Melde dich an oder bitte um eine Einladung.",
  "Whoever enters the code first becomes the owner. You can invite others later.":
    "Wer den Code zuerst eingibt, wird Besitzer. Andere kannst du später einladen.",
  "We filled in the code from your link.": "Den Code haben wir aus deinem Link übernommen.",
  "One-time code": "Einmalcode",
  "Six words from the link in your console.": "Sechs Wörter aus dem Link in deiner Konsole.",
  "Six words printed by sudo agentbox up. Lost it? Run sudo agentbox otp.":
    "Sechs Wörter, ausgegeben von sudo agentbox up. Verloren? Führe sudo agentbox otp aus.",
  "This code is wrong, used or expired. Run sudo agentbox otp for a new one.":
    "Dieser Code ist falsch, benutzt oder abgelaufen. Mit sudo agentbox otp bekommst du einen neuen.",
  "This box has already been claimed. Sign in instead.":
    "Diese Box wurde schon übernommen. Melde dich stattdessen an.",
  "Claim and go on": "Übernehmen und weiter",

  // Signing in from anywhere
  "Sign in from anywhere": "Von überall anmelden",
  "Phones and computers always connect with a QR code. With a domain of your own, a name and a password are enough, too.":
    "Handys und Computer verbinden sich immer mit einem QR Code. Mit einer eigenen Domain reichen auch Name und Passwort.",
  "Your domain": "Deine Domain",
  Optional: "Freiwillig",
  "Enter a domain such as box.example.org.": "Gib eine Domain ein, zum Beispiel box.example.org.",
  "Save and check": "Speichern und prüfen",
  Remove: "Entfernen",
  "How to lead the domain to this box": "So führst du die Domain zu dieser Box",
  "Your proxy or tunnel needs a valid certificate for the domain and one of these targets. The box opens no port for it, and below the domain it only answers the sign in.":
    "Dein Proxy oder Tunnel braucht ein gültiges Zertifikat für die Domain und eins dieser Ziele. Die Box öffnet dafür keinen Port und beantwortet unter der Domain nur die Anmeldung.",
  "From another computer in your network": "Von einem anderen Rechner in deinem Netzwerk",
  "On the box itself, for a tunnel": "Auf der Box selbst, für einen Tunnel",
  "It works. On a new device, enter {domain} as server.":
    "Es geht. Gib auf einem neuen Gerät {domain} als Server ein.",
  "There is no address for this name yet. Add it at your domain provider; it can take some minutes until it is known everywhere.":
    "Zu diesem Namen gibt es noch keine Adresse. Trage sie bei deinem Domain Anbieter ein. Es kann ein paar Minuten dauern, bis sie überall bekannt ist.",
  "Nothing answers at this address. Is your proxy or tunnel running, and is port 443 open there?":
    "Unter dieser Adresse antwortet nichts. Läuft dein Proxy oder Tunnel, und ist dort Port 443 offen?",
  "The certificate is not valid for this domain. Phones refuse to connect then. Get one for it in your proxy.":
    "Das Zertifikat gilt nicht für diese Domain. Handys verbinden sich dann nicht. Hol in deinem Proxy eins dafür.",
  "Something else answers at this address, not this box. Check the target in your proxy, and that it passes on the name of the domain.":
    "Unter dieser Adresse antwortet etwas anderes, nicht diese Box. Prüfe das Ziel in deinem Proxy und ob er den Namen der Domain weitergibt.",
  "You can change this later in the settings under Team.":
    "Das kannst du später in den Einstellungen unter Team ändern.",
  "Could not load the settings": "Die Einstellungen ließen sich nicht laden",
  "Go on to Ace": "Weiter zu Ace",

  // Certificate
  "Did your browser warn about the certificate?": "Hat dein Browser vor dem Zertifikat gewarnt?",
  "On your local network agentbox uses its own certificate, which the browser does not know. The connection is still encrypted.":
    "In deinem Netzwerk benutzt agentbox ein eigenes Zertifikat, das der Browser nicht kennt. Die Verbindung ist trotzdem verschlüsselt.",
  "To make sure you reached your box and not something else, open the certificate details (the icon left of the address) and compare its {fingerprint} with the one {command} printed in the console. If they differ, stop here.":
    "Um sicher zu sein, dass du wirklich deine Box erreichst, öffne die Details des Zertifikats (Symbol links neben der Adresse) und vergleiche den {fingerprint} mit dem, den {command} in der Konsole ausgegeben hat. Sind sie verschieden, mach hier nicht weiter.",
  "SHA-256 fingerprint": "SHA-256 Fingerabdruck",
  "Prefer no warning at all? Use the SSH tunnel the console shows and open {address}.":
    "Lieber ganz ohne Warnung? Benutze den SSH Tunnel aus der Konsole und öffne {address}.",
  "This is normal for a box in your own network. Only go on if you got this link from somebody you trust.":
    "Das ist bei einer Box im eigenen Netzwerk normal. Mach nur weiter, wenn du den Link von jemandem hast, dem du vertraust.",

  // Join
  Join: "Beitreten",
  "{name} invites you to {team}": "{name} lädt dich zu {team} ein",
  "You are invited to {team}": "Du bist zu {team} eingeladen",
  "Choose how you sign in from now on.": "Lege fest, wie du dich ab jetzt anmeldest.",
  "Join {team}": "{team} beitreten",
  "Others see it on what you do here.": "So sehen dich die anderen im Team.",
  "Somebody on this box already signs in with this. Choose another one.":
    "Damit meldet sich auf dieser Box schon jemand an. Nimm etwas anderes.",
  "You are in": "Du bist dabei",
  "To use Agentbox on your phone or another computer, open the app there and sign in with this server:":
    "Für dein Handy oder einen anderen Computer: Öffne dort die App und melde dich mit diesem Server an:",
  "Already in the team?": "Schon im Team?",

  // Links that do not work
  "This link does not work": "Dieser Link geht nicht",
  "This link is not complete. Copy all of it and open it again.":
    "Dieser Link ist nicht vollständig. Kopiere ihn ganz und öffne ihn noch einmal.",
  "This box does not know the link. Check that you copied all of it.":
    "Die Box kennt diesen Link nicht. Prüfe, ob du ihn ganz kopiert hast.",
  "It has expired. Ask for a new one.": "Er ist abgelaufen. Bitte um einen neuen.",
  "It was already used. If that was you, sign in. Otherwise ask for a new one.":
    "Er wurde schon benutzt. Warst du das, melde dich an. Sonst bitte um einen neuen.",
  "The invitation was withdrawn. Ask whoever invited you.":
    "Die Einladung wurde zurückgezogen. Frag die Person, die dich eingeladen hat.",
  "There is a newer link. Ask for it.": "Es gibt einen neueren Link. Bitte darum.",

  // New password
  "Reset password": "Passwort zurücksetzen",
  "Hello {name}": "Hallo {name}",
  "Choose a new password. You are then signed out in every browser.":
    "Wähle ein neues Passwort. Danach bist du in jedem Browser abgemeldet.",
  "Reset the owner password": "Passwort des Besitzers zurücksetzen",
  "You need access to the console of the box. That is the proof that you own it.":
    "Du brauchst Zugang zur Konsole der Box. Das beweist, dass sie dir gehört.",
  "Not the owner? Ask an admin of this box for a link to set a new password.":
    "Du bist nicht der Besitzer? Bitte einen Admin dieser Box um einen Link für ein neues Passwort.",
  "Remembered it?": "Wieder eingefallen?",
  "On the box, run:": "Führe auf der Box aus:",
  "Enter the reset code it prints and choose a new password.":
    "Gib den Code ein, der dort erscheint, und wähle ein neues Passwort.",
  "Reset code": "Code zum Zurücksetzen",
  "The code only allows setting a new password.":
    "Mit dem Code lässt sich nur ein neues Passwort festlegen.",
  "This code is wrong or expired. Run the command again for a new one.":
    "Dieser Code ist falsch oder abgelaufen. Führe den Befehl noch einmal aus, dann bekommst du einen neuen.",
  "Set new password": "Neues Passwort festlegen",
  "Password changed. Sign in with the new one.": "Passwort geändert. Melde dich mit dem neuen an.",

  // Repair
  Ace: "Ace",
  Agentbox: "Agentbox",
  Repair: "Reparatur",
  "Sign out": "Abmelden",
  "Download your work": "Deine Arbeit herunterladen",
  "Your files, all chats, and what your assistants know, in one file. Connected accounts and keys stay on this box.":
    "Deine Dateien, alle Chats und was deine Assistenten wissen, in einer Datei. Verbundene Konten und Schlüssel bleiben auf dieser Box.",
  "Agentbox is running": "Agentbox läuft",
  "Your chats and all settings are in Agentbox.":
    "Deine Chats und alle Einstellungen findest du in Agentbox.",
  "Open Agentbox": "Agentbox öffnen",
  "Agentbox does not start right now": "Agentbox startet gerade nicht",
  "After a restart or an update this takes a minute, and this page notices by itself. Your work is safe on the box.":
    "Nach einem Neustart oder Update dauert das eine Minute, und diese Seite merkt es von selbst. Deine Arbeit ist sicher auf der Box.",
  "Still not back? Restart the box from your Agentbox account.":
    "Immer noch nicht da? Starte die Box in deinem Agentbox Konto neu.",
  "Open your Agentbox account": "Agentbox Konto öffnen",
  "Still not back? Run this on the box. It repairs the installation and keeps your work.":
    "Immer noch nicht da? Führe das auf der Box aus. Es repariert die Installation und behält deine Arbeit.",
  "Still not back? Tell the owner or an admin of this box.":
    "Immer noch nicht da? Sag dem Besitzer oder einem Admin dieser Box Bescheid.",
  "Parts of the box": "Teile der Box",
  Stopped: "Angehalten",
  Running: "Läuft",
  "Has a problem": "Hat ein Problem",
  "Could not check the parts of the box": "Die Teile der Box ließen sich nicht prüfen",
  Checks: "Prüfungen",
  "For whoever helps you with the box": "Für alle, die dir mit der Box helfen",
  "Run again": "Noch einmal prüfen",
  "Could not run the checks": "Die Prüfungen ließen sich nicht ausführen",
  OK: "OK",
  Warning: "Warnung",
  Failed: "Fehler",
  "The box itself": "Die Box selbst",
  "This page and the settings of the box": "Diese Seite und die Einstellungen der Box",
  "Web access": "Zugang im Browser",
  "Serves the box over HTTPS on your network": "Macht die Box in deinem Netzwerk erreichbar",
  "Remote access": "Zugang von unterwegs",
  "Encrypted link for your paired devices": "Verschlüsselte Verbindung für deine Geräte",
  "Your AI assistant": "Dein KI Assistent",
  "The chat app": "Die Chat App",
  "Coding agents": "Coding Agents",
  "Runs Claude Code tasks for Ace": "Erledigt Aufgaben mit Claude Code für Ace",
  "Browser view": "Bild des Browsers",
  "Streams the box's browser to your screen": "Bringt den Browser der Box auf deinen Bildschirm",
  Browser: "Browser",
  "The box's Chrome, shared with your agents": "Chrome auf der Box, gemeinsam mit deinen Agents",
  "The box's Chrome and its live view": "Chrome auf der Box und sein Bild",

  // The browser of the box
  "The browser of your Agentbox": "Der Browser deiner Agentbox",
  "Opening the browser": "Der Browser wird geöffnet",
  "Connecting to the browser again": "Der Browser wird wieder verbunden",
  "You may not use this browser. Ask the owner or an admin of this box.":
    "Du darfst diesen Browser nicht benutzen. Frag den Besitzer oder einen Admin dieser Box.",
  "Type into the browser": "In den Browser tippen",
  "Show the keyboard": "Tastatur zeigen",
  "Hide the keyboard": "Tastatur ausblenden",
  Tab: "Tab",
  Paste: "Einfügen",
  "Paste text": "Text einfügen",
  "Paste it here. It is typed into the browser where you tapped last.":
    "Füge ihn hier ein. Er wird im Browser dort getippt, wo du zuletzt getippt hast.",
  "Text to paste": "Einzufügender Text",
  "Type it in": "Eintippen",

  // Relay
  "Use a relay of your own": "Ein eigenes Relay verwenden",
  "Your devices find this box through a relay. It only passes on encrypted data. The public one is the default, so you do not have to do anything here. {guide}":
    "Deine Geräte finden diese Box über ein Relay. Es leitet nur verschlüsselte Daten weiter. Voreingestellt ist das öffentliche, du musst hier also nichts tun. {guide}",
  "How to set up your own": "So richtest du ein eigenes ein",
  "Address of the relay": "Adresse des Relays",
  "Access key": "Zugangsschlüssel",
  "Saved. Leave empty to keep it.": "Gespeichert. Leer lassen, um ihn zu behalten.",
  "Only if your relay asks for one": "Nur wenn dein Relay einen verlangt",
  "No relay answers at this address. Check the address and whether the server is running.":
    "Unter dieser Adresse antwortet kein Relay. Prüfe die Adresse und ob der Server läuft.",
  "The relay answers, but does not let your box in. Check the access key.":
    "Das Relay antwortet, lässt deine Box aber nicht hinein. Prüfe den Zugangsschlüssel.",
  "Saved. This box now uses your relay.": "Gespeichert. Die Box nutzt jetzt dein Relay.",
  "Saved. This box now uses the public relay.":
    "Gespeichert. Die Box nutzt jetzt das öffentliche Relay.",
  "Use the public relay": "Öffentliches Relay verwenden",
}
