#!/usr/bin/env python3
"""Make an anonymised copy of the private database for development.

    python tools/anonymize.py                      # private/people.csv -> data/anon_people.csv
    python tools/anonymize.py IN.csv OUT.csv

- Name  -> UNK (no names at all)
- Photo -> blank
- DOB   -> year shifted randomly by -1, 0 or +1 (each person independently)
- Everything else (IDs, gender, parents, spouses, children, DOD, alive) is unchanged.

Prints counts only.
"""
import csv
import os
import random
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def shift_year(value, delta):
    m = re.match(r"^(\d{4})(.*)$", value or "")
    if not m:
        return value
    rest = m.group(2)
    if rest.startswith("-02-29"):          # avoid an invalid 29 Feb in a non-leap year
        rest = "-02-28" + rest[6:]
    return f"{int(m.group(1)) + delta:04d}{rest}"


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "private", "people.csv")
    dst = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "data", "anon_people.csv")
    rng = random.SystemRandom()
    with open(src, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        cols, rows = reader.fieldnames, list(reader)

    shifts = {-1: 0, 0: 0, 1: 0}
    for r in rows:
        r["Name"] = "UNK"
        r["Photo"] = ""
        if re.match(r"^\d{4}", r.get("DOB") or ""):
            d = rng.choice((-1, 0, 1))
            shifts[d] += 1
            r["DOB"] = shift_year(r["DOB"], d)

    with open(dst, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols, lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)
    print(f"wrote {os.path.relpath(dst, ROOT)}: {len(rows)} people; DOB shifts -1/0/+1: "
          f"{shifts[-1]}/{shifts[0]}/{shifts[1]}")


if __name__ == "__main__":
    main()
