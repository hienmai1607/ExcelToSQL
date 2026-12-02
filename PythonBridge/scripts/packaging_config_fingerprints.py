"""Fingerprint every Packaging Config accepted before migration 166 and report identical ones.

The API also does this lazily, per product, when a product is matched or accepted; running this once after
migration 166 makes the list's Duplicate status complete straight away. Duplicates keep their numbers and
are only flagged (DuplicateOfConfigID); nothing is merged or deleted. Rerunnable.

    python scripts/packaging_config_fingerprints.py [--username Admin]
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'core'))
from db import get_raw_cursor  # noqa: E402
from npd_api import query  # noqa: E402
import packaging_config_api as configs  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--username', default='Admin', help='Active user with Packaging read access (captures missing snapshots).')
    args = parser.parse_args()
    with get_raw_cursor() as cur:
        configs.ready(cur)
        products = [r['ProductID'] for r in query(cur, 'SELECT DISTINCT ProductID FROM dbo.PackagingConfig WHERE Fingerprint IS NULL')]
    configs.ensure_fingerprints(args.username, products)
    with get_raw_cursor() as cur:
        total = cur.execute('SELECT COUNT(*) FROM dbo.PackagingConfig').fetchval()
        missing = cur.execute('SELECT COUNT(*) FROM dbo.PackagingConfig WHERE Fingerprint IS NULL').fetchval()
        duplicates = query(cur, '''SELECT c.ConfigNumber,c.ProductCode,d.ConfigNumber DuplicateOf FROM dbo.PackagingConfig c
            JOIN dbo.PackagingConfig d ON d.ID=c.DuplicateOfConfigID ORDER BY d.ID,c.ID''')
    print(f'{total} configs; {total - missing} fingerprinted; {len(duplicates)} flagged as duplicates (kept, not merged).')
    for row in duplicates:
        print(f"  {row['ConfigNumber']} ({row['ProductCode']}) is identical to {row['DuplicateOf']}")
    return 1 if missing else 0


if __name__ == '__main__':
    sys.exit(main())
