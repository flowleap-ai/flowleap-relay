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
  tooLargeHere: string
  noRoom: string
  unreadable: Named
  problems: (count: number) => string
  noAnswer: string
  unanswered: (count: number) => string
  final: string
  goBack: string
  sendAnyway: string
  given: (given: number, all: number) => string
  stays: string
  onlyFirm: Named
  send: string
  reading: string
  sendingFile: (at: number, all: number, name: string) => string
  sendingAnswer: string
  waiting: string
  cancel: string
  sentTitle: string
  sentOn: Named
  notAgain: string
  otherTitle: string
  otherOn: (name: string, date: string) => string
  sameLinkOn: Named
  notYou: string
  writeTo: Named
  notSent: string
  kept: string
  copy: string
  closedTitle: string
  closed: string
  unknownTitle: string
  unknown: string
  cutTitle: string
  cut: string
  offlineTitle: string
  offline: string
  again: string
  refusedTitle: string
  refused: string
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
    tooLargeHere: "A file is too large for this service. Please send a smaller one.",
    noRoom: "The service has no room for these files at the moment. Please send fewer files, or try again later.",
    unreadable: (name) => `${name} is empty or cannot be read. Please choose it again.`,
    noAnswer: "There is no answer yet. Please answer at least one question.",
    unanswered: (count) => (count === 1 ? "1 question has no answer." : `${count} questions have no answer.`),
    final: "After you send, you cannot change your answers.",
    goBack: "Go back",
    sendAnyway: "Send anyway",
    problems: (count) => (count === 1 ? "One answer needs a look." : `${count} answers need a look.`),
    given: (given, all) => `${given} of ${all} required answers given.`,
    stays: "Your answers stay on this device until you press “Send answers”. After that you cannot change them.",
    onlyFirm: (firm) => `Your answers are sent encrypted. Only the firm has the key: ${firm}.`,
    send: "Send answers",
    reading: "Reading your files",
    sendingFile: (at, all, name) => `Sending file ${at} of ${all}: ${name}`,
    sendingAnswer: "Sending your answers",
    waiting: "No connection. This page tries again by itself. Please keep it open.",
    cancel: "Cancel",
    sentTitle: "Thank you. Your answers were sent.",
    sentOn: (date) => `Answered on ${date}.`,
    notAgain: "For your protection, this page does not show the answers again.",
    otherTitle: "This form was already answered",
    otherOn: (name, date) => `Answered by ${name} on ${date}.`,
    sameLinkOn: (date) => `The answers were sent with this link on ${date}.`,
    notYou: "If that was not you, please tell the person who sent you the link.",
    writeTo: (name) => `If you want to add something, please write to ${name}.`,
    notSent: "Your own answers were not sent.",
    kept: "Your answers",
    copy: "You can copy them. They are lost when you close this page.",
    closedTitle: "This link no longer works",
    closed: "The time to answer is over, or the firm withdrew the link. Please ask the person who sent it to you for a new one.",
    unknownTitle: "This form does not exist",
    unknown: "It may have been deleted some time after the last day to answer. Please ask the person who sent you the link for a new one.",
    cutTitle: "This link is not complete",
    cut: "A part of the address is missing. Please open the link in the e-mail again, or copy all of it.",
    offlineTitle: "No connection",
    offline: "This page cannot reach the service. It tries again by itself.",
    again: "Try again",
    refusedTitle: "The form could not be loaded",
    refused:
      "Something between this device and the form refused the connection, or the service has a fault. Please try again later, or on another network.",
    brokenTitle: "This form cannot be opened",
    broken: "What arrived is not the form that was sent to you. Please tell the person who sent you the link.",
    datesTitle: "This form cannot be answered",
    dates: (name) => `The form and the service give two different last days to answer, so this page sends nothing. Please tell ${name}.`,
    failed: "Your answers could not be sent. Please try again.",
  },
  de: {
    from: (name) => `von ${name}`,
    until: (date) => `bitte bis zum ${date} antworten`,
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
    tooLargeHere: "Eine Datei ist für diesen Dienst zu groß. Bitte senden Sie eine kleinere.",
    noRoom:
      "Der Dienst hat zurzeit keinen Platz für diese Dateien. Bitte senden Sie weniger Dateien, oder versuchen Sie es später noch einmal.",
    unreadable: (name) => `${name} ist leer oder nicht lesbar. Bitte wählen Sie die Datei noch einmal aus.`,
    noAnswer: "Es gibt noch keine Antwort. Bitte beantworten Sie mindestens eine Frage.",
    unanswered: (count) => (count === 1 ? "1 Frage hat keine Antwort." : `${count} Fragen haben keine Antwort.`),
    final: "Nach dem Senden können Sie Ihre Antworten nicht mehr ändern.",
    goBack: "Zurück",
    sendAnyway: "Trotzdem senden",
    problems: (count) => (count === 1 ? "Bitte prüfen Sie eine Antwort." : `Bitte prüfen Sie ${count} Antworten.`),
    given: (given, all) => `${given} von ${all} Pflichtfragen beantwortet.`,
    stays: "Ihre Antworten bleiben auf diesem Gerät, bis Sie auf „Antworten senden“ drücken. Danach können Sie sie nicht mehr ändern.",
    onlyFirm: (firm) => `Ihre Antworten werden verschlüsselt gesendet. Nur die Kanzlei hat den Schlüssel: ${firm}.`,
    send: "Antworten senden",
    reading: "Ihre Dateien werden gelesen",
    sendingFile: (at, all, name) => `Datei ${at} von ${all} wird gesendet: ${name}`,
    sendingAnswer: "Ihre Antworten werden gesendet",
    waiting: "Keine Verbindung. Diese Seite versucht es automatisch noch einmal. Bitte lassen Sie sie geöffnet.",
    cancel: "Abbrechen",
    sentTitle: "Vielen Dank. Ihre Antworten wurden gesendet.",
    sentOn: (date) => `Beantwortet am ${date}.`,
    notAgain: "Zu Ihrem Schutz zeigt diese Seite die Antworten nicht noch einmal.",
    otherTitle: "Dieses Formular wurde bereits beantwortet",
    otherOn: (name, date) => `Beantwortet von ${name} am ${date}.`,
    sameLinkOn: (date) => `Die Antworten wurden am ${date} mit diesem Link gesendet.`,
    notYou: "Wenn Sie das nicht waren, informieren Sie bitte die Person, die Ihnen den Link gesendet hat.",
    writeTo: (name) => `Wenn Sie etwas ergänzen möchten, schreiben Sie bitte an ${name}.`,
    notSent: "Ihre eigenen Antworten wurden nicht gesendet.",
    kept: "Ihre Antworten",
    copy: "Sie können sie kopieren. Wenn Sie diese Seite schließen, gehen sie verloren.",
    closedTitle: "Dieser Link ist nicht mehr gültig",
    closed:
      "Die Frist für die Antwort ist abgelaufen, oder die Kanzlei hat den Link zurückgezogen. Bitte fragen Sie die Person, die ihn gesendet hat, nach einem neuen Link.",
    unknownTitle: "Dieses Formular gibt es nicht",
    unknown:
      "Vielleicht wurde es einige Zeit nach dem letzten Tag für die Antwort gelöscht. Bitte fragen Sie die Person, die Ihnen den Link gesendet hat, nach einem neuen Link.",
    cutTitle: "Dieser Link ist nicht vollständig",
    cut: "Ein Teil der Adresse fehlt. Bitte öffnen Sie den Link in der E-Mail noch einmal, oder kopieren Sie ihn ganz.",
    offlineTitle: "Keine Verbindung",
    offline: "Diese Seite erreicht den Dienst nicht. Sie versucht es automatisch noch einmal.",
    again: "Noch einmal versuchen",
    refusedTitle: "Das Formular konnte nicht geladen werden",
    refused:
      "Etwas zwischen diesem Gerät und dem Formular hat die Verbindung abgelehnt, oder der Dienst ist gestört. Bitte versuchen Sie es später noch einmal, oder in einem anderen Netz.",
    brokenTitle: "Dieses Formular lässt sich nicht öffnen",
    broken:
      "Was angekommen ist, ist nicht das Formular, das Ihnen gesendet wurde. Bitte informieren Sie die Person, die Ihnen den Link gesendet hat.",
    datesTitle: "Dieses Formular kann nicht beantwortet werden",
    dates: (name) =>
      `Das Formular und der Dienst nennen zwei verschiedene letzte Tage für die Antwort. Darum sendet diese Seite nichts. Bitte informieren Sie ${name}.`,
    failed: "Ihre Antworten konnten nicht gesendet werden. Bitte versuchen Sie es noch einmal.",
  },
  fr: {
    from: (name) => `envoyé par ${name}`,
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
    tooLargeHere: "Un fichier est trop volumineux pour ce service. Veuillez en envoyer un plus petit.",
    noRoom: "Le service n’a pas assez de place pour ces fichiers en ce moment. Veuillez envoyer moins de fichiers, ou réessayer plus tard.",
    unreadable: (name) => `${name} est vide ou illisible. Veuillez choisir le fichier de nouveau.`,
    noAnswer: "Il n’y a pas encore de réponse. Veuillez répondre à au moins une question.",
    unanswered: (count) => (count === 1 ? "1 question est sans réponse." : `${count} questions sont sans réponse.`),
    final: "Après l’envoi, vous ne pourrez plus modifier vos réponses.",
    goBack: "Revenir",
    sendAnyway: "Envoyer quand même",
    problems: (count) => (count === 1 ? "Veuillez vérifier une réponse." : `Veuillez vérifier ${count} réponses.`),
    given: (given, all) => `Réponses obligatoires données : ${given} sur ${all}.`,
    stays:
      "Vos réponses restent sur cet appareil jusqu’à ce que vous appuyiez sur « Envoyer les réponses ». Ensuite, vous ne pouvez plus les modifier.",
    onlyFirm: (firm) => `Vos réponses sont envoyées chiffrées. Seul le cabinet a la clé : ${firm}.`,
    send: "Envoyer les réponses",
    reading: "Lecture de vos fichiers",
    sendingFile: (at, all, name) => `Envoi du fichier ${at} sur ${all} : ${name}`,
    sendingAnswer: "Envoi de vos réponses",
    waiting: "Pas de connexion. Cette page réessaie automatiquement. Veuillez la laisser ouverte.",
    cancel: "Annuler",
    sentTitle: "Merci. Vos réponses ont été envoyées.",
    sentOn: (date) => `Réponse envoyée le ${date}.`,
    notAgain: "Pour votre protection, cette page n’affiche plus les réponses.",
    otherTitle: "Ce formulaire a déjà reçu une réponse",
    otherOn: (name, date) => `Réponse envoyée par ${name} le ${date}.`,
    sameLinkOn: (date) => `Les réponses ont été envoyées avec ce lien le ${date}.`,
    notYou: "Si ce n’était pas vous, veuillez prévenir la personne qui vous a envoyé le lien.",
    writeTo: (name) => `Pour ajouter quelque chose, veuillez contacter ${name}.`,
    notSent: "Vos propres réponses n’ont pas été envoyées.",
    kept: "Vos réponses",
    copy: "Vous pouvez les copier. Elles seront perdues si vous fermez cette page.",
    closedTitle: "Ce lien n’est plus valable",
    closed:
      "Le délai de réponse est passé, ou le cabinet a retiré le lien. Veuillez demander un nouveau lien à la personne qui vous l’a envoyé.",
    unknownTitle: "Ce formulaire n’existe pas",
    unknown:
      "Il a peut-être été supprimé quelque temps après la date limite de réponse. Veuillez demander un nouveau lien à la personne qui vous l’a envoyé.",
    cutTitle: "Ce lien n’est pas complet",
    cut: "Une partie de l’adresse manque. Veuillez rouvrir le lien dans l’e-mail, ou le copier en entier.",
    offlineTitle: "Pas de connexion",
    offline: "Cette page ne parvient pas à joindre le service. Elle réessaie automatiquement.",
    again: "Réessayer",
    refusedTitle: "Le formulaire n’a pas pu être chargé",
    refused:
      "La connexion au formulaire a été refusée en chemin, ou le service est en panne. Veuillez réessayer plus tard, ou sur un autre réseau.",
    brokenTitle: "Ce formulaire ne peut pas être ouvert",
    broken: "Ce qui est arrivé n’est pas le formulaire qui vous a été envoyé. Veuillez prévenir la personne qui vous a envoyé le lien.",
    datesTitle: "Il n’est pas possible de répondre à ce formulaire",
    dates: (name) =>
      `Le formulaire et le service indiquent deux dates limites différentes, donc cette page n’envoie rien. Veuillez prévenir ${name}.`,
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

function format(iso: string, options: Intl.DateTimeFormatOptions): string {
  const text = new Intl.DateTimeFormat(LOCALES[language], options).format(new Date(iso))
  // A browser writes "1 janvier", and French has "1er janvier".
  return language === "fr" ? text.replace(/^1(?= )/, "1er") : text
}

export const dateAndTime = (iso: string): string => format(iso, { dateStyle: "long", timeStyle: "short" })

/** A day as the date field gives it, in no time zone. */
export const day = (date: string): string => format(date, { dateStyle: "long", timeZone: "UTC" })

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
