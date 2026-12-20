"""Apply the final pixel veto to frozen public double-view proposals. No model, no live input."""
import argparse
import base64
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import subprocess

import duckdb
import contextGrounding as osg
from contextGroundingScore import hit
from pointGrounding import tasks as screenspot
from screenspotV2 import IMAGES, outcome, verify

NODE = r"""
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
const {reviewPixels} = await import(pathToFileURL(resolve(process.argv[1],'vlm/pointReview.js')));
sharp.cache(false);
sharp.concurrency(1);
for await (const line of createInterface({input: process.stdin})) {
  const [img,x,y] = JSON.parse(line);
  const pixels = Buffer.from(img,'base64');
  const {width,height} = await sharp(pixels).metadata();
  if (x<0 || y<0 || x>=width || y>=height) throw Error('Out of frame');
  console.log(JSON.stringify(await reviewPixels(sharp,pixels,width,height,{x,y},new AbortController().signal)));
}
"""


def records(path, expected):
    data = (Path(__file__).with_name('evidence')/path).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("Unexpected reference records")
    rows = [json.loads(line) for line in data.splitlines()[1:]]
    assert all(row["row"] == i for i,row in enumerate(rows))
    return rows


def main(args):
    log1 = records("context-view-2026-12-13/osg.jsonl",
                   "752fe476700fe2a942d47a58c3f6c3dd4129e334088c63bf59b9f0e5d625b01a")
    log2 = records("local-vision-2026-12-13/points.jsonl",
                   "8dbd668ed421602bcdf0ae4b70ad7e634509b925f9d55abe30d3fab2bbdf9208")
    if not __debug__ or len(log1) != 564 or len(log2) != 1272:
        raise ValueError("Assertions and complete logs required")
    counts = defaultdict(Counter)
    vetoes = defaultdict(dict)
    def assess(dataset, idx, proposal, read, verdict, extra=None):
        result = verdict
        if isinstance(proposal, list):
            encoded = base64.b64encode(read()).decode()
            print(json.dumps([encoded,*proposal]), file=agent.stdin, flush=True)
            veto = json.loads(agent.stdout.readline())
            if veto:
                assert veto in ("frame","weak-contrast","dimmed-region")
                result = veto
                vetoes[dataset][idx] = veto
        for category in [dataset,extra]:
            if category:
                counts[category][verdict+"__"+result] += 1
    with subprocess.Popen(["node","--input-type=module","-e",NODE,str(args.dist)], text=True,
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding="utf8") as agent:
        for i,(row,task) in enumerate(zip(log1,osg.load(args.osg,"OSWorld-G.json"),strict=True)):
            osg.validate(row,i,task['image_size'])
            p = row["strict"]
            visible = task["box_type"] != "refusal"
            verdict = ("no_point" if visible else "withheld")
            if isinstance(p,list):
                verdict = ("hit" if hit(p,task) else "miss") if visible else "false_proposal"
            assess("OSWorld-G",i,p,(args.osg/"images"/task["image_path"]).read_bytes,verdict)

        # Stream the archives so the full dataset does not need to fit in RAM.
        groups = defaultdict(list)
        for i, (row,(platform,task)) in enumerate(zip(log2,screenspot(args.spot),strict=True)):
            groups[task["img_filename"]].append((i,row["checked"],platform,task))
        db = duckdb.connect(config={"threads":1,"memory_limit":"512MB","preserve_insertion_order":False})
        for idx, expected in enumerate(IMAGES):
            path = verify(args.spot/f"test-{idx:05d}-of-00002.parquet",expected)
            # DuckDB can buffer the whole compressed column even when using
            # fetchone. Bound each scan to one physical parquet row group.
            boundaries = db.execute("SELECT row_group_num_rows FROM parquet_metadata(?) "
                                    "WHERE column_id=0 ORDER BY row_group_id", [str(path)]).fetchall()
            start = 0
            for (count,) in boundaries:
                query = db.execute("SELECT file_name, image.bytes FROM read_parquet(?, file_row_number=true) "
                                   "WHERE file_row_number>=? AND file_row_number<?",[str(path), start, start+count])
                start += count
                while item := query.fetchone():
                    for i,p,platform,task in groups.pop(item[0],[]):
                        verdict = outcome(p if isinstance(p,list) else None,task["bbox"])
                        assess("ScreenSpot-v2",i,p,lambda:item[1],verdict,platform+"_"+task["data_type"])
        assert not groups
        db.close()
        agent.stdin.close()
        assert agent.wait(timeout=15) == 0
    return {"counts":counts,"vetoes":vetoes}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("dist", type=Path)
    parser.add_argument("osg", type=Path)
    parser.add_argument("spot", type=Path)
    print(json.dumps(main(parser.parse_args()),indent=2,sort_keys=True))
