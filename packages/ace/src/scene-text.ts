// @ts-nocheck Copy of agentbox-ui shared/ace. Do not edit, run `bun scripts/sync-ace.ts`.
// The introduction's words: German source strings through the app's t(), Ace's name from its settings.
import type { SceneText } from './scene'

type Translate = (german: string, vars?: Record<string, string | number>) => string

export function sceneText(name: string, t: Translate): SceneText {
  const lines = (s: string) => s.split('|')
  const [before, after] = t('Das ist {name}.', { name: '\u0000' }).split('\u0000')
  return {
    skip: t('Überspringen'),
    lines: {
      welcome: lines(t('Dein|Assistent.|Denkt mit.')), how: lines(t('Du sagst,|was du brauchst.')), ace: [before, name + after],
      labels: lines(t('Ordnung|von Anfang an.')), notifications: lines(t('Nur wenn es|wirklich zählt.')), ready: lines(t('Start|klar.')),
    },
    sub: {
      welcome: t('Agentbox erledigt Aufgaben für dich und meldet sich, wenn es dich braucht.'),
      how: t('Jede Aufgabe ist eine Karte auf deinem Board. Die Spalte zeigt, wie weit sie ist.'),
      labels: t('Labels sortieren deine Karten. Reisen, Haushalt, Familie.'),
      notifications: t('Fertig, Frage oder Freigabe. Sonst bleibt es still.'),
      ready: t('Womit soll dein Assistent anfangen?'),
    },
    cta: { welcome: t("Los geht's"), how: t('Fortfahren'), ace: t('{name} einschalten', { name }), labels: t('Fortfahren'), notifications: t('Fortfahren'), ready: t('Aufgabe starten') },
    cards: [
      [t('Reisen'), t('Zugtickets Hamburg'), t('Freitag, 2 Personen'), 'Done'],
      [t('Familie'), t('Geschenk für Mama'), t('Etwas zum Lesen, bis 40 €'), 'Doing'],
      [t('Haushalt'), t('Tisch für Samstag'), t('19:30, vier Personen'), 'Waiting'],
    ],
    // Named as on the board, which has them in English only.
    columns: [['New', t('Noch nicht angefangen.')], ['Doing', t('Dein Assistent arbeitet daran.')], ['Waiting', t('Er braucht eine Antwort von dir.')], ['Done', t('Das Ergebnis liegt in der Karte.')]],
    labels: ['Reisen', 'Haushalt', 'Arbeit', 'Familie', 'Gesundheit', 'Freunde'].map((l) => t(l)),
    notes: [
      ['AGENTBOX', t('jetzt'), t('Tisch für Samstag'), t('Reserviert für 19:30, vier Personen.')],
      [`${name.toUpperCase()} · ${t('FRAGE')}`, t('vor {n} Min', { n: 2 }), t('Drei Hotels gefunden'), t('Soll ich sie für dich vergleichen?')],
      ['AGENTBOX', t('vor {n} Min', { n: 10 }), t('Fertig: Wochenrückblick'), t('Fünf Punkte für deine Woche.')],
    ],
    trip: t('Wochenende in Lissabon'),
    ace: {
      who: name.toUpperCase(), listening: t('hört zu'), speaking: t('spricht …'),
      caps: [t('Hallo, ich bin {name}. Ich behalte alles für dich im Blick.', { name }), t('Wie viel soll ich selbst entscheiden?'), t('Große Aufgaben teile ich auf. Du bekommst Bescheid, wenn alles fertig ist.')],
      levels: [t('Vorsichtig'), t('Normal'), t('Voll')],
      descs: [t('Fragt vor jeder Aktion.'), t('Erledigt Kleinigkeiten selbst, fragt bei Wichtigem.'), t('Handelt selbst und sagt dir danach Bescheid.')],
      helpers: [t('Hotels'), t('Flug'), t('Tisch')], done: t('Fertig, alles auf deinem Board'), without: t('Ohne {name} weiter', { name }),
    },
  }
}
