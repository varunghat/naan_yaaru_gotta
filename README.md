# Naan Yaaru Gotta (ನಾನ್ ಯಾರು ಗೊತ್ತಾ)

A local family tree app. You get an interactive tree in the browser, and the data is kept in a simple CSV file on your own computer.

## Requirements

- Python 3.8 or newer (standard library only, nothing to install)
- A modern browser

## Quick start

```
python server.py --csv data/sample_people.csv
```

Then open <http://127.0.0.1:8000>. This loads a small made-up family that has example portraits.

Other options:

```
python server.py                                  # default database: data/anon_people.csv
python server.py --csv data/sample_loops.csv      # made-up family with cousin / uncle–niece marriages
python server.py --csv private/people.csv         # your real data
python server.py --port 9000                      # different port
```

Opening `web/index.html` directly from disk won't work. The page needs the server to load and save data. Every save keeps a backup in a `backups/` folder next to the CSV (the last 30).

## Using the app

| Action | How |
|---|---|
| Move around | Drag to pan, scroll or pinch to zoom, **Fit** to see everything |
| Find someone | Type in **Find a person…** |
| Add or edit | Click a person: edit details, add parent / spouse / child / sibling, delete. **+ Person** adds someone unconnected. |
| Photos | Edit a person and choose a photo; it is resized and saved in `data/photos/` |
| Focus on one person | Pick an **Ego** (or click a person → **Make ego**) and choose how many steps out to show. `+N` on a card means N relatives are hidden. |
| Hide a branch | Click a person → **Collapse descendants**. **Expand all** shows everything again. |
| How are two people related? | Choose an ego, then pick a person in the **Relationship to ego** panel (or click them → **Show relation to ego**). The path is highlighted on the tree. |
| Unlinked people | If a delete or unlink cuts a group off from the main tree, that group stays together to the right of the tree in a dashed amber box marked **Not linked to the main tree**. |
| Loops | When relatives marry each other (e.g. second cousins), the tree joins back on itself. The **Loops** checkbox colours those lines and shades the area inside; use **‹ ›** to step through them. |

### Your own relationship words, and Kannada terms

The relationship panel shows a **Kin type** code for each relationship, e.g. `MZSD` = mother's sister's son's daughter. To name relationships your family's way, add codes to these files and refresh the page:

- `kinterms/custom.json`: your own words, which replace the English term. It already maps cousin's children to niece/nephew (`PSbCD`, `PSbCS`).
- `kinterms/kannada.json`: Kannada terms (ಅಪ್ಪ, ಚಿಕ್ಕಪ್ಪ, ಮಾವ, ಅತ್ತೆ, ಸೊಸೆ, ಅಳಿಯ…). Edit them to match how your family speaks.

- `kinterms/collapse.json`: when nothing above fits, the app describes the relationship step by step. This file folds runs of steps into one word, so "mother's mother's sister" reads "grandmother's sister" and "son's wife's mother" reads "daughter-in-law's mother" (in English and in Kannada).

Letters: F/M/P (father/mother/parent), B/Z/Sb (brother/sister/sibling), S/D/C (son/daughter/child), H/W/Sp (husband/wife/spouse). P, Sb, C and Sp match either gender, so `PSbCD` covers every side of the family. Optional: `e`/`y` for elder/younger (`FeB` = father's elder brother), `m:`/`f:` for male/female ego, `+`/`-` at the end when the person is older/younger than ego. Full help is inside each file.

Colours and symbols: ♂ blue, ♀ pink, ⚧ purple, ? grey (unknown). 💀 marks someone who has died. A dashed line between spouses means ex-spouse.

## Data format

One row per person, in a CSV with this header:

```
ID,Name,Gender,Mother,Father,Spouse,Children,DOB,DOD,Alive,Photo
```

- **ID**: `P001`, `P002`, … The other columns refer to people by ID.
- **Gender**: `M`, `F`, `O` (other) or `UNK`
- **Mother / Father**: an ID or `UNK`. Any gender may be put in either column, so same-sex parents work.
- **Spouse**: `NO`, `UNK`, or a list like `P007:ex;P012:current`
- **Children**: `NO`, `UNK`, or a list like `P003;P004`. This column is filled in automatically from the children's Mother/Father.
- **DOB / DOD**: `YYYY-MM-DD`, `YYYY-MM`, `YYYY` or `UNK`
- **Alive**: `TRUE`, `FALSE` or `UNK`
- **Photo**: a path such as `photos/P001.jpg`, or a web address

Names can be `UNK` too.

## Importing from SILKin

To import a [SILKin](https://software.sil.org/silkin/) `.silk` export:

```
python tools/silk_import.py data/<your-file>.silk     # -> private/people.csv
python tools/anonymize.py                             # -> data/anon_people.csv (no names or photos, birth years ±1)
```

Both scripts print counts only.

## Privacy

Real family data stays on your machine. `.gitignore` excludes `private/`, `*.silk`, `data/*.json`, `data/people.csv`, `data/anon_people.csv` and uploaded photos. Only the made-up sample families and their portraits (`data/photos/sample_*.svg`) are meant to be committed.

## Project layout

```
server.py              local web server
web/                   the app (HTML, CSS, JavaScript; no build step)
tools/silk_import.py   SILKin → CSV
tools/anonymize.py     real CSV → anonymised CSV
data/                  sample data, the anonymised copy, photos
private/               your real data (ignored by git)
```
