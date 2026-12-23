// What a person sees when the page itself cannot start: the browser is too old for it, or a file of the page did not arrive. A very old
// browser must run this file, so it has only old forms of JavaScript, and it has its words with it.
;(function () {
  var failed = false
  // An error of a file does not go up to the window, so this listens on the way down.
  window.addEventListener(
    "error",
    function (event) {
      if (event.target && (event.target as HTMLElement).nodeName === "SCRIPT") failed = true
    },
    true,
  )
  window.addEventListener("load", function () {
    if (document.documentElement.hasAttribute("data-started")) return
    var language = String(navigator.language).slice(0, 2)
    var words = failed
      ? {
          en: "There is no connection. Please load this page again.",
          de: "Es besteht keine Verbindung. Bitte laden Sie diese Seite neu.",
          fr: "Il n’y a pas de connexion. Veuillez recharger cette page.",
        }
      : {
          en: "This browser cannot open the form. Please open the link in a current version of Safari, Chrome, Edge or Firefox.",
          de: "Dieser Browser kann das Formular nicht öffnen. Bitte öffnen Sie den Link in einer aktuellen Version von Safari, Chrome, Edge oder Firefox.",
          fr: "Ce navigateur ne peut pas ouvrir le formulaire. Veuillez ouvrir le lien dans une version récente de Safari, Chrome, Edge ou Firefox.",
        }
    var known: "en" | "de" | "fr" = language === "de" || language === "fr" ? language : "en"
    var message = document.createElement("p")
    message.className = "message"
    message.setAttribute("role", "alert")
    message.appendChild(document.createTextNode(words[known]))
    var page = document.getElementById("page")!
    page.replaceChild(message, page.firstChild!)
    document.documentElement.lang = known
  })
})()
