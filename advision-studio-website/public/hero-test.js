/* Test autonome de la vidéo du héros : même balise vidéo que le site, SANS le site. Affiche la définition réelle du fichier. Aucun cookie, aucune donnée envoyée. */
(function () {
  var SRC = "https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260806_133255_956f653f-5d80-4b06-abd5-0f46c98b60fa.mp4";
  var video = document.getElementById("v");
  var logEl = document.getElementById("log");
  var verdict = document.getElementById("verdict");
  var lines = [], problem = "", meta = "", startedAt = Date.now();

  function line(text, cls) {
    lines.push(text);
    var d = document.createElement("div"); d.textContent = text; if (cls) d.className = cls; logEl.appendChild(d);
  }
  line("Navigateur : " + navigator.userAgent);
  line("Fichier : " + SRC);

  video.addEventListener("loadedmetadata", function () {
    var w = video.videoWidth, h = video.videoHeight;
    meta = w + "×" + h + " px, " + Math.round(video.duration) + " s";
    var net = Math.max(w, h) >= 1920 ? "définition suffisante pour le plein écran" : "définition inférieure à 1920 px : sera agrandie (moins nette) sur grand écran";
    line("Définition du fichier : " + meta + " — " + net, Math.max(w, h) >= 1920 ? "ok" : "ko");
  }, { once: true });
  video.addEventListener("playing", function () { line("La lecture a démarré", "ok"); }, { once: true });
  video.addEventListener("error", function () {
    var c = video.error ? video.error.code : "?";
    var why = c === 4 ? "fichier introuvable, bloqué ou format illisible" : c === 3 ? "décodage impossible (exportez en MP4 H.264)" : c === 2 ? "réseau interrompu" : "erreur inconnue";
    problem = "erreur du lecteur (code " + c + ") : " + why;
    line("Erreur : " + problem, "ko");
  });
  video.src = SRC;

  var status = document.createElement("div"); logEl.appendChild(status);
  function report() { return "Test vidéo AdVision — " + verdict.textContent + "\n" + lines.join("\n") + "\n" + status.textContent; }
  function tick() {
    status.textContent = "readyState=" + video.readyState + " · position=" + video.currentTime.toFixed(1) + " s · image=" + video.videoWidth + "x" + video.videoHeight + " · en pause=" + video.paused;
    if (video.currentTime > 0.5 && !video.paused) { verdict.className = "ok"; verdict.textContent = "✅ La vidéo JOUE dans ce navigateur (" + meta + ") : si elle reste noire sur le site, le problème vient du site, pas de la vidéo."; return; }
    if (Date.now() - startedAt > 10000) {
      verdict.className = "ko";
      verdict.textContent = "❌ La vidéo ne joue PAS ici : " + (problem || (video.readyState >= 1 ? "le fichier est reçu mais la lecture ne démarre pas (lecture automatique bloquée : mode économie d'énergie ?)" : "le fichier n'a pas répondu (supprimé, bloqué par le réseau / un bloqueur de publicité, ou trop lent)")) + ".";
    }
  }
  setInterval(tick, 500);
  document.getElementById("copy").addEventListener("click", function () {
    if (navigator.clipboard) navigator.clipboard.writeText(report()); this.textContent = "Copié";
  });
})();
