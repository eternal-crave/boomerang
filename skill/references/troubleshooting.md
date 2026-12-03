# Troubleshooting

| Message or symptom | Cause | Fix |
|---|---|---|
| `the canvas runtime is not installed` | `<tool>/runtime/` is empty | Read `artifact-type/dc-runtime.js` from the canvas, then `boomerang runtime <file>` |
| `playwright-core not found` | `npm install` not run in `<tool>` | Run `npm install` there (or set `BOOMERANG_PLAYWRIGHT` to an existing copy) |
| Chrome fails to launch | Google Chrome is not installed | Install Chrome; the renderer uses the `chrome` channel |
| `STALE: this Figma frame was built from an export … that is no longer kept` | More than 10 exports since that frame was imported, or the data folder was cleared | Export again, import again in Figma, redo the edits there (or copy them across in Figma) |
| `the source and the render disagree on N element(s)` | The board source changed under the export, and no `--live` was given | Re-run `apply` with `--live <fresh copy>`; if it persists, export again |
| `nothing came back from Figma for <id> yet` | The designer has not pressed **Send back**, or sent a different frame | Run `status` to see which ids have inbox stamps; ask the user which frame |
| `no export snapshot for <id>: use --mode replace` | The frame was not imported through Boomerang (no outbox entry) | Use replace mode only if it is a new board; otherwise export and import first |
| Plugin: "pairing key needed" | First use, or the key file changed | Paste the key from `serve`'s output (or `~/.boomerang/key`) into the plugin |
| Plugin: "too many wrong pairing keys" | Ten wrong keys in a minute | Wait a minute, then paste the right key |
| Plugin can't reach the server | `serve` is not running, or another process holds port 7621 | Start `serve`; free the port |
| Plugin: Import all lists an artboard under "Failed" | Its files left the outbox (exported again during the import), or Figma could not build it | Export it again if the message says a file is missing; otherwise press **Import** on it alone for the full error. **Import all** again builds only what is not in Figma yet |
| Auto import is on, but an export never shows up in Figma | The plugin window is closed (it only runs while open, in Figma desktop), `serve` is not running, or that export failed once already (Auto import does not try it again) | Open the plugin; start `serve`; for a failed one, read the plugin's summary, then press **Import** on it or export it again |
| Plugin: Import all "Stopped: N more not tried" | `serve` stopped, or the pairing key was refused, during the run | Start `serve` or pair again, then press **Import all** again |
| Images missing in Figma | An upload was not mirrored into `blobs/` | Mirror every `/_blob/<id>` the board uses, then export again |
| `fill` prints `stillMissing: true` | A `blobs.json` key doesn't match the upload's file stem, or a value is not `/_blob/<id>` | Key by the file stem (`fb-<hash>`) and use the upload's own link |
| Publish refused (conflict) | The canvas changed after your read | Re-read, re-run `apply --live`, publish the new result |
| Export: `preflight` names areas, or `check` names areas in a built frame | The board uses something the tool doesn't translate yet (a CSS feature, a picture that didn't load); `notTranslated` often names it | Look at `preflight.png` / `check.png`. Tell the user before they import. Fix the tool (walker, export, plugin) with a test, then export again |
| Report: "moved or resized in Figma, but nothing in this return carries it", or "nothing in this return explains it" | The designer changed something the return doesn't read yet | Make that change on the canvas by hand, tell the user, and fix the patch (with a test) so the next return carries it |
| Plugin: "kept absolute because Figma laid them out differently" | An auto layout frame did not match the canvas within 1px in Figma | Nothing to fix: those frames are built absolute. Mention it if the user wanted them to reflow |
