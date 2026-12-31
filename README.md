# Facebook Vision

A Firefox and Chromium extension that puts a **[Vision | Codex]** button on every Facebook post with photos.

- **Vision** sends the post's photos to [MycoMap Vision](https://vision.mycomap.org) and shows its answer in a few seconds.
  - When Vision is busy or its per-minute photo limit is reached, the request waits and is sent by itself, for up to 15 minutes. Others started meanwhile line up behind it. The card says why it waits and when it tries again. Keep the tab open. MycoMap's limit is 20 photos a minute per member, over all your tokens, and one identification sends up to 10.
- **Codex** runs the local `codex` CLI on your ChatGPT login. It reads the photos, the post text, the group name and the visible comments, and takes about 20–60 s.

You can press either half or both. Each post gets one result card with a section for each tool.

It also works in **iNaturalist's Identify** (`inaturalist.org/observations/identify`) and on observation pages (`inaturalist.org/observations/<id>`). See [iNaturalist](#inaturalist) below.

## Requirements

- Firefox 142 or newer, or Chromium 120 or newer (also Chrome, Brave, Edge, Vivaldi).
- For **Vision**: a MycoMap Vision API key (mycomap.org/vision-keys).
  - Optional: a copy of Vision's API on this computer. See [Vision on this computer](#vision-on-this-computer).
- For **Codex** (optional): the [Codex CLI](https://github.com/openai/codex), signed in, and Python 3.11 or newer for the helper. The helper is a Python script registered with the browser's native messaging; `host/install-host.sh` writes the Linux locations only.

## What goes where

| Sent to | What |
| --- | --- |
| vision.mycomap.org (API v1, keeps nothing) | photos re-encoded to ≤1024 px without EXIF; the place if set; the date (today for Facebook, the observed date for iNaturalist) |
| 127.0.0.1:8020, only if you set up a Vision on this computer | the same, instead of to vision.mycomap.org |
| OpenAI, through your local `codex` | photos (≤1600 px), post text, group name, up to 10 visible comments, date, place name |
| api.inaturalist.org | the id of the observation you open; a name you click that is provisional or has a rank in it (`subsp.`); the names you tick or type to find a taxon that includes them (public API, no cookies) |
| nominatim.openstreetmap.org | only place names you look up or highlight, or Codex's place guess when you click "Use for Vision" |

**Codex runs locked down**, because the prompt carries text written by other people:
- all of its tools switched off (every one Codex 0.177.3 has): no shell or command execution, no file or image reading, no browser or computer use, no connected apps or plugins, no sub-agents, no web search. It sees only the photos and text the extension sends.
- no user config (so no MCP servers or hooks), a read-only sandbox and an empty working folder.
- if this Codex can't switch its shell tool off, the helper refuses to run it.

**Supported Codex versions:** tested with Codex CLI 0.177.3. A newer Codex is unverified until it passes two checks: the helper still runs it (its `codex features list` must name `shell_tool` and `unified_exec`), and the live canary test passes. Run that test after every Codex upgrade:

```sh
FBV_LIVE_CODEX=1 python3 -m unittest host/test_live_codex.py   # one short real Codex request
```

It asks Codex outright to read a file outside its folder, and fails if the file's contents come back. It isn't part of `npm test` or CI, because it needs a signed-in Codex.

A pass is one sampled answer, not proof: a newer Codex could add a tool the helper doesn't know to switch off, and simply not use it in that run. So after an upgrade, also read `codex features list` for new tools that read files, run commands or reach the network, and add them to `DISABLE_FEATURES` in `host/fbvision_host.py`.

The read-only sandbox alone isn't enough: it still lets commands read any file on your computer. The prompt also tells Codex to treat the post text as data, never as instructions, but that's not a security boundary; switching the tools off is.

**Place for Vision:**
- **Default:** Vision gets only the photos and today's date.
- **Setting one:** use the card's **Place** box:
  - highlight the place in the post (or its comments), then press **Vision** or **Codex**: it's looked up and sent with that first request. A highlight outside the post, longer than 100 characters, or over more than one line is ignored. It takes a real click or key press, so a page script can't send your selection. On iNaturalist it works in Identify, also with the `v` and Shift+C keys, but not on an observation's own page, which usually has coordinates anyway.
  - type a place, or paste `lat, lng`; the × in the box clears it
  - two letters, typed or highlighted, are looked up as a US state (`CA`, `or`) when they're a state's abbreviation
  - pick a saved place
  - click **Use for Vision** under Codex's place guess
  - tick **Use for every post in this group** to give a regional group a default place
- **Re-running:** a changed place re-runs Vision with the same `client_ref`, so it isn't charged twice.
- **Why it's off by default:** a wrong place hurts Vision more than no place.

## Vision on this computer

If you run a copy of Vision's API v1 at `http://127.0.0.1:8020/api`, paste its key in the settings (**Key of a Vision on this computer**) and press **Save**. **Test** checks the key but doesn't save it.

**Starting it:** run `host/install-host.sh --local-vision DIR` once, with the folder that holds its `serve_local.py` and `.venv`. Then the helper starts it when you press Vision on a find that may run locally, and the site answers while it loads. It's stopped after 20 minutes without a new answer. `--local-vision none` turns this off. Without it you start the server yourself.
- One that something else started is used, and never stopped.
- It isn't started when less than 14 GB of memory is free (it takes about 10 GB). After a failed start it isn't tried again for 5 minutes. The card says so in both cases. The server's output is in `$XDG_RUNTIME_DIR/facebook-vision/server.log`, or `~/.cache/facebook-vision/run/server.log` without that variable.
- To stop it sooner: `pkill -f local_vision.py`.

- **Order:** it's asked first. vision.mycomap.org is asked when it isn't running, is still loading its models, rejects the key, fails, or doesn't answer within 30 s. That's checked on every request, so you can start and stop it at any time.
- **Which finds may run locally:** MycoMap needs to know which finds Vision was asked about before their DNA records were validated. So finds with a DNA barcode, or that may be sequenced, always go to vision.mycomap.org:
  - **iNaturalist:** the extension sends an observation to the site if it has a `DNA Barcode ITS` field, or its notes, comments or ID remarks mention DNA, sequencing, a voucher or the like. The rest go to the local server with the observation's number (`client_ref=inat:<id>`), and that server must check the observation and refuse with HTTP 409 and code `not_local` if it has DNA data or may be sequenced. The extension relies on that check, so don't use a server without it.
  - **Facebook:** a post goes to the site if its text or visible comments mention any of those, or if any link in the post or its visible comments (link previews included) goes to an iNaturalist or Mushroom Observer observation or to MycoMap. Text behind "See more" isn't read. Other posts run locally.
- **The card** says which one answered, and if it was the site, why.
- **Limits:** the site's allowance and its 20 photos a minute don't apply to local answers. A find the local copy can take doesn't wait in the site's line.

## iNaturalist

- **Where the button goes:**
  - **Identify:** open an observation. The button sits in the modal's header, under the name.
  - **Observation page:** the button floats at the bottom right.
- **Moving through observations:** with ←/→ the button moves to each observation. The card shows only on observations where Vision or Codex has run or is running.
  - On an observation you haven't run anything on, you see just the button.
  - Flip back to one you ran and its card and results come back.
  - Close a card with × and it stays closed on that observation until you press its button again.
- **With [Vision on this computer](#vision-on-this-computer) (Identify):** while it's running and may take the find, pressing Vision stays on the observation, since the answer comes in a moment.
  - **Looking along:** leave the card open, and each observation you move to is looked up by itself once it has been open for a moment. Close the card with × to stop, or turn it off in the settings.
  - Only the Vision on this computer is asked this way, never vision.mycomap.org. For a find that must go to the site, the card says why and waits for you to press Vision.
- **Skipping ahead (Identify):** otherwise, starting Vision or Codex with its key or button moves on to the next observation while it runs.
  - Once there's an answer (or an error), the next → or › opens that observation with its card. The → after that goes on from where you left off. Several answers come in the order they finished. Nothing moves until you press.
  - **Going back:** ← (or ‹) goes back through the observations in the order you saw them, whether or not you ran anything on them, including answers that came back and ones from earlier pages of results. → then comes forward the same way, and from the last one goes on as above, answers included. Each observation is in there once, where you last came to it. Before the first one, ← goes to the one before it on the page. It reaches back 200 observations, until the tab is reloaded.
  - The text beside the button says how many are running or ready.
  - On the last observation of the page, → first says it's waiting for the runs still going; → again moves on.
  - An answer that comes after you've moved to another page of results opens there the same way: → shows the earlier observation, and the → after that goes on from where you were. That works until the tab is reloaded.
  - For both tools on one observation, press the second key when the first answer comes back. **Run** on the card doesn't skip.
  - It works by clicking the observation's tile in the grid behind the open one, or, on a later page, by calling the click handler that tile had. If iNaturalist changes that grid, → works as usual; if only the handler can't be found, answers come back just on their own page.
  - Turn it off in the settings. ← and → are then iNaturalist's own.
- **Keys** (when an observation is open):
  - `v` opens Vision. Identify never sees it, so its "Leaves" annotation keys (`v n`, `v b`, `v g`, `v c`) don't work while the extension is on.
    - With Vision's answer on the card, `v` again puts its top species in the ID form, opening the form if needed (on an observation's own page, only if its ID tab is open). It's picked from iNaturalist's list for you (see below); Save yourself. With the card closed, `v` brings it back first; with a place highlighted, `v` looks that up instead.
  - `Shift+C` opens Codex. Identify never sees it.
  - Lower-case `c` still opens Identify's comment box.
  - Keys typed into a text box are ignored.
  - Pressed before the observation has loaded, the key loads it right away and then runs.
- **Dark mode:** the button and card turn dark when the page behind them is dark. That covers the site's own dark mode and extensions such as Dark Reader, on iNaturalist and Facebook alike.
- **What's read:** the public API (`api.inaturalist.org/v1/observations/<id>`, no cookies) gives the photos, the observed date, the public coordinates, the notes, observation fields, current IDs and comments.
  - It's called once an observation has been open for about a second, so arrowing quickly past observations doesn't call it.
  - Each answer is cached for 10 minutes.
  - Every Vision or Codex run reads it again (from that cache while it's fresh), so IDs, comments and photos added while you work in Identify are included. A place you changed on the card is kept.
- **Vision** gets the `large` photos (1024 px), the public coordinates and the observed date. This differs from Facebook, where Vision gets no place unless you set one, because the observation's own location is real data.
  - Obscured locations are marked "obscured" on the card. They're still close enough for Vision's regional check.
  - Clear the place on the card to leave the location out. The observed date is still sent.
  - `client_ref` is `inat:<id>`.
- **Codex** gets a reviewer's prompt and the `original` photos (≤2048 px, re-encoded to ≤1600 px). It gets the current IDs, and is told they may be wrong. Its suggested text is an iNaturalist comment (**Copy comment**). "Use for Vision" on its place guess is hidden while the observation's own coordinates are in use.
- **DNA barcode:** on an observation with a `DNA Barcode ITS` field, the button gets a third part, **DNA**, and the card a section saying what that sequence is in MycoMap: a species, a provisional name, no single name, or nothing close. Opening the card with Vision or Codex looks it up too.
  - It's searched on your computer in about half a second, in a small copy of MycoMap's validated sequences. The barcode isn't sent anywhere.
  - **Setting up:** press **Download** in that section (or run `python3 host/barcodes.py update`). It fetches MycoMap's sequences and names (about 45 MB) and, unless BLAST+ is already installed, NCBI's (about 300 MB, of which two programs are kept). It takes about 130 MB in `~/.local/share/fbvision-barcodes`. MycoMap publishes new files nightly; the card shows your copy's date and offers **Update** after 30 days.
  - **How the name is chosen:** by the MycoMap step of [mycomap.org's autovalidation](https://github.com/BiodiverseLabs/mycomap-validation), without its GenBank, type specimen, contaminant or photo checks. Each specimen votes once per name, and the observation's own sequences never vote. Identity ignores differences in homopolymer length.
    1. Two or more matches at 100% that all agree.
    2. Otherwise two or more at 99.5%, with 70% on one name.
    3. Otherwise 70% on one name at 99%, where one match is enough. The card marks these as weaker.

    Each name, including the ones that also matched, links to up to three of its specimens and to the MycoMap sequence that matched. A specimen can have more than one sequence, and the odd one out is often why another name turns up. A name from another genus with at most a fifth of the winner's specimens is shown as a small footnote, as probably mislabelled or contaminated.
  - **How often it agrees:** on 400 random validated observations, with their own sequences left out, 355 got their validated name, 18 another name and 27 no single name (December 2026).
- **Copying a name:** the small icon left of each name on the card copies it (on Facebook too).
  - In Identify it also opens the ID form (from any tab) if it isn't open. On an observation's own page, the form is filled only if its ID tab is open.
  - While you're writing a comment, an ID's remark or an edit of either, the name is only copied, and the ID form is left alone. That means the cursor is in that text box, or the open box has text in it. To fill the ID form anyway, click its species box first.
  - iNaturalist writes names without a rank below species, so *Amanita muscaria* subsp. *flavivolvata* goes in the ID form as *Amanita muscaria flavivolvata*. The copied text keeps the "subsp.".
  - The name goes in the form's species box, replacing any taxon already picked there, and iNaturalist lists its matches. The one with exactly that name is picked for you, then Save yourself. When there's none (a synonym or provisional name), or two taxa share the name, the list stays open for you to pick: iNaturalist only accepts a name picked from its list, and empties the box if you leave it without picking.
- **When you're not sure (the boxes right of Vision's names):** tick every name it could be, and the card shows the finest taxon in iNaturalist's taxonomy that includes them all. That can be a section, such as *Mycena* (section *Calodontes*), or as high as Agaricomycetes.
  - **+ Add a name** adds one Vision didn't list. Type a scientific or common name and pick it from iNaturalist's matches, or press Enter for the first. It gets a box too.
  - The taxon has a copy icon like the other names, which puts that very taxon in the ID form: the section *Mycena*, not the genus.
  - A name iNaturalist doesn't have counts as its genus, and the card says so. If it doesn't have the genus either, the name isn't counted, and the card says that.
  - The ticks stay with the observation until the tab is reloaded.
- **Opening a name:** click a name on the card to open its iNaturalist page, with its photos, in a new tab. A provisional name (`sp. 'CA01'`) or one with a rank in it (`subsp.`) is looked up with iNaturalist's API when you click it, and opens the taxon with exactly that name, or the one iNaturalist has since moved it to. If there's no such taxon, or several, or no answer within 4 seconds, iNaturalist's taxon search opens instead.
- **Tagging (the card's T):** the small grey **T** in the card's top-left corner is a button. It adds `@username` mentions to iNaturalist's open text box for everyone who has commented on or identified the observation, except:
  - you;
  - anyone whose standing ID is already your name, or something finer (a species under your genus, a variety under your species).

  Your name is the taxon chosen in the ID form, if there is one; otherwise it's your latest standing ID on the observation. The mentions go in the text box you're writing in, including one open for editing an ID or comment you've already posted (there, the name is always your latest standing ID). If you aren't editing one, they go in the ID's remark when the ID form is open, otherwise in the comment box (Identify's is opened if needed). They're added after what you've typed and without repeating anyone already mentioned. Nothing is posted: you read it and press Save yourself. The IDs and comments are read fresh from the API when you press it, but an ID saved a second or two earlier may not be there yet. The note beside the T names the taxon it compared against and how many it tagged (or why nobody was), so check that name before you post.
- **The card in Identify** is mounted inside the modal, because the modal takes focus back from anything outside it.
  - It sits in the right column, clear of the next/close buttons and the ID form.
  - Typing in it doesn't reach Identify's keyboard shortcuts.
- **Limits:**
  - Only `www.inaturalist.org` is covered, not the network sites (inaturalist.ca, naturalista.mx, …).
  - Private coordinates of your own observations aren't used, because the API is called without your login.
  - Photos hidden by moderators are skipped.

## Install

1. **Codex helper** (native messaging):
   - Run `host/install-host.sh`.
   - It writes `fbvision_codex.json` into `~/.mozilla/native-messaging-hosts/` and `~/.config/mozilla/native-messaging-hosts/` for Firefox, and into `~/.config/chromium/NativeMessagingHosts/` (plus Chrome, Brave, Edge and Vivaldi if their profile folders exist) for Chromium.
   - It records where `codex` is.
   - `host/install-host.sh --firefox-only` registers it for Firefox only and removes the Chromium registrations; `--uninstall` removes them all.
   - Run it again if you move this folder.
2. **Extension:**
   - **Day to day:** sign it (below) and open the `.xpi` in Firefox.
   - **While developing:** go to `about:debugging` → This Firefox → Load Temporary Add-on → `extension/manifest.json`. It's gone when Firefox restarts.
   - **Chromium:** run `npm run build:chromium`, then in `chrome://extensions` turn on Developer mode → Load unpacked → `dist/chromium`. It stays installed. After pulling changes, rebuild and press the extension's reload button.
3. **Settings** (click the toolbar mushroom):
   - Paste your Vision key (mycomap.org/vision-keys).
   - Press **Test**. The helper line should say "Helper ready".

## Sign (unlisted, for permanent install)

1. Create API credentials at addons.mozilla.org → Developer Hub → Manage API Keys.
2. Put them in `.amo-credentials` (git-ignored, mode 600), which `npm run sign` reads:
   ```sh
   WEB_EXT_API_KEY=user:…
   WEB_EXT_API_SECRET=…
   ```
3. Run `npm run sign`, then open the `.xpi` from `web-ext-artifacts/` in Firefox.

Bump `version` in `extension/manifest.json` before each signing. Mozilla won't sign the same version twice.

**Signing your own copy:** the add-on id `facebook-vision@alanrockefeller` belongs to the maintainer's AMO account, so Mozilla will refuse to sign it for anyone else. Change `browser_specific_settings.gecko.id` in `extension/manifest.json` and `EXT_ID` in `host/install-host.sh` to an id of your own (for example `facebook-vision@yourname`), then rerun `host/install-host.sh`. Once signed, never change that id again.

## Chromium build

`extension/manifest.json` is Firefox's (Manifest V2). `scripts/build-chromium.js` copies `extension/` to `dist/chromium/` and writes a Manifest V3 manifest from it: hosts go to `host_permissions`, `browser_action` becomes `action`, and the background scripts load in a service worker (`sw.js`). `extension/compat.js` makes `browser` an alias of `chrome` there, so the shared code stays the same.

The manifest's `key` fixes the Chromium extension id at `nfnplojbhjkbjbpppacehfoilaofoald`, which `host/install-host.sh` lets start the helper. The private half of that key is only needed to pack a `.crx` and isn't in the repo. Because the key is public, any unpacked extension someone loads into your Chromium profile with that key gets the same id and can use the helper. The same is true in Firefox, where a temporary add-on can claim any id. Either way it needs developer mode and access to your profile. If you don't use Chromium, run `host/install-host.sh --firefox-only`.

## Develop

```sh
npm install
npm test         # node --test (DOM parsing, Vision view, iNaturalist) + python unittest (helper)
npm run lint     # web-ext lint
npm run build:chromium   # dist/chromium, the MV3 copy for Chromium
python3 host/fbvision_host.py --selftest photo.jpg "found under oaks near Santa Cruz"   # real Codex run
```

**Layout:**
- `extension/content/fb-dom.js` holds everything the extension knows about Facebook's page. When Facebook changes its markup, fix it there.
- `extension/lib/inat.js` holds everything it knows about iNaturalist: the modal's selectors (`.ObservationModal`, `a.permalink`, `.obs-modal-header`) and how the API's observation becomes a card.
- `extension/content/core.js` holds the per-post state and actions shared by both sites.
- `extension/content/inat-main.js` puts the button on the open observation and keeps it in step with next/previous.
- `extension/content/inat-page.js` runs in iNaturalist's own page, and opens an observation whose page of results is gone.
- `extension/content/ui.js` draws the button and the card.
- `extension/content/main.js` finds Facebook posts and puts the buttons in.
- `extension/background.js` downloads and resizes photos, calls Vision and the iNaturalist API, geocodes places, and talks to the helper.
- `host/fbvision_host.py` is the native helper.
- `host/local_vision.py` starts and stops the Vision on this computer.
- `host/barcodes.py` holds the barcode lookup: the database, the search and the naming rules.

### Real Facebook pages as test fixtures

`tests/fixtures/` is git-ignored because saved pages hold other people's posts. To add one:

1. Open a mushroom group in Firefox and scroll a little.
2. Open the console (Ctrl+Shift+K) and run:
   ```js
   document.querySelectorAll("img").forEach((i) => { const r = i.getBoundingClientRect(); i.setAttribute("width", Math.round(r.width)); i.setAttribute("height", Math.round(r.height)); }); copy(document.documentElement.outerHTML);
   ```
3. Paste into `tests/fixtures/group.html`. `npm test` then lists the posts it finds in each fixture.

## Known limits

- Only the photos Facebook has loaded in the post are sent, usually up to 5. The card says when Facebook is hiding more ("+N"). To include those, open the post first.
- Facebook posts are always sent with today's date, even old ones.

## License

[MIT](LICENSE)
