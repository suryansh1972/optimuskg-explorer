# OptimusKG explorer

A local, read-only browser for the raw OptimusKG release (192,813 nodes, 21.8 M edges). Every edge shown is a row of
the release's `edges.parquet`, with all its properties.

## Run

    ./run.sh                 # http://127.0.0.1:8765
    ./run.sh --port 9000
    ./run.sh --rebuild       # rebuild the index (e.g. after a new release)
    ./run.sh --release DIR   # another release folder (default: $OPTIMUSKG_DIR or the optimuskg cache)

Needs Python with `polars`. The first start builds `index/` (about 20 s, ~1 GB); later starts take under a second.
The server listens on 127.0.0.1 only.

## Prebuilt data

`index/` is not in git: it is large, and generated from the OptimusKG release. To skip the build, unzip the prebuilt
index into this folder (`unzip optimuskg-explorer-index.zip` gives `index/`), then `./run.sh`.

## Use

- **Search** a disease, drug, gene, phenotype… by name, id or gene symbol; filter by kind.
- **Node view**: every relationship group (relation × direction × neighbour kind) with counts. Click a group to
  list its neighbours (filterable, paged); click a neighbour to see the raw edge rows between the two nodes
  (sources, trial phase, references…); double-click to open it.
- **Compare** two nodes (e.g. type 2 diabetes ↔ metformin): their direct edges, and the neighbours they share,
  grouped by kind, with both edges for each shared node.
- Links are shareable: `#node/MONDO_0005148`, `#between/MONDO_0005148/CHEMBL1431`.

## Files

- `kgindex.py` — builds the adjacency index from the release.
- `server.py` — standard-library HTTP server + JSON API (`/api/meta`, `search`, `node/<id>`, `neighbors`, `edge/<eid>`,
  `edges`, `pair`, `between`).
- `static/` — the page (plain JavaScript, no external libraries or network calls).
