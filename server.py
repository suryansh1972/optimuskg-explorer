"""OptimusKG explorer: a local, read-only web app over the raw OptimusKG release.

usage:  python server.py [--port 8765] [--release DIR]
Then open http://127.0.0.1:8765

Builds its index on first start (about 20 s), then every request is an in-memory lookup.
Only the Python standard library and polars are used; the page has no external dependencies.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import threading
import traceback
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import polars as pl

import kgindex

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
LABEL_NAMES = {"DIS": "Disease", "DRG": "Drug", "GEN": "Gene / protein", "PHE": "Phenotype", "ANA": "Anatomy",
               "BPO": "Biological process", "MFN": "Molecular function", "CCO": "Cellular component",
               "PWY": "Pathway", "EXP": "Exposure"}
MAX_LIMIT = 500


class KG:
    def __init__(self) -> None:
        d = kgindex.INDEX
        self.nodes = pl.read_parquet(d / "nodes.parquet")
        self.adj = pl.read_parquet(d / "adj.parquet")
        self.types = pl.read_parquet(d / "types.parquet")
        off = pl.read_parquet(d / "offsets.parquet")
        self.off = {i: (s, c) for i, s, c in off.iter_rows()}
        self.by_id = dict(zip(self.nodes["id"].to_list(), self.nodes["idx"].to_list()))
        self.type_info = {t: {"label": lab, "relation": rel, "undirected": und}
                          for t, lab, rel, und in self.types.iter_rows()}
        self.node_label = self.nodes["label"].to_list()
        self.node_id = self.nodes["id"].to_list()
        self.node_name = self.nodes["name"].to_list()
        self.node_symbol = self.nodes["symbol"].to_list()
        self.search_text = self.nodes.select(
            "idx", "label",
            pl.col("id").str.to_lowercase().alias("id_l"),
            pl.col("name").fill_null("").str.to_lowercase().alias("name_l"),
            pl.col("symbol").fill_null("").str.to_lowercase().alias("sym_l"))
        self.edges_file = d / "edges.parquet"
        self.release = json.loads((d / "manifest.json").read_text()).get("release")
        self._raw_nodes = None
        self._lock = threading.Lock()

    # ---- nodes -------------------------------------------------------------------------------------------------------
    def brief(self, i: int) -> dict:
        name, sym = self.node_name[i], self.node_symbol[i]
        disp = f"{sym} · {name}" if sym and name else (name or sym or self.node_id[i])
        lab = self.node_label[i]
        return {"id": self.node_id[i], "label": lab, "kind": LABEL_NAMES.get(lab, lab), "name": disp,
                "degree": self.off.get(i, (0, 0))[1]}

    def raw_node(self, node_id: str) -> dict | None:
        with self._lock:
            if self._raw_nodes is None:
                self._raw_nodes = pl.read_parquet(Path(self.release) / "nodes.parquet")
        r = self._raw_nodes.filter(pl.col("id") == node_id)
        if r.height == 0:
            return None
        try:
            return json.loads(r["properties"][0])
        except Exception:
            return {"properties": r["properties"][0]}

    def search(self, q: str, label: str | None, limit: int) -> list[dict]:
        q = q.strip().lower()
        if not q:
            return []
        s = self.search_text
        if label:
            s = s.filter(pl.col("label") == label)
        hit = s.filter(pl.col("id_l").str.contains(q, literal=True) | pl.col("name_l").str.contains(q, literal=True)
                       | (pl.col("sym_l") == q))
        rank = (pl.when((pl.col("id_l") == q) | (pl.col("name_l") == q) | (pl.col("sym_l") == q)).then(0)
                .when(pl.col("name_l").str.starts_with(q)).then(1)
                .when(pl.col("id_l").str.starts_with(q)).then(2).otherwise(3))
        hit = hit.with_columns(rank.alias("r"), pl.col("name_l").str.len_chars().alias("n")).sort(["r", "n"]).head(limit)
        return [self.brief(i) for i in hit["idx"].to_list()]

    # ---- neighbourhood ------------------------------------------------------------------------------------------------
    def rows(self, i: int) -> pl.DataFrame:
        s, c = self.off.get(i, (0, 0))
        return self.adj.slice(s, c)

    def summary(self, i: int) -> list[dict]:
        r = self.rows(i)
        if r.height == 0:
            return []
        other_label = pl.Series("ol", [self.node_label[j] for j in r["dst"].to_list()]) if r.height < 2_000_000 else None
        r = r.with_columns(other_label)
        g = r.group_by("type", "dir", "ol").agg(pl.len().alias("n"), pl.col("dst").n_unique().alias("nodes"))
        out = []
        for t, d, ol, n, nn in g.iter_rows():
            ti = self.type_info[t]
            out.append({"type": t, "dir": d, "edge_label": ti["label"], "relation": ti["relation"],
                        "other_label": ol, "other_kind": LABEL_NAMES.get(ol, ol), "edges": n, "nodes": nn})
        return sorted(out, key=lambda x: (-x["edges"], x["relation"]))

    def neighbors(self, i: int, t: int | None, d: int | None, other: str | None, q: str, offset: int,
                  limit: int) -> dict:
        r = self.rows(i)
        if t is not None:
            r = r.filter(pl.col("type") == t)
        if d is not None:
            r = r.filter(pl.col("dir") == d)
        if other or q:
            keep = [j for j in r["dst"].unique().to_list()
                    if (not other or self.node_label[j] == other)
                    and (not q or q in (self.node_name[j] or "").lower() or q in self.node_id[j].lower()
                         or q == (self.node_symbol[j] or "").lower())]
            r = r.filter(pl.col("dst").is_in(keep))
        g = (r.group_by("dst", maintain_order=True)
              .agg(pl.col("eid"), pl.col("type"), pl.col("dir")))
        total = g.height
        g = g.slice(offset, limit)
        items = []
        for dst, eids, types, dirs in g.iter_rows():
            b = self.brief(dst)
            b["edges"] = [{"eid": e, **self.edge_head(tt, dd)} for e, tt, dd in zip(eids, types, dirs)]
            items.append(b)
        return {"total": total, "offset": offset, "items": items}

    def edge_head(self, t: int, d: int) -> dict:
        ti = self.type_info[t]
        return {"edge_label": ti["label"], "relation": ti["relation"],
                "direction": "undirected" if d == 0 else "outgoing" if d == 1 else "incoming"}

    # ---- edges --------------------------------------------------------------------------------------------------------
    def edge(self, eid: int) -> dict | None:
        r = pl.scan_parquet(self.edges_file).slice(eid, 1).collect()
        if r.height == 0 or r["eid"][0] != eid:
            r = pl.scan_parquet(self.edges_file).filter(pl.col("eid") == eid).collect()
        if r.height == 0:
            return None
        row = r.row(0, named=True)
        try:
            props = json.loads(row["properties"]) if row.get("properties") else {}
        except Exception:
            props = {"properties": row["properties"]}
        f, t = self.by_id.get(row["from"]), self.by_id.get(row["to"])
        return {"eid": eid, "edge_label": row["label"], "relation": row["relation"], "undirected": row["undirected"],
                "from": self.brief(f) if f is not None else {"id": row["from"]},
                "to": self.brief(t) if t is not None else {"id": row["to"]}, "properties": props}

    def edges(self, eids: list[int]) -> list[dict]:
        return [e for e in (self.edge(x) for x in eids[:MAX_LIMIT]) if e]

    def between(self, a: int, b: int, via: str | None, limit: int) -> dict:
        ra, rb = self.rows(a), self.rows(b)
        direct = ra.filter(pl.col("dst") == b)["eid"].to_list()
        na = ra.select("dst", pl.col("type").alias("ta"), pl.col("dir").alias("da"))
        nb = rb.select("dst", pl.col("type").alias("tb"), pl.col("dir").alias("db"))
        shared = na.join(nb, on="dst").filter((pl.col("dst") != a) & (pl.col("dst") != b))
        if via:
            shared = shared.filter(pl.col("dst").is_in([j for j in shared["dst"].unique().to_list()
                                                        if self.node_label[j] == via]))
        by_label: dict[str, int] = {}
        for j in shared["dst"].unique().to_list():
            by_label[self.node_label[j]] = by_label.get(self.node_label[j], 0) + 1
        g = shared.group_by("dst").agg("ta", "da", "tb", "db")
        g = g.with_columns(pl.col("dst").map_elements(lambda j: self.off.get(j, (0, 0))[1], return_dtype=pl.Int64)
                           .alias("deg")).sort("deg").head(limit)
        inter = []
        for dst, ta, da, tb, db, _deg in g.iter_rows():
            x = self.brief(dst)
            x["to_a"] = sorted({json.dumps(self.edge_head(t, d)) for t, d in zip(ta, da)})
            x["to_b"] = sorted({json.dumps(self.edge_head(t, d)) for t, d in zip(tb, db)})
            x["to_a"] = [json.loads(s) for s in x["to_a"]]
            x["to_b"] = [json.loads(s) for s in x["to_b"]]
            inter.append(x)
        return {"a": self.brief(a), "b": self.brief(b), "direct": self.edges(direct),
                "shared_by_kind": {LABEL_NAMES.get(k, k) + f"|{k}": v for k, v in
                                   sorted(by_label.items(), key=lambda kv: -kv[1])},
                "shared_total": sum(by_label.values()), "shared": inter}

    def meta(self) -> dict:
        lab = self.nodes.group_by("label").len().sort("len", descending=True)
        return {"release": self.release, "nodes": self.nodes.height, "edges": self.adj.height // 2,
                "node_kinds": [{"label": l, "kind": LABEL_NAMES.get(l, l), "count": n} for l, n in lab.iter_rows()],
                "edge_types": [{"type": t, **v} for t, v in sorted(self.type_info.items())]}


KGI: KG | None = None


def _int(v, default=None):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


class Handler(BaseHTTPRequestHandler):
    server_version = "OptimusKGExplorer/1"

    def log_message(self, fmt, *args):  # quiet
        pass

    def _send(self, code: int, body: bytes, ctype: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code: int = 200) -> None:
        self._send(code, json.dumps(obj, default=str).encode(), "application/json; charset=utf-8")

    def do_GET(self) -> None:  # noqa: N802
        try:
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            p = u.path
            if not p.startswith("/api/"):
                return self._static(p)
            kg = KGI
            assert kg is not None
            lim = max(1, min(MAX_LIMIT, _int(q.get("limit"), 50)))
            if p == "/api/meta":
                return self._json(kg.meta())
            if p == "/api/search":
                return self._json(kg.search(q.get("q", ""), q.get("label") or None, lim))
            m = re.fullmatch(r"/api/node/(.+)", p)
            if m:
                nid = unquote(m.group(1))
                i = kg.by_id.get(nid)
                if i is None:
                    return self._json({"error": f"no node {nid}"}, 404)
                return self._json({"node": kg.brief(i), "properties": kg.raw_node(nid), "summary": kg.summary(i)})
            if p == "/api/neighbors":
                i = kg.by_id.get(q.get("id", ""))
                if i is None:
                    return self._json({"error": "unknown node"}, 404)
                return self._json(kg.neighbors(i, _int(q.get("type")), _int(q.get("dir")), q.get("other") or None,
                                               (q.get("q") or "").strip().lower(), max(0, _int(q.get("offset"), 0)),
                                               lim))
            m = re.fullmatch(r"/api/edge/(\d+)", p)
            if m:
                e = kg.edge(int(m.group(1)))
                return self._json(e) if e else self._json({"error": "no such edge"}, 404)
            if p == "/api/edges":
                ids = [x for x in (_int(s) for s in (q.get("ids") or "").split(",")) if x is not None]
                return self._json(kg.edges(ids))
            if p == "/api/pair":
                a, b = kg.by_id.get(q.get("a", "")), kg.by_id.get(q.get("b", ""))
                if a is None or b is None:
                    return self._json({"error": "unknown node"}, 404)
                return self._json(kg.edges(kg.rows(a).filter(pl.col("dst") == b)["eid"].to_list()))
            if p == "/api/between":
                a, b = kg.by_id.get(q.get("a", "")), kg.by_id.get(q.get("b", ""))
                if a is None or b is None:
                    return self._json({"error": "unknown node"}, 404)
                return self._json(kg.between(a, b, q.get("via") or None, lim))
            return self._json({"error": "not found"}, 404)
        except Exception as e:  # never take the server down
            traceback.print_exc()
            return self._json({"error": f"{type(e).__name__}: {e}"}, 500)

    def _static(self, p: str) -> None:
        name = "index.html" if p in ("/", "") else p.lstrip("/")
        f = (STATIC / name).resolve()
        if STATIC not in f.parents or not f.is_file():
            return self._send(404, b"not found", "text/plain")
        ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}.get(f.suffix, "application/octet-stream")
        self._send(200, f.read_bytes(), ctype + "; charset=utf-8")


def main() -> None:
    global KGI
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--release", default=None, help="OptimusKG release directory (default: OPTIMUSKG_DIR or the cache)")
    ap.add_argument("--rebuild", action="store_true")
    a = ap.parse_args()
    release = Path(a.release).expanduser() if a.release else kgindex.default_release()
    if a.rebuild or not kgindex.ready():
        if not (release / "edges.parquet").exists():
            sys.exit(f"OptimusKG release not found at {release} (set --release or OPTIMUSKG_DIR)")
        kgindex.build(release)
    print("loading index …", flush=True)
    KGI = KG()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    srv.daemon_threads = True
    print(f"OptimusKG explorer ready: http://127.0.0.1:{a.port}   ({KGI.nodes.height:,} nodes, "
          f"{KGI.adj.height // 2:,} edges)", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
