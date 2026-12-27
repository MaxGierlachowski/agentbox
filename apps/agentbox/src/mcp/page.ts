/** What the owner sees after the sign in at a service. The app in the other tab goes on by itself. */
export const connectPage = (ok: boolean) => {
  const [de, en] = ok
    ? [
        "Fertig. Du kannst diesen Tab schließen und in Agentbox weitermachen.",
        "Done. You can close this tab and go on in Agentbox.",
      ]
    : [
        "Das hat nicht geklappt. Geh zurück zu Agentbox und versuche es noch einmal.",
        "That did not work. Go back to Agentbox and try again.",
      ]
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Agentbox</title>
<style>
  :root { color-scheme: light dark }
  body { display: grid; place-items: center; min-height: 100dvh; margin: 0; padding: 24px;
    box-sizing: border-box; font: 17px/1.5 system-ui, sans-serif; text-align: center }
</style>
<p id="text">${en}</p>
<script>
  if (navigator.language.startsWith("de")) {
    document.documentElement.lang = "de"
    document.getElementById("text").textContent = ${JSON.stringify(de)}
  }
  ${ok ? "window.close()" : ""}
</script>
</html>`
}
