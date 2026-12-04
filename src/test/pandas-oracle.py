"""Run every clean (script, file) pair from guarantee.test.ts in real pandas.

    CLEAN_PAIRS=/tmp/pairs.json npx vitest run src/test/guarantee.test.ts
    python -I src/test/pandas-oracle.py /tmp/pairs.json

Reads each file as Chaperone's loader does (only empty cells, plus any values
treated as null, are missing) and checks that the script raises nothing and
that every .sum()/.mean() result has a numeric or boolean dtype.
"""
import json, sys
from pathlib import Path
import pandas as pd
from pandas.api.types import is_bool_dtype, is_numeric_dtype

DATA = Path(__file__).resolve().parent.parent / "data"
pairs = json.load(open(sys.argv[1]))
frames = {}
fails = 0
for p in pairs:
    key = (p["file"], json.dumps(p.get("nullAs"), sort_keys=True))
    if key not in frames:
        cols = pd.read_csv(DATA / p["file"], nrows=0).columns
        na = {c: [""] + (p.get("nullAs") or {}).get(c, []) for c in cols}
        frames[key] = pd.read_csv(DATA / p["file"], keep_default_na=False, na_values=na)
    df0 = frames[key]
    ns = {"pd": pd}
    src = p["src"].replace('df = pd.read_csv("f.csv")', "df = _df")
    ns["_df"] = df0.copy()
    try:
        exec(src, ns)
        x = ns["x"]
        if ".sum()" in src or ".mean()" in src:
            dtypes = [x.dtype] if isinstance(x, pd.Series) else list(x.dtypes) if isinstance(x, pd.DataFrame) else [pd.Series([x]).dtype]
            if not all(is_numeric_dtype(t) or is_bool_dtype(t) for t in dtypes):
                raise TypeError(f"non-numeric result dtype {dtypes}")
    except Exception as e:
        fails += 1
        print(f"FAIL {p['file']}: {p['src']!r}: {type(e).__name__}: {e}")
print(f"{len(pairs)} clean pairs run in pandas {pd.__version__}, {fails} failures")
sys.exit(1 if fails else 0)
