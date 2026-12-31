# iNaturalist ID trainer

Static practice game for GitHub Pages at `/inaturalist/index.html`, linked from the cube homepage. It uses plain HTML, CSS, and classic deferred JavaScript scripts. The same files can be opened directly from disk or served online. There is no build step, required local server, API key, or iNaturalist login.

| From | Relative destination |
| --- | --- |
| Cube homepage `index.html` | `inaturalist/index.html` |
| Game `inaturalist/index.html` | `../index.html` |

Copy the full folder structure to preserve these links. The pages and navigation can be opened offline; iNaturalist searches and photos still require internet access. No observation dataset or photo cache is bundled.

## Play

1. Search common or scientific names and select at least two taxa. The query and result list stay visible after a selection, so you can add similar creatures from the same results. Selected and overlapping choices are disabled; removing a choice updates the same result list.
2. Start practice. One photo appears with a button for each selected taxon. Click the photograph to open its full-size view, then close it to answer. The viewer supports Close, Escape, and backdrop click; clicking its image switches between fitting the screen and original size. When zoomed in, click and drag to pan. A drag does not toggle the zoom. Touch scrolling and scroll bars remain available.
3. Each correct answer adds one point to the current streak. A wrong answer adds no point, ends that streak, and records it if it is a new personal high score for that selection.
4. Continue after feedback to start or extend a streak. Skips do not change scores or statistics. After skipping, make a guess before skipping again. A correct or incorrect guess unlocks skipping; loading errors and changing creatures do not bypass this rule.

Session totals, accuracy, best streak, and results by the creature shown remain while the page is open, including when the selection changes. Reloading resets session statistics. Changing creatures ends the unfinished streak; only a mistake records a completed streak.

High scores are record-breaking streaks, stored in `localStorage` for each exact set of taxon IDs. Selection order does not affect the scoreboard. They belong to this browser and origin, with no shared leaderboard. Clearing site data removes them. If storage is blocked, the page falls back to records in memory and reports that they will not survive a reload.

Use **Reset all scores** below the high-score list to clear every comparison’s saved high scores and current session statistics after confirmation. The current question and selected creatures stay in place. An already answered question cannot be scored again, and resetting scores does not bypass the requirement to guess after a skip. Only this trainer’s score keys are removed; other site storage is preserved. Open trainer tabs receive a reset notice and discard their old session scores. If browser storage blocks deletion, the page clears temporary scores and reports that some saved scores may remain.

## Observation selection

- Searches use unauthenticated `GET /v1/taxa/autocomplete`.
- Photo batches use unauthenticated `GET /v1/observations`, `quality_grade=research`, `photos=true`, and `order_by=random`.
- For conservative answer checking, the observation taxon must match its `community_taxon_id`. Research Grade alone is not treated as proof of an observer's finer subspecies assignment.
- An observation must map to exactly one selected taxon through its taxon ID and ancestry. Duplicate choices and ancestor/descendant combinations are rejected before starting.
- Each displayed photo must individually have a supported licence: CC0, CC BY, or CC BY-SA. The API's observation-level licence filter alone is insufficient because an observation can contain photos with different licences.
- Photo credits, licence links, and photo source links accompany every image. The observation link and answer-specific alternative text appear after answering.
- Photos use the API's large size and `object-fit: contain`, preserving the whole photograph.
- The full-size viewer loads the original image on demand. If the original is unavailable, it falls back to the standard photograph. Opening, zooming, and closing the viewer do not affect scores or skip eligibility.
- Taxa are sampled with equal probability. Examples are batched and shuffled locally, and an observation is not repeated from its loaded pool until it is exhausted. New batches are requested on exhaustion; if no unseen examples are returned, the page announces that photos may repeat.
- A shared request queue starts API requests at least 1.1 seconds apart. Search is debounced. Connection, timeout, rate-limit, and broken-image errors do not change scores.

Research Grade represents community agreement, which can still be wrong. The conservative filters and photo-licence choices reduce available examples. If an initial batch has no eligible photos for any selected taxon, the page asks the user to retry or change that choice; it does not substitute unconfirmed examples.

The page sends searches and image requests to iNaturalist and its photo hosts. It never submits identifications or other changes to iNaturalist.

## Local preview

Open the repository's top-level `index.html` directly in your browser. Click **iNaturalist ID trainer** to open the game, then use its top-left **← miorri** link to return to the cube homepage. You can also open `inaturalist/index.html` directly.

To serve the same files over HTTP, optionally run this from the repository root:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Open `http://localhost:8765/index.html` and follow the game link.

## Verification

The core tests need only Node.js:

```sh
node --test inaturalist/tests/core.test.mjs
```

To run the DOM interaction tests, install development dependencies in this directory and run the package test command:

```sh
cd inaturalist
npm ci
npm test
```

Development dependencies are used only for testing. Visitors do not download them.

To run the interaction tests against an extracted preview, set `TRAINER_PREVIEW_DIR` to the extracted `inaturalist-trainer` folder when running `npm test` from this directory. The tests then read the same game HTML and scripts shipped in that ZIP.

## Downloadable local preview

Create the ZIP with the Python standard library, from the repository root:

```sh
python3 inaturalist/scripts/package-preview.py /path/to/inaturalist-trainer-local-preview.zip
```

Extract the ZIP fully and open its top-level `index.html` to start at the cube homepage. Follow the game link and use the game's home link to test both directions of navigation. The ZIP copies the homepage, its stylesheet, and the four game runtime files byte for byte with their deployed paths intact. No local server or installation is needed. Internet access is still required for iNaturalist searches and photos. The included instructions record the source commit ID.

## References

- [iNaturalist developer guidance and rate limits](https://www.inaturalist.org/pages/developers)
- [API recommended practices](https://www.inaturalist.org/pages/api+recommended+practices)
- [Official API schema](https://github.com/inaturalist/iNaturalistAPI/blob/main/lib/views/swagger_v1.yml.ejs)
- [Research Grade and the Data Quality Assessment](https://help.inaturalist.org/en/support/solutions/articles/151000169936)
- [Community Taxon and Observation Taxon](https://help.inaturalist.org/en/support/solutions/articles/151000173076)
