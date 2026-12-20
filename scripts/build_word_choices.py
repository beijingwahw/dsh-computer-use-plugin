"""Build the offline English word-choice graph from two pinned public resources.

No browser fixtures, benchmark prompts, task lists or user data are inputs.
The build requires NumPy. The runtime needs only Node built-ins.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from hashlib import sha256
import gzip
import io
from itertools import combinations, product
import json
from pathlib import Path
import re
from zipfile import ZipFile

import numpy as np


WORDNET_SHA = "38b16326159f51853626b7d24a44c453fa88ab33f06fce5ec8fc5996d1c2be93"
VOCAB_SHA = "e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50"
MODEL_SHA = "f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2"
WORD = re.compile("[a-z]{2,32}")


def verified(path: Path, digest: str) -> bytes:
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected input hash for {path.name}")
    return data


def load_vectors(path: Path):
    raw = verified(path / "model.safetensors", MODEL_SHA)
    start = 8 + int.from_bytes(raw[:8], "little")
    entry = json.loads(raw[8:start])["embeddings"]
    if entry != {"dtype": "F32", "shape": [29528, 256], "data_offsets": [0, 30236672]}:
        raise ValueError("Unsupported embedding layout")
    matrix = np.frombuffer(raw, dtype="<f4", offset=start).reshape(entry["shape"]).astype("float64")
    # Quantize unit rows once. Do not infer lexical meaning from subword overlap.
    unit = matrix / np.maximum(np.linalg.norm(matrix, axis=1, keepdims=True), 1e-12)
    quantized = np.rint(unit * 10000).astype("int64")
    vocab = json.loads(verified(path / "tokenizer.json", VOCAB_SHA))["model"]["vocab"]
    return {word: quantized[i] for word, i in vocab.items() if WORD.fullmatch(word)}


def parse(db: ZipFile):
    names, links = {}, defaultdict(lambda: defaultdict(set))
    for category, pos in (("adj", "a"), ("noun", "n"), ("verb", "v"), ("adv", "r")):
        for raw in db.open("oewn2025/data." + category):
            if not raw[:1].isdigit():
                continue
            row = raw.decode("utf8").split("|", 1)[0].split()
            sid = pos + row[0]
            start = 4 + 2 * int(row[3], 16)
            terms = (re.sub(r"\([a-z]+\)$", "", w.lower()) for w in row[4:start:2])
            names[sid] = {w for w in terms if WORD.fullmatch(w)}
            for i in range(start + 1, start + 1 + 4 * int(row[start]), 4):
                relation, offset, target_pos, _ = row[i:i+4]
                if target_pos == "s":
                    target_pos = "a"
                if target_pos == pos and relation in ("@", "&", "!", "$", "^"):
                    links[sid][relation].add(pos + offset)
    return names, links


def noun_forms(db: ZipFile, names):
    nouns = {w for k, ws in names.items() if k.startswith("n") for w in ws}
    forms = defaultdict(set)
    exceptions = defaultdict(set)
    for raw in db.open("oewn2025/noun.exc"):
        plural, *roots = raw.decode().lower().split()
        if WORD.fullmatch(plural):
            exceptions[plural].update(nouns.intersection(roots))
    for w in nouns:
        if w.endswith(("x", "s", "z", "ch", "sh")):
            plural = w + "es"
        elif re.search("[^aeiou]y$", w):
            plural = w[:-1] + "ies"
        else:
            plural = w + "s"
        if WORD.fullmatch(plural) and plural not in exceptions:
            forms[plural].add(w)
    forms.update(exceptions)
    return {w: next(iter(roots)) for w, roots in forms.items() if len(roots) == 1 and w not in roots}


def build(names, links, vectors):
    # Only connect complete lexemes with an independent lexical path. A
    # high cosine alone never creates a candidate. Antonym vetoes dominate.
    direct, opposite = {}, set()

    def pair(a, b):
        return (a, b) if a < b else (b, a)

    def add(a, b, kind):
        if a == b:
            return
        key = pair(a, b)
        if kind == "!":
            opposite.add(key)
            return
        if key in direct and direct[key][0] <= kind:
            return
        cosine = None
        if a in vectors and b in vectors:
            cosine = int(vectors[a] @ vectors[b])
        # Cross-sense and two-hop taxonomic links always require corroboration.
        threshold = {"1": 25, "2": 25, "3": 25, "4": 40, "5": 60, "6": 55}[kind]
        if cosine is None and kind in ("5", "6"):
            return
        if cosine is not None and cosine < threshold * 1_000_000:
            return
        direct[key] = (kind, cosine is not None)

    def group(sids):
        return {word for sid in sids for word in names.get(sid, ())}

    vocabulary = set(vectors)
    bridges = defaultdict(set)
    for sid, terms in names.items():
        for a, b in combinations(terms, 2):
            add(a, b, "1")
        neighbors = links[sid]
        for code, kind in (("&", "2"), ("$", "2"), ("@", "4"), ("^", "4")):
            for a, b in product(terms, group(neighbors[code])):
                add(a, b, kind)
        if sid.startswith("a") and neighbors["&"]:
            for a, b in combinations(group(neighbors["&"]), 2):
                add(a, b, "3")
        grandparents = {g for p in neighbors["@"] for g in links[p]["@"]}
        for a, b in product(terms, group(grandparents)):
            add(a, b, "5")
        # A shared lemma in two different synsets is only weak support.
        for w in terms:
            bridges[(sid[0], w)].update(terms.intersection(vocabulary))
            if sid.startswith("a"):
                bridges[(sid[0], w)].update(group(neighbors["^"] | neighbors["&"]).intersection(vocabulary))
        if neighbors["!"]:
            left = terms | group(neighbors["&"])
            right = group(neighbors["!"]) | group(t for opp in neighbors["!"] for t in links[opp]["&"])
            for a, b in product(left, right):
                add(a, b, "!")
    for related in bridges.values():
        for a, b in combinations(related, 2):
            add(a, b, "6")
    for key in opposite:
        direct[key] = ("!", False)
    return direct


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path, help="english-wordnet-2025.zip")
    parser.add_argument("model", type=Path, help="Directory with tokenizer.json and model.safetensors")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with ZipFile(io.BytesIO(verified(args.archive, WORDNET_SHA))) as db:
        names, links = parse(db)
        roots = noun_forms(db, names)
    pairs = build(names, links, load_vectors(args.model))
    # Stable, sorted ASCII rows enable binary search without building a large
    # JS object graph. Hash uncompressed data to tolerate different zlib builds.
    lines = [f"{a}\t{b}\t{kind}{'+' if corroborated else ''}\n"
             for (a, b), (kind, corroborated) in sorted(pairs.items())]
    lines.extend(f"~{w}\t{root}\n" for w, root in sorted(roots.items()))
    raw = "".join(lines).encode("ascii")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    print(len(pairs), "pairs,", len(roots), "forms,", len(raw), "bytes,", sha256(raw).hexdigest())


if __name__ == "__main__":
    main()
