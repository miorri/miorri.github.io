"""Copy the deployed homepage and trainer into a local-test ZIP. Uses only stdlib."""

import argparse
import pathlib
import subprocess
import zipfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=pathlib.Path, help="Destination ZIP file")
    args = parser.parse_args()
    root = pathlib.Path(__file__).resolve().parents[2]
    runtime_paths = (
        "index.html",
        "styles.css",
        "inaturalist/index.html",
        "inaturalist/trainer.css",
        "inaturalist/core.js",
        "inaturalist/app.js",
    )
    runtime = {name: (root / name).read_bytes() for name in runtime_paths}
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--", "."], cwd=root, text=True).strip()
    version = commit + (" + local changes" if dirty else "")
    readme = f"""INATURALIST ID TRAINER — LOCAL PREVIEW

1. Extract this ZIP fully.
2. Open the top-level index.html in your browser to see the cube homepage.
3. Click iNaturalist ID trainer to open the game.
4. In the game, click the top-left arrow/miorri link to return to the cube.

You can also open inaturalist/index.html directly to start with the game.
Keep the folder structure intact so both directions of navigation work.

No server, installation, npm, or iNaturalist login is required.
The same homepage, game, stylesheets, and scripts are used locally and online.
The page files and navigation can be opened offline. Internet access is still
required for iNaturalist searches and photos; this ZIP has no bundled dataset.

Click a photo to enlarge it. Close the viewer to answer. Click the enlarged
photo to zoom in or out. When zoomed in, click and drag to move around.
Search results stay visible after selection, so you can select several matches.
After skipping, make a guess before you can skip again.
Use Reset all scores below High scores to clear saved scores and session stats.

Source: https://github.com/aikoagent/miorri.github.io/tree/preview/inaturalist-trainer
Source version: {version}

Preview high scores are separate from the published site's scores. Browsers
that block storage for local files use the page's temporary memory fallback.

The archive preserves these deployed file paths and their original bytes:
    index.html
    styles.css
    inaturalist/index.html
    inaturalist/trainer.css
    inaturalist/core.js
    inaturalist/app.js

To serve the same files over HTTP instead, run this optional command from the
extracted folder containing the top-level index.html:
    python -m http.server 8765 --bind 127.0.0.1
Then open http://localhost:8765/index.html.
"""
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(args.output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        archive.writestr("inaturalist-trainer/READ-ME.txt", readme)
        for name, content in runtime.items():
            archive.writestr("inaturalist-trainer/" + name, content)
    with zipfile.ZipFile(args.output) as archive:
        if archive.testzip() is not None:
            raise ValueError("ZIP integrity check failed")
        expected = {"inaturalist-trainer/READ-ME.txt"}
        expected.update("inaturalist-trainer/" + name for name in runtime)
        if set(archive.namelist()) != expected or len(archive.namelist()) != len(expected):
            raise ValueError("ZIP has unexpected or duplicate files")
        for name, content in runtime.items():
            if archive.read("inaturalist-trainer/" + name) != content:
                raise ValueError("ZIP runtime differs from the deployed files")
            if (root / name).read_bytes() != content:
                raise ValueError("Runtime changed while packaging; rebuild the ZIP")
    print(f"Created {args.output} ({args.output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
