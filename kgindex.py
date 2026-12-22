"""OptimusKG index: built once from the raw release, then loaded into memory for instant lookups.

Files written to ``index/`` (next to this file):
  nodes.parquet    idx, id, label, name, symbol           (one row per node id; ids only seen on edges become stubs)
  adj.parquet      dst, eid, type, dir   sorted by source  (every edge twice: from its 'from' node and from its 'to' node)
  offsets.parquet  idx, start, count                       (where each node's rows begin in adj)
  types.parquet    type, label, relation, undirected      (edge type codes)
  edges.parquet    the raw edge rows with their row number 'eid', in small row groups for single-row reads

The raw release is never modified. Nothing is inferred: every edge shown is a row of edges.parquet.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

import polars as pl

HERE = Path(__file__).resolve().parent
INDEX = HERE / "index"
VERSION = "1"


def default_release() -> Path:
    env = os.environ.get("OPTIMUSKG_DIR")
    if env:
        return Path(env).expanduser()
    return Path("~/Library/Caches/optimuskg/doi_10_7910_DVN_IYNGEV/3.2").expanduser()


def build(release: Path, log=print) -> None:
    t0 = time.time()
    INDEX.mkdir(exist_ok=True)
    log(f"building index from {release}")
    nodes = (pl.read_parquet(release / "nodes.parquet", columns=["id", "label", "properties"])
             .with_columns(pl.col("properties").str.json_path_match("$.name").alias("name"),
                           pl.col("properties").str.json_path_match("$.symbol").alias("symbol"))
             .drop("properties").unique("id", keep="first", maintain_order=True))
    e = pl.scan_parquet(release / "edges.parquet").select("from", "to", "label", "relation", "undirected")
    e = e.with_row_index("eid").collect()
    log(f"  {e.height:,} edges, {nodes.height:,} nodes read ({time.time() - t0:.0f}s)")
    # ids that appear only on edges: keep them as stub nodes, typed by their side of the edge label
    seen = pl.concat([e.select(pl.col("from").alias("id"), pl.col("label").str.split("-").list.first().alias("label")),
                      e.select(pl.col("to").alias("id"), pl.col("label").str.split("-").list.last().alias("label"))])
    stubs = seen.unique("id").join(nodes.select("id"), on="id", how="anti")
    nodes = pl.concat([nodes, stubs.with_columns(pl.lit(None, pl.String).alias("name"),
                                                 pl.lit(None, pl.String).alias("symbol"))], how="diagonal")
    nodes = nodes.with_row_index("idx").with_columns(pl.col("idx").cast(pl.Int32))
    nodes.write_parquet(INDEX / "nodes.parquet")
    log(f"  {stubs.height:,} stub nodes (ids found only on edges)")

    types = (e.select("label", "relation", "undirected").unique().sort(["label", "relation", "undirected"])
             .with_row_index("type").with_columns(pl.col("type").cast(pl.Int16)))
    types.write_parquet(INDEX / "types.parquet")
    ids = nodes.select("id", "idx")
    e = (e.join(types, on=["label", "relation", "undirected"])
          .join(ids.rename({"id": "from", "idx": "fi"}), on="from")
          .join(ids.rename({"id": "to", "idx": "ti"}), on="to")
          .select(pl.col("eid").cast(pl.Int32), "type", "fi", "ti", "undirected"))
    # dir: 1 = this node is the edge's 'from', 2 = it is the 'to'; 0 = the source states the edge undirected
    out = e.select(pl.col("fi").alias("src"), pl.col("ti").alias("dst"), "eid", "type",
                   pl.when(pl.col("undirected")).then(0).otherwise(1).cast(pl.Int8).alias("dir"))
    inn = e.select(pl.col("ti").alias("src"), pl.col("fi").alias("dst"), "eid", "type",
                   pl.when(pl.col("undirected")).then(0).otherwise(2).cast(pl.Int8).alias("dir"))
    del e
    adj = pl.concat([out, inn]).sort(["src", "type", "dst"])
    del out, inn
    offsets = (adj.select("src").with_row_index("pos").group_by("src", maintain_order=True)
               .agg(pl.col("pos").first().cast(pl.Int64).alias("start"), pl.len().cast(pl.Int64).alias("count"))
               .rename({"src": "idx"}))
    offsets.write_parquet(INDEX / "offsets.parquet")
    adj.drop("src").write_parquet(INDEX / "adj.parquet")
    log(f"  adjacency {adj.height:,} rows ({time.time() - t0:.0f}s)")
    del adj
    # raw rows with their row number, in small row groups so one edge is read without decoding the whole file
    (pl.scan_parquet(release / "edges.parquet").with_row_index("eid")
       .sink_parquet(INDEX / "edges.parquet", row_group_size=4096))
    (INDEX / "manifest.json").write_text(json.dumps({"version": VERSION, "release": str(release),
                                                     "built_seconds": round(time.time() - t0)}))
    log(f"index ready in {time.time() - t0:.0f}s")


def ready() -> bool:
    m = INDEX / "manifest.json"
    if not m.exists():
        return False
    try:
        return json.loads(m.read_text()).get("version") == VERSION
    except Exception:
        return False


if __name__ == "__main__":
    build(default_release())
