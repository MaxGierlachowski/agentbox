type Notice = { title: string; text: string }
type Names = { box: string; person: string }

/** What the person in charge hears about a connection. Names come from the other box: plain text, one line. */
export const NOTICES = {
  joined: ({ box, person }, isGerman) =>
    isGerman
      ? {
          title: `${person} hat angenommen`,
          text: `${box} möchte sich verbinden. Vergleiche den Code und bestätige.`,
        }
      : {
          title: `${person} accepted`,
          text: `${box} wants to connect. Compare the code and confirm.`,
        },
  connected: ({ box, person }, isGerman) =>
    isGerman
      ? { title: `Mit ${box} verbunden`, text: `${person} hat den Code bestätigt.` }
      : { title: `Connected with ${box}`, text: `${person} confirmed the code.` },
  notConfirmed: ({ box }, isGerman) =>
    isGerman
      ? { title: `Nicht verbunden`, text: `${box} hat die Verbindung nicht bestätigt.` }
      : { title: `Not connected`, text: `${box} did not confirm the connection.` },
  ended: ({ box }, isGerman) =>
    isGerman
      ? { title: `${box} hat die Verbindung getrennt`, text: "Der Chat bleibt zum Lesen." }
      : { title: `${box} disconnected`, text: "The chat stays to read." },
} satisfies Record<string, (names: Names, isGerman: boolean) => Notice>
