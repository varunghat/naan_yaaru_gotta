#!/usr/bin/env python3
"""Convert a SILKin (.silk, XML) genealogy file into this app's data files.

    python tools/silk_import.py data/kannada_geneology_2.silk

Writes:
  <name>.json            next to the input: individuals + families from the .silk file
  private/people.csv     the real database (overwrites; previous one backed up to private/backups/)

Prints counts only, never names or dates (the source data is private).

Mapping:
  individual n=K       -> ID "P%03d" % K   (stable across re-imports)
  firstNames + surname -> Name  (blank / "?" / "unknown" -> UNK)
  sex M/F              -> Gender (anything else -> UNK)
  dateOfBirth/Death    -> DOB/DOD (as given, SILKin stores years); DOD => Alive FALSE, else UNK
  birthFamily F        -> Mother = F.wife, Father = F.husband
  family husband+wife  -> Spouse link (status "current"; SILKin's file has no divorce info)
  deleted individuals/families are skipped; links to them become UNK.
"""
import csv
import datetime
import json
import os
import re
import shutil
import sys
import xml.etree.ElementTree as ET

COLS = ["ID", "Name", "Gender", "Mother", "Father", "Spouse", "Children", "DOB", "DOD", "Alive", "Photo"]
UNKNOWN_NAME = re.compile(r"^\s*([?\-_.]*|unk|unknown|n/?a)\s*$", re.I)


def attr(el, path, key="value"):
    node = el.find(path)
    return (node.get(key) or "").strip() if node is not None else ""


def extract(path):
    root = ET.parse(path).getroot()
    individuals, families = [], []
    for ind in root.findall("individualCensus/individual"):
        individuals.append({
            "n": ind.get("n"),
            "sex": (ind.findtext("sex") or "").strip(),
            "firstNames": attr(ind, "firstNames"),
            "surname": attr(ind, "surname"),
            "dateOfBirth": attr(ind, "dateOfBirth"),
            "dateOfDeath": attr(ind, "dateOfDeath"),
            "deleted": (ind.findtext("deleted") or "").strip().lower() == "true",
            "birthFamily": (ind.findtext("birthFamily") or "").strip(),
            "marriages": [m.get("n") for m in ind.findall("marriages/mar")],
        })
    for fam in root.findall("familyCensus/family"):
        families.append({
            "n": fam.get("n"),
            "husband": attr(fam, "husband", "n"),
            "wife": attr(fam, "wife", "n"),
            "children": [k.get("n") for k in fam.findall("children/kid")],
            "reason": (fam.findtext("reason") or "").strip(),
            "deleted": (fam.findtext("deleted") or "").strip().lower() == "true",
        })
    return {"source": os.path.basename(path), "individuals": individuals, "families": families}


def to_rows(data):
    pid = lambda n: "P%03d" % int(n)
    inds = {i["n"]: i for i in data["individuals"] if not i["deleted"]}
    fams = {f["n"]: f for f in data["families"] if not f["deleted"]}
    ref = lambda n: pid(n) if n in inds else "UNK"

    rows, unk_names = {}, 0
    for n, i in inds.items():
        name = " ".join(x for x in (i["firstNames"], i["surname"]) if x).strip()
        if UNKNOWN_NAME.match(name):
            name, unk_names = "UNK", unk_names + 1
        rows[n] = {
            "ID": pid(n), "Name": name, "Gender": i["sex"] if i["sex"] in ("M", "F") else "UNK",
            "Mother": "UNK", "Father": "UNK", "Spouse": "UNK", "Children": "UNK",
            "DOB": i["dateOfBirth"], "DOD": i["dateOfDeath"],
            "Alive": "FALSE" if i["dateOfDeath"] else "UNK", "Photo": "",
        }

    spouses = {n: [] for n in rows}
    # parents from each child's birth family, plus families listing the kid (whichever is present)
    child_fam = {n: i["birthFamily"] for n, i in inds.items() if i["birthFamily"] in fams}
    for fn, f in fams.items():
        for k in f["children"]:
            if k in inds:
                child_fam.setdefault(k, fn)
        h, w = f["husband"], f["wife"]
        if h in rows and w in rows and h != w:
            if pid(w) not in spouses[h]:
                spouses[h].append(pid(w))
            if pid(h) not in spouses[w]:
                spouses[w].append(pid(h))
    for k, fn in child_fam.items():
        f = fams[fn]
        rows[k]["Father"] = ref(f["husband"]) if f["husband"] != k else "UNK"
        rows[k]["Mother"] = ref(f["wife"]) if f["wife"] != k else "UNK"

    kids = {n: [] for n in rows}
    by_id = {r["ID"]: n for n, r in rows.items()}
    for r in rows.values():
        for slot in ("Mother", "Father"):
            if r[slot] in by_id:
                kids[by_id[r[slot]]].append(r["ID"])
    for n, r in rows.items():
        if spouses[n]:
            r["Spouse"] = ";".join(f"{s}:current" for s in sorted(spouses[n]))
        if kids[n]:
            r["Children"] = ";".join(sorted(kids[n]))

    stats = {
        "individuals_in_file": len(data["individuals"]),
        "skipped_deleted_individuals": len(data["individuals"]) - len(inds),
        "families_in_file": len(data["families"]),
        "people_written": len(rows),
        "unknown_names": unk_names,
        "with_mother": sum(r["Mother"] != "UNK" for r in rows.values()),
        "with_father": sum(r["Father"] != "UNK" for r in rows.values()),
        "with_spouse": sum(bool(s) for s in spouses.values()),
        "with_multiple_spouses": sum(len(s) > 1 for s in spouses.values()),
        "deceased": sum(r["Alive"] == "FALSE" for r in rows.values()),
        "with_birth_year": sum(bool(r["DOB"]) for r in rows.values()),
    }
    return sorted(rows.values(), key=lambda r: int(r["ID"][1:])), stats


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = os.path.abspath(sys.argv[1])
    data = extract(src)
    json_path = os.path.splitext(src)[0] + ".json"
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)

    rows, stats = to_rows(data)
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    csv_path = os.path.join(root, "private", "people.csv")
    os.makedirs(os.path.dirname(csv_path), exist_ok=True)
    if os.path.exists(csv_path):
        bdir = os.path.join(root, "private", "backups")
        os.makedirs(bdir, exist_ok=True)
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        shutil.copy2(csv_path, os.path.join(bdir, f"people-before-import-{stamp}.csv"))
    with open(csv_path, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLS, lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)

    print(f"wrote {os.path.basename(json_path)} and private/people.csv")
    for k, v in stats.items():
        print(f"  {k}: {v}")


if __name__ == "__main__":
    main()
