/* Test autonome de la vidéo du héros : même logique que le site (hls.js, sinon lecteur natif), SANS le site. Aucun cookie, aucune donnée envoyée. */
(function () {
  var SRC = "https://stream.mux.com/8wrHPCX2dC3msyYU9ObwqNdm00u3ViXvOSHUMRYSEe5Q.m3u8";
  var video = document.getElementById("v");
  var logEl = document.getElementById("log");
  var verdict = document.getElementById("verdict");
  var lines = [], problem = "", frags = 0, parsed = false, startedAt = Date.now();

  function line(text, cls) {
    lines.push(text);
    var d = document.createElement("div"); d.textContent = text; if (cls) d.className = cls; logEl.appendChild(d);
  }
  line("Navigateur : " + navigator.userAgent);
  line("hls.js : " + (window.Hls ? "chargé, version " + Hls.version : "NON CHARGÉ"), window.Hls ? "ok" : "ko");

  if (window.Hls && Hls.isSupported()) {
    line("Lecteur : hls.js (MediaSource disponible)", "ok");
    var hls = new Hls();
    hls.on(Hls.Events.MANIFEST_PARSED, function () { parsed = true; line("Liste de lecture reçue et valide", "ok"); });
    hls.on(Hls.Events.FRAG_LOADED, function () { frags++; });
    hls.on(Hls.Events.ERROR, function (e, d) {
      var code = d && d.response && d.response.code ? " — HTTP " + d.response.code : "";
      var txt = "Erreur " + (d.fatal ? "FATALE " : "") + d.type + " / " + d.details + code;
      line(txt, "ko"); if (d.fatal && !problem) problem = txt;
    });
    hls.loadSource(SRC);
    hls.attachMedia(video);
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    line("Lecteur : natif (Safari / iPhone)", "ok");
    video.src = SRC;
  } else {
    problem = "Ce navigateur ne sait pas lire ce format de vidéo.";
    line(problem, "ko");
  }
  video.addEventListener("error", function () {
    var c = video.error ? video.error.code : "?";
    var txt = "Erreur du lecteur vidéo (code " + c + ")"; line(txt, "ko"); if (!problem) problem = txt;
  });
  video.addEventListener("playing", function () { line("La lecture a démarré", "ok"); }, { once: true });

  var status = document.createElement("div"); logEl.appendChild(status);
  function report() { return "Test vidéo AdVision — " + verdict.textContent + "\n" + lines.join("\n") + "\n" + status.textContent; }
  function tick() {
    status.textContent = "readyState=" + video.readyState + " · position=" + video.currentTime.toFixed(1) + " s · image=" + video.videoWidth + "x" + video.videoHeight + " · morceaux reçus=" + frags + " · en pause=" + video.paused;
    var elapsed = Date.now() - startedAt;
    if (video.currentTime > 0.5 && !video.paused) { verdict.className = "ok"; verdict.textContent = "✅ La vidéo JOUE dans ce navigateur : si elle reste noire sur le site, le problème vient du site, pas de la vidéo."; return; }
    if (elapsed > 10000) {
      verdict.className = "ko";
      verdict.textContent = "❌ La vidéo ne joue PAS ici : " + (problem || (parsed ? "la liste de lecture est reçue mais la lecture ne démarre pas (lecture automatique bloquée : mode économie d'énergie ? ou vidéo illisible)" : "le flux n'a pas répondu (supprimé, bloqué par le réseau / un bloqueur de publicité, ou hors ligne)")) + ".";
    }
  }
  setInterval(tick, 500);
  document.getElementById("copy").addEventListener("click", function () {
    if (navigator.clipboard) navigator.clipboard.writeText(report()); this.textContent = "Copié";
  });
})();
