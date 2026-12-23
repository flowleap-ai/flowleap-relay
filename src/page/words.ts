// The words of the page itself, in the language that the form says. Before the form is open, it is the language of the browser. The names
// and the questions are the words of the firm.
import type { Language } from "../form/index.ts"

const LOCALES: Record<Language, string> = { en: "en-GB", de: "de-DE", fr: "fr-FR" }

export const browserLanguage = (): Language => {
  const language = navigator.language.slice(0, 2)
  return language === "de" || language === "fr" ? language : "en"
}

type Named = (name: string) => string

type Words = {
  from: Named
  until: Named
  required: string
  several: string
  clear: string
  write: string
  drop: string
  fileLimit: Named
  remove: Named
  missing: string
  badDate: string
  tooLong: string
  tooLarge: (name: string, size: string) => string
  tooMany: string
  tooMuch: string
  unreadable: Named
  problems: (count: number) => string
  given: (given: number, all: number) => string
  stays: string
  onlyFirm: Named
  send: string
  sendingFile: (at: number, all: number, name: string) => string
  sendingAnswer: string
  waiting: string
  cancel: string
  sentTitle: string
  sentOn: Named
  notAgain: string
  otherTitle: string
  otherOn: (name: string, date: string) => string
  writeTo: Named
  notSent: string
  closedTitle: string
  closed: string
  unknownTitle: string
  unknown: string
  cutTitle: string
  cut: string
  offlineTitle: string
  offline: string
  again: string
  brokenTitle: string
  broken: string
  datesTitle: string
  dates: Named
  failed: string
}

const ALL: Record<Language, Words> = {
  en: {
    from: (name) => `from ${name}`,
    until: (date) => `please answer by ${date}`,
    required: "Required",
    several: "You can choose more than one.",
    clear: "Clear the choice",
    write: "Write your answer",
    drop: "Choose files, or drop them here",
    fileLimit: (size) => `Up to ${size} each`,
    remove: (name) => `Remove ${name}`,
    missing: "Please answer this question.",
    badDate: "Please check this date.",
    tooLong: "Please use at most 5,000 characters.",
    tooLarge: (name, size) => `${name} is larger than ${size}.`,
    tooMany: "You can send at most 20 files.",
    tooMuch: "All files together are too large. Please send fewer files.",
    unreadable: (name) => `${name} is empty or cannot be read. Please choose it again.`,
    problems: (count) => (count === 1 ? "One answer needs a look." : `${count} answers need a look.`),
    given: (given, all) => `${given} of ${all} required answers given.`,
    stays: "Your answers stay on this device until you press “Send answers”. After that you cannot change them.",
    onlyFirm: (firm) => `Your answers are sent encrypted. Only ${firm} has the key.`,
    send: "Send answers",
    sendingFile: (at, all, name) => `Sending file ${at} of ${all}: ${name}`,
    sendingAnswer: "Sending your answers",
    waiting: "No connection. This page tries again by itself. Please keep it open.",
    cancel: "Cancel",
    sentTitle: "Thank you. Your answers were sent.",
    sentOn: (date) => `Answered on ${date}.`,
    notAgain: "For your protection, this page does not show your answers again.",
    otherTitle: "This form was already answered",
    otherOn: (name, date) => `Answered by ${name} on ${date}.`,
    writeTo: (name) => `If you want to add something, please write to ${name}.`,
    notSent: "Your own answers were not sent.",
    closedTitle: "This link no longer works",
    closed: "The time to answer is over, or the firm withdrew the link. Please ask the person who sent it to you for a new one.",
    unknownTitle: "This form does not exist",
    unknown: "It may have been deleted after its end. Please ask the person who sent you the link for a new one.",
    cutTitle: "This link is not complete",
    cut: "A part of the address is missing. Please open the link in the e-mail again, or copy all of it.",
    offlineTitle: "No connection",
    offline: "The form could not be loaded. This page tries again by itself.",
    again: "Try again",
    brokenTitle: "This form cannot be opened",
    broken: "What arrived is not the form that was sent to you. Please tell the person who sent you the link.",
    datesTitle: "This form cannot be answered",
    dates: (name) => `Its end date does not agree with the one of the service, so this page sends nothing. Please tell ${name}.`,
    failed: "Your answers could not be sent. Please try again.",
  },
  de: {
    from: (name) => `von ${name}`,
    until: (date) => `bitte bis ${date} antworten`,
    required: "Pflichtangabe",
    several: "Sie können mehrere Antworten wählen.",
    clear: "Auswahl aufheben",
    write: "Ihre Antwort",
    drop: "Dateien auswählen oder hier ablegen",
    fileLimit: (size) => `Bis ${size} je Datei`,
    remove: (name) => `${name} entfernen`,
    missing: "Bitte beantworten Sie diese Frage.",
    badDate: "Bitte prüfen Sie dieses Datum.",
    tooLong: "Bitte schreiben Sie höchstens 5.000 Zeichen.",
    tooLarge: (name, size) => `${name} ist größer als ${size}.`,
    tooMany: "Sie können höchstens 20 Dateien senden.",
    tooMuch: "Alle Dateien zusammen sind zu groß. Bitte senden Sie weniger Dateien.",
    unreadable: (name) => `${name} ist leer oder nicht lesbar. Bitte wählen Sie die Datei noch einmal aus.`,
    problems: (count) => (count === 1 ? "Bitte prüfen Sie eine Antwort." : `Bitte prüfen Sie ${count} Antworten.`),
    given: (given, all) => `${given} von ${all} Pflichtangaben gemacht.`,
    stays: "Ihre Antworten bleiben auf diesem Gerät, bis Sie „Antworten senden“ drücken. Danach können Sie sie nicht mehr ändern.",
    onlyFirm: (firm) => `Ihre Antworten werden verschlüsselt gesendet. Den Schlüssel hat nur ${firm}.`,
    send: "Antworten senden",
    sendingFile: (at, all, name) => `Datei ${at} von ${all} wird gesendet: ${name}`,
    sendingAnswer: "Ihre Antworten werden gesendet",
    waiting: "Keine Verbindung. Diese Seite versucht es selbst noch einmal. Bitte lassen Sie sie geöffnet.",
    cancel: "Abbrechen",
    sentTitle: "Vielen Dank. Ihre Antworten wurden gesendet.",
    sentOn: (date) => `Beantwortet am ${date}.`,
    notAgain: "Zu Ihrem Schutz zeigt diese Seite Ihre Antworten nicht noch einmal.",
    otherTitle: "Dieses Formular wurde bereits beantwortet",
    otherOn: (name, date) => `Beantwortet von ${name} am ${date}.`,
    writeTo: (name) => `Wenn Sie etwas ergänzen möchten, schreiben Sie bitte an ${name}.`,
    notSent: "Ihre eigenen Antworten wurden nicht gesendet.",
    closedTitle: "Dieser Link gilt nicht mehr",
    closed:
      "Die Frist für die Antwort ist abgelaufen, oder die Kanzlei hat den Link zurückgezogen. Bitte fragen Sie die Person, die ihn gesendet hat, nach einem neuen Link.",
    unknownTitle: "Dieses Formular gibt es nicht",
    unknown:
      "Vielleicht wurde es nach seinem Ende gelöscht. Bitte fragen Sie die Person, die Ihnen den Link gesendet hat, nach einem neuen Link.",
    cutTitle: "Dieser Link ist nicht vollständig",
    cut: "Ein Teil der Adresse fehlt. Bitte öffnen Sie den Link in der E-Mail noch einmal, oder kopieren Sie ihn ganz.",
    offlineTitle: "Keine Verbindung",
    offline: "Das Formular konnte nicht geladen werden. Diese Seite versucht es selbst noch einmal.",
    again: "Noch einmal versuchen",
    brokenTitle: "Dieses Formular lässt sich nicht öffnen",
    broken:
      "Was angekommen ist, ist nicht das Formular, das Ihnen gesendet wurde. Bitte sagen Sie es der Person, die Ihnen den Link gesendet hat.",
    datesTitle: "Dieses Formular kann nicht beantwortet werden",
    dates: (name) =>
      `Sein Enddatum stimmt nicht mit dem des Dienstes überein. Darum sendet diese Seite nichts. Bitte sagen Sie es ${name}.`,
    failed: "Ihre Antworten konnten nicht gesendet werden. Bitte versuchen Sie es noch einmal.",
  },
  fr: {
    from: (name) => `de ${name}`,
    until: (date) => `merci de répondre au plus tard le ${date}`,
    required: "Obligatoire",
    several: "Vous pouvez choisir plusieurs réponses.",
    clear: "Effacer le choix",
    write: "Votre réponse",
    drop: "Choisissez des fichiers ou déposez-les ici",
    fileLimit: (size) => `${size} au maximum par fichier`,
    remove: (name) => `Retirer ${name}`,
    missing: "Veuillez répondre à cette question.",
    badDate: "Veuillez vérifier cette date.",
    tooLong: "Veuillez écrire 5 000 caractères au maximum.",
    tooLarge: (name, size) => `${name} dépasse ${size}.`,
    tooMany: "Vous pouvez envoyer 20 fichiers au maximum.",
    tooMuch: "L’ensemble des fichiers est trop volumineux. Veuillez envoyer moins de fichiers.",
    unreadable: (name) => `${name} est vide ou illisible. Veuillez choisir le fichier de nouveau.`,
    problems: (count) => (count === 1 ? "Veuillez vérifier une réponse." : `Veuillez vérifier ${count} réponses.`),
    given: (given, all) => `${given} réponse(s) obligatoire(s) sur ${all}.`,
    stays:
      "Vos réponses restent sur cet appareil jusqu’à ce que vous appuyiez sur « Envoyer les réponses ». Ensuite, vous ne pouvez plus les modifier.",
    onlyFirm: (firm) => `Vos réponses sont envoyées chiffrées. Seul le cabinet ${firm} a la clé.`,
    send: "Envoyer les réponses",
    sendingFile: (at, all, name) => `Envoi du fichier ${at} sur ${all} : ${name}`,
    sendingAnswer: "Envoi de vos réponses",
    waiting: "Pas de connexion. Cette page réessaie d’elle-même. Veuillez la laisser ouverte.",
    cancel: "Annuler",
    sentTitle: "Merci. Vos réponses ont été envoyées.",
    sentOn: (date) => `Réponse envoyée le ${date}.`,
    notAgain: "Pour votre protection, cette page n’affiche plus vos réponses.",
    otherTitle: "Ce formulaire a déjà reçu une réponse",
    otherOn: (name, date) => `Réponse de ${name} le ${date}.`,
    writeTo: (name) => `Pour ajouter quelque chose, veuillez écrire à ${name}.`,
    notSent: "Vos propres réponses n’ont pas été envoyées.",
    closedTitle: "Ce lien n’est plus valable",
    closed:
      "Le délai de réponse est passé, ou le cabinet a retiré le lien. Veuillez demander un nouveau lien à la personne qui vous l’a envoyé.",
    unknownTitle: "Ce formulaire n’existe pas",
    unknown: "Il a peut-être été supprimé après sa fin. Veuillez demander un nouveau lien à la personne qui vous l’a envoyé.",
    cutTitle: "Ce lien n’est pas complet",
    cut: "Une partie de l’adresse manque. Veuillez rouvrir le lien dans l’e-mail, ou le copier en entier.",
    offlineTitle: "Pas de connexion",
    offline: "Le formulaire n’a pas pu être chargé. Cette page réessaie d’elle-même.",
    again: "Réessayer",
    brokenTitle: "Ce formulaire ne peut pas être ouvert",
    broken:
      "Ce qui est arrivé n’est pas le formulaire qui vous a été envoyé. Veuillez le signaler à la personne qui vous a envoyé le lien.",
    datesTitle: "Il n’est pas possible de répondre à ce formulaire",
    dates: (name) => `Sa date de fin ne correspond pas à celle du service, donc cette page n’envoie rien. Veuillez le signaler à ${name}.`,
    failed: "Vos réponses n’ont pas pu être envoyées. Veuillez réessayer.",
  },
}

let language: Language = "en"
export let words: Words = ALL.en

export function speak(next: Language): void {
  language = next
  words = ALL[next]
  document.documentElement.lang = next
}

const format = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(LOCALES[language], options).format(new Date(iso))

export const dateAndTime = (iso: string): string => format(iso, { dateStyle: "long", timeStyle: "short" })

/** The last day to answer. In another time zone the end can come in the middle of a day, and then the hour belongs to it. */
export function lastDay(iso: string): string {
  const end = new Date(iso)
  return end.getHours() === 23 && end.getMinutes() === 59 ? format(iso, { dateStyle: "long" }) : dateAndTime(iso)
}

export function fileSize(bytes: number): string {
  const [amount, unit] =
    bytes < 1024 * 1024 ? [Math.ceil(bytes / 1024), "kilobyte"] : [Math.floor((bytes / 1024 / 1024) * 10) / 10, "megabyte"]
  return new Intl.NumberFormat(LOCALES[language], { style: "unit", unit }).format(amount)
}
